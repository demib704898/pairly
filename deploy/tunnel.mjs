// tunnel.mjs - publish this machine's Pairly server to a public https URL.
//
// Why this exists: the phone and the computer are often not on the same
// network — a corporate laptop on a locked-down domain, a phone on cellular, or
// simply a firewall you cannot change. A LAN IP then never works, and the app
// looks broken while the credentials are perfectly fine.
//
// Cloudflare quick tunnels need no account and put no interstitial in front of
// the traffic (localtunnel does, and a WebView cannot dismiss it — that path was
// tested and rejected). Their trade-off is that the URL changes on every start
// and, because anonymous tunnels share a quota per public IP, a busy network can
// return 429. That case is retried with backoff rather than failing flat.
//
// Usage:
//   node deploy/tunnel.mjs                 keep running, print the URL
//   node deploy/tunnel.mjs --write         also write the URL to a file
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
const MAX_ATTEMPTS = 6;

if (!fs.existsSync(exePath)) {
  console.error(`cloudflared not found at ${exePath}`);
  console.error('run: node deploy/ensure-cloudflared.mjs');
  process.exit(1);
}

console.log(`publishing ${target} ...`);

let announced = false;
let attempt = 0;
let current = null;
let edgeFailures = 0;
let warnedAboutEdge = false;
// Set while a deliberate kill is in progress so the exit handler does not
// mistake it for cloudflared crashing.
let intentionalStop = false;

function scan(buf) {
  const text = buf.toString('utf8');

  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (match && !announced) {
    announced = true;
    const url = match[0];
    console.log('');
    console.log('============================================');
    console.log(`  Public URL  ${url}`);
    console.log('============================================');
    console.log('');
    console.log('Put this in the iPhone app as the Server field.');
    console.log('Keep this window open; closing it kills the tunnel.');
    console.log('');
    if (writeFile) {
      fs.writeFileSync('deploy/tunnel/current-url.txt', url + '\n');
      console.log('written to deploy/tunnel/current-url.txt');
    }
  }

  // Cloudflare rate-limits anonymous quick tunnels per source address
  // (status 429 / error 10000 "Tunnelstore request failed"). Transient.
  if (!announced && /status 429|Tunnelstore request failed|failed to request quick Tunnel/i.test(text)) {
    scheduleRetry();
  }

  // A URL is not proof of a working tunnel: some networks let the URL be
  // assigned while blocking the long-lived connection to Cloudflare's edge.
  // The user then gets error 1033 / HTTP 530 with no clue why.
  if (announced && /failed to dial to edge|control stream error|no recent network activity|Serve tunnel error/i.test(text)) {
    edgeFailures++;
    if (edgeFailures === 3 && !warnedAboutEdge) {
      warnedAboutEdge = true;
      console.error('');
      console.error('  The tunnel was created but Cloudflare cannot reach it.');
      console.error('  This network appears to block the long-lived edge connection');
      console.error('  (QUIC and HTTP/2 both fail), so the public URL will return');
      console.error('  error 1033 / HTTP 530.');
      console.error('');
      console.error('  Use a LAN address on the same wifi, or run the server on a');
      console.error('  VPS — see docs/SERVER-ACCESS.md.');
      console.error('');
    }
  }
}

function scheduleRetry() {
  attempt++;
  stop();

  if (attempt >= MAX_ATTEMPTS) {
    console.error('');
    console.error(`Cloudflare refused a quick tunnel ${attempt} times (rate limited).`);
    console.error('');
    console.error('Anonymous tunnels share a quota per public IP, so a shared');
    console.error('or heavily-tested network hits it. Options:');
    console.error('');
    console.error('  1. wait ~15 minutes and run this again');
    console.error('  2. use a LAN address if the phone is on the same wifi');
    console.error('  3. run the server on a VPS (see docs/SERVER-ACCESS.md)');
    process.exit(2);
  }

  const wait = 15 * attempt;
  console.error(`  rate limited (attempt ${attempt}/${MAX_ATTEMPTS}), retrying in ${wait}s`);
  setTimeout(start, wait * 1000);
}

function start() {
  intentionalStop = false;
  current = spawn(exePath, ['tunnel', '--url', target, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  current.stdout.on('data', scan);
  current.stderr.on('data', scan);
  current.on('error', (err) => {
    console.error(`cloudflared failed to start: ${err.message}`);
    process.exit(1);
  });
  current.on('exit', (code) => {
    if (intentionalStop || announced) return;
    // A real crash before any URL: report it rather than hanging.
    console.error(`cloudflared exited (${code}) before assigning a URL`);
    process.exit(code === 0 ? 1 : code);
  });
}

function stop() {
  intentionalStop = true;
  if (current && !current.killed) current.kill();
}

process.on('SIGINT', () => {
  if (current && !current.killed) current.kill();
  process.exit(0);
});

// No URL within 45 s on the first try means something is wrong beyond a
// transient rate limit; keep the retry loop but tell the user.
const watchdog = setTimeout(() => {
  if (!announced && attempt === 0) {
    console.error('no tunnel URL after 45 s — the network may be blocking cloudflared');
  }
}, 45000);
watchdog.unref();

start();
