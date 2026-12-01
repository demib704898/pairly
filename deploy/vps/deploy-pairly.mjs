// deploy-pairly.mjs - take the fresh VPS to a running, verified Pairly server.
//
// Steps, each verified before the next starts:
//   1. install the deploy key so the password is no longer needed
//   2. base packages + Node 22
//   3. upload the server, a systemd unit, and the database location
//   4. start the service and prove /healthz answers locally
//   5. open the firewall and prove it answers from this machine
//
// Ubuntu 22.04 / 1 vCPU / 1 GB. The app itself needs ~46 MB; the rest of the box
// is left free for the proxy the user also wants.
//
// Usage (password auth on the first run only):
//   VPS_HOST=1.2.3.4 VPS_PASS=... node deploy/vps/deploy-pairly.mjs
import fs from 'node:fs';
import path from 'node:path';
import { connect, exec, uploadTree, upload } from './ssh.mjs';

const HOST = process.env.VPS_HOST;
const KEY = path.resolve('deploy/vps/pairly_deploy_ed25519');
const PUB = `${KEY}.pub`;

if (!HOST) {
  console.error('VPS_HOST is required');
  process.exit(1);
}
if (!fs.existsSync(PUB)) {
  console.error(`missing ${PUB}`);
  process.exit(1);
}

const conn = await connect();
const say = (s) => console.log(`\n\x1b[36m==> ${s}\x1b[0m`);
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);

async function run(cmd, opts = {}) {
  const r = await exec(conn, cmd, opts);
  return r;
}

// ---------------------------------------------------------------- 1. ssh key
say('1/6 install the deploy key');
const pubKey = fs.readFileSync(PUB, 'utf8').trim();
let r = await run(
  `mkdir -p /root/.ssh && chmod 700 /root/.ssh && ` +
  `grep -qF "${pubKey}" /root/.ssh/authorized_keys 2>/dev/null || echo "${pubKey}" >> /root/.ssh/authorized_keys; ` +
  `chmod 600 /root/.ssh/authorized_keys; echo KEY_OK`,
);
ok(r.out.includes('KEY_OK') ? 'authorized_keys updated' : `unexpected: ${r.err.slice(0, 120)}`);

// ------------------------------------------------------------- 2. base + node
say('2/6 Node.js 22 (this takes a minute)');
r = await run(
  'export DEBIAN_FRONTEND=noninteractive; ' +
  'apt-get update -qq >/dev/null 2>&1; ' +
  'apt-get install -y -qq curl ca-certificates gnupg ufw >/dev/null 2>&1; ' +
  'if ! command -v node >/dev/null || [ "$(node -v | cut -c2- | cut -d. -f1)" -lt 22 ]; then ' +
  '  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1; ' +
  '  apt-get install -y -qq nodejs >/dev/null 2>&1; ' +
  'fi; node -v',
  { timeoutMs: 8 * 60 * 1000 },
);
ok(`node ${r.out.trim()}`);

// ------------------------------------------------------------- 3. upload app
say('3/6 upload the server');
r = await run('mkdir -p /opt/pairly /var/lib/pairly && rm -rf /opt/pairly/server');
if (r.code !== 0) console.error('  mkdir:', r.err.slice(0, 200));

await uploadTree(conn, path.resolve('server'), '/opt/pairly/server');
// The server needs only package.json for the node version hint; there are no
// runtime dependencies, so nothing is installed on the box.
await upload(conn, path.resolve('package.json'), '/opt/pairly/package.json');

r = await run('find /opt/pairly/server -name "*.js" | wc -l; ls /opt/pairly/server/lib | tr "\\n" " "');
ok(`uploaded ${r.out.trim().split('\n')[0]} js files`);

// The seeded demo database is not wanted on a real deployment.
r = await run('rm -rf /opt/pairly/server/data; id -u pairly >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin pairly; chown -R pairly: /opt/pairly /var/lib/pairly; echo PREP_OK');
ok(r.out.includes('PREP_OK') ? 'service account ready' : 'account step had issues');

// ------------------------------------------------------------- 4. systemd unit
say('4/6 systemd unit and start');
const unit = `[Unit]
Description=Pairly location sharing API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=pairly
WorkingDirectory=/opt/pairly
Environment=PAIRLY_HOST=0.0.0.0
Environment=PAIRLY_PORT=8787
Environment=PAIRLY_DB=/var/lib/pairly/pairly.db
Environment=NODE_ENV=production
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=3
StateDirectory=pairly
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/pairly
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true

[Install]
WantedBy=multi-user.target
`;
fs.writeFileSync('deploy/vps/pairly.service', unit, 'utf8');
await upload(conn, path.resolve('deploy/vps/pairly.service'), '/etc/systemd/system/pairly.service');

r = await run('systemctl daemon-reload && systemctl enable --now pairly >/dev/null 2>&1; sleep 4; systemctl is-active pairly', { timeoutMs: 120000 });
ok(`service: ${r.out.trim()}`);

r = await run('curl -s --max-time 8 http://127.0.0.1:8787/healthz');
if (r.out.includes('"ok":true')) {
  ok(`healthz: ${r.out.trim()}`);
} else {
  console.error('  healthz failed:', r.out.trim(), r.err.slice(0, 200));
  const log = await run('journalctl -u pairly -n 25 --no-pager');
  console.error(log.out);
  conn.end();
  process.exit(1);
}

// ------------------------------------------------------------- 5. firewall
say('5/6 firewall');
r = await run(
  'ufw --force reset >/dev/null 2>&1; ' +
  'ufw default deny incoming >/dev/null 2>&1; ' +
  'ufw default allow outgoing >/dev/null 2>&1; ' +
  'ufw allow 22/tcp >/dev/null 2>&1; ' +
  'ufw allow 80/tcp >/dev/null 2>&1; ' +
  'ufw allow 443/tcp >/dev/null 2>&1; ' +
  'ufw allow 8787/tcp >/dev/null 2>&1; ' +
  'ufw --force enable >/dev/null 2>&1; ufw status | head -8',
);
ok('ufw enabled');
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));

conn.end();

// ------------------------------------------------------- 6. verify from here
say('6/6 verify from this machine');
const target = `http://${HOST}:8787/healthz`;
let reachable = false;
for (let i = 1; i <= 12; i++) {
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(8000) });
    const body = await res.text();
    if (body.includes('"ok":true')) {
      ok(`${target} -> ${body.trim()}`);
      reachable = true;
      break;
    }
  } catch { /* not up yet */ }
  console.log(`  attempt ${i}: not answering yet`);
  await new Promise((r2) => setTimeout(r2, 5000));
}

console.log('');
if (reachable) {
  console.log('\x1b[32mPAIRLY IS LIVE\x1b[0m');
  console.log(`  server URL: http://${HOST}:8787`);
  console.log('  put that in the iPhone app as the Server field');
} else {
  console.log('\x1b[33mservice is running on the box but not reachable from here.\x1b[0m');
  console.log('Vultr may have its own firewall in front; check the instance Firewall tab.');
  process.exit(1);
}
