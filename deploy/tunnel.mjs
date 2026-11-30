// tunnel.mjs - publish this machine's Pairly server to a public https URL.
//
// Why this exists: the phone and the computer are often not on the same
// network — a corporate laptop on a locked-down domain, a phone on cellular, or
// simply a firewall you cannot change. A LAN IP then never works, and the app
// looks broken while the credentials are perfectly fine.
//
// Cloudflare quick tunnels need no account and put no interstitial in front of
// the traffic (localtunnel does, and a WebView cannot dismiss it — that path was
// tested and rejected). The trade-off is that the URL changes on every start and
// there is no uptime guarantee, which is fine for personal use.
//
// Usage:
//   node deploy/tunnel.mjs                 keep running, print the URL
//   node deploy/tunnel.mjs --write         also write the URL to a file the app reads
//   node deploy/tunnel.mjs --url http://127.0.0.1:8787
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1] ?? fallback;
};

const target = arg('url', 'http://127.0.0.1:8787');
const writeFile = process.argv.includes('--write');
const exePath = path.resolve('deploy/tunnel/cloudflared.exe');

if (!fs.existsSync(exePath)) {
  console.error(`cloudflared not found at ${exePath}`);
  console.error('download it from https://github.com/cloudflare/cloudflared/releases');
  process.exit(1);
}

console.log(`publishing ${target} ...`);

const child = spawn(exePath, ['tunnel', '--url', target, '--no-autoupdate'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});

let announced = false;

const scan = (buf) => {
  const text = buf.toString('utf8');
  // Progress and the URL both go to stderr in current builds.
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (match && !announced) {
    announced = true;
    const url = match[0];
    console.log('');
    console.log('============================================');
    console.log('  Public URL');
    console.log('  ' + url);
    console.log('============================================');
    console.log('');
    console.log('Put this in the iPhone app as the Server field.');
    console.log('Keep this window open; closing it kills the tunnel.');
    console.log('');
    if (writeFile) {
      fs.writeFileSync('deploy/tunnel/current-url.txt', url + '\n');
      console.log(`written to deploy/tunnel/current-url.txt`);
    }
  }

  // Surface hard failures instead of hanging silently.
  if (/status 429|failed to request quick Tunnel/i.test(text)) {
    console.error('');
    console.error('Cloudflare refused a quick tunnel (rate limited).');
    console.error('Options: wait a few minutes, or create a named tunnel:');
    console.error('  cloudflared tunnel login');
    console.error('  cloudflared tunnel create pairly');
    console.error('  cloudflared tunnel route dns pairly pairly.example.com');
    console.error('  cloudflared tunnel run --url http://127.0.0.1:8787 pairly');
    process.exit(2);
  }
};

child.stdout.on('data', scan);
child.stderr.on('data', scan);

child.on('exit', (code) => {
  if (!announced) console.error(`cloudflared exited (${code}) before assigning a URL`);
  process.exit(code ?? 0);
});

process.on('SIGINT', () => {
  child.kill();
  process.exit(0);
});

// Give up if no URL appears: a silent tunnel is worse than a clear failure.
setTimeout(() => {
  if (!announced) {
    console.error('no tunnel URL after 45 s — check the network and try again');
    child.kill();
    process.exit(3);
  }
}, 45000);
