// deploy-to-vps.mjs - push the server to a fresh machine and verify it.
//
// Runs from Windows and does everything over SSH with the generated key:
//   1. tar the server files
//   2. scp them up
//   3. run provision.sh on the box
//   4. hit /healthz from here to prove it is publicly reachable
//
// Usage:
//   node deploy/deploy-to-vps.mjs --host 203.0.113.10 [--user root]
//        [--domain pairly.example.com] [--key deploy/vps/pairly_deploy_ed25519]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1] ?? fallback;
};

const HOST = arg('host');
const USER = arg('user', 'root');
const DOMAIN = arg('domain', '');
const KEY = path.resolve(arg('key', 'deploy/vps/pairly_deploy_ed25519'));

if (!HOST) {
  console.error('usage: node deploy/deploy-to-vps.mjs --host <ip> [--domain <name>]');
  process.exit(1);
}
if (!fs.existsSync(KEY)) {
  console.error(`ssh key not found: ${KEY}`);
  console.error('generate one with: ssh-keygen -t ed25519 -f deploy/vps/pairly_deploy_ed25519 -N ""');
  process.exit(1);
}

const SSH = [
  '-i', KEY,
  '-o', 'StrictHostKeyChecking=accept-new',
  '-o', 'ConnectTimeout=15',
  '-o', 'BatchMode=yes',   // fail fast instead of prompting for a password
];

function ssh(command, { capture = true } = {}) {
  const res = spawnSync('ssh', [...SSH, `${USER}@${HOST}`, command], {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: 15 * 60 * 1000,
  });
  if (capture) return { status: res.status, out: res.stdout || '', err: res.stderr || '' };
  return { status: res.status };
}

function scp(local, remote) {
  const res = spawnSync('scp', [...SSH, '-r', local, `${USER}@${HOST}:${remote}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10 * 60 * 1000,
  });
  return { status: res.status, err: res.stderr || '' };
}

// ---------------------------------------------------------------- 0. connect
console.log(`\n==> connecting to ${USER}@${HOST}`);
let probe = ssh('echo ok; uname -sr; id -un');
if (probe.status !== 0) {
  console.error('cannot connect with the deploy key.');
  console.error(probe.err.trim());
  console.error('');
  console.error('Add this public key to the machine first:');
  console.error('  ' + fs.readFileSync(`${KEY}.pub`, 'utf8').trim());
  console.error('');
  console.error('Or pass the root password once to install it:');
  console.error(`  ssh-copy-id -i ${KEY}.pub ${USER}@${HOST}`);
  process.exit(1);
}
console.log(probe.out.trim());

// ------------------------------------------------------------ 1. stage files
console.log('\n==> staging application files');
const staging = path.resolve('deploy/vps/staging');
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(path.join(staging, 'app'), { recursive: true });

const copyDir = (from, to) => {
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => !/node_modules|\.tools|\.sdk|data$/.test(src),
  });
};

copyDir('server', path.join(staging, 'app', 'server'));
fs.copyFileSync('package.json', path.join(staging, 'app', 'package.json'));
fs.copyFileSync('deploy/vps/provision.sh', path.join(staging, 'provision.sh'));

const size = fs.readdirSync(path.join(staging, 'app', 'server'), { recursive: true }).length;
console.log(`  server files staged`);

// ------------------------------------------------------------- 2. upload
console.log('\n==> uploading');
ssh('rm -rf /tmp/pairly-deploy && mkdir -p /tmp/pairly-deploy');
const up = scp(`${staging}\\*`, '/tmp/pairly-deploy/');
if (up.status !== 0) {
  console.error('upload failed:', up.err);
  process.exit(1);
}
const check = ssh('ls /tmp/pairly-deploy');
console.log('  remote:', check.out.trim().replace(/\n/g, ', '));

// --------------------------------------------------------- 3. provision
console.log('\n==> provisioning (this takes a few minutes)');
const env = DOMAIN ? `PAIRLY_DOMAIN=${DOMAIN} ` : '';
const prov = ssh(`cd /tmp/pairly-deploy && ${env}bash provision.sh`, { capture: false });
if (prov.status !== 0) {
  console.error('\nprovisioning failed. Recent service log:');
  const log = ssh('journalctl -u pairly -n 40 --no-pager');
  console.error(log.out);
  process.exit(1);
}

// --------------------------------------------------------- 4. verify from here
console.log('\n==> verifying from this machine');
const target = DOMAIN ? `https://${DOMAIN}` : `http://${HOST}:8787`;
let ok = false;
for (let i = 1; i <= 10; i++) {
  const res = spawnSync('curl', ['-sS', '--ssl-no-revoke', '--max-time', '20', `${target}/healthz`], {
    encoding: 'utf8',
  });
  if (res.status === 0 && (res.stdout || '').includes('"ok":true')) {
    console.log(`  ${target}/healthz -> ${res.stdout.trim()}`);
    ok = true;
    break;
  }
  console.log(`  attempt ${i}: not ready yet`);
  execFileSync(process.platform === 'win32' ? 'cmd' : 'sleep',
    process.platform === 'win32' ? ['/c', 'timeout', '/t', '6', '/nobreak'] : ['6'],
    { stdio: 'ignore' });
}

console.log('');
if (ok) {
  console.log('DEPLOYED');
  console.log(`  server URL: ${target}`);
  console.log('  put that in the iPhone app as the Server field');
} else {
  console.error('deployed but the health check did not pass from here.');
  console.error('Check on the box:  systemctl status pairly');
  process.exit(1);
}
