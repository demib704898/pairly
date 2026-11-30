// ensure-cloudflared.mjs - fetch cloudflared if it is not present.
//
// The binary is ~53 MB, so it is deliberately not committed (deploy/tunnel/ is
// in .gitignore). That means a fresh clone has no tunnel until this runs — and
// without a tunnel the phone cannot reach the server whenever it is not on the
// same network, which is the common case.
//
// GitHub's release CDN is unreliable from some networks (including the one this
// was built on), so several sources are tried in order with a per-source
// deadline. A stalled download must fail fast, not hang the launcher.
//
// Usage: node deploy/ensure-cloudflared.mjs
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

const dir = path.resolve('deploy/tunnel');
const exe = path.join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');

if (fs.existsSync(exe) && fs.statSync(exe).size > 10 * 1024 * 1024) {
  console.log(`cloudflared already present (${(fs.statSync(exe).size / 1048576).toFixed(1)} MB)`);
  process.exit(0);
}

const ASSET = process.platform === 'win32'
  ? 'cloudflared-windows-amd64.exe'
  : process.platform === 'darwin'
    ? 'cloudflared-darwin-amd64.tgz'
    : 'cloudflared-linux-amd64';

const RELEASE = `cloudflare/cloudflared/releases/latest/download/${ASSET}`;

const SOURCES = [
  `https://github.com/${RELEASE}`,
  `https://ghproxy.net/https://github.com/${RELEASE}`,
  `https://mirror.ghproxy.com/https://github.com/${RELEASE}`,
];

fs.mkdirSync(dir, { recursive: true });
console.log('need cloudflared (~53 MB, one time)');

/** Follow redirects with a hard deadline per attempt. */
function download(target, file, redirects = 0, timeoutMs = 40000) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('too many redirects'));

    const req = https.get(target, { headers: { 'user-agent': 'pairly' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location, file, redirects + 1, timeoutMs).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const out = fs.createWriteStream(file);
      let received = 0;
      res.on('data', (c) => {
        received += c.length;
        if (received % (10 * 1024 * 1024) < c.length) {
          process.stdout.write(`\r  ${(received / 1048576).toFixed(0)} MB`);
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(received)));
      out.on('error', reject);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`timed out after ${timeoutMs / 1000}s`));
    });
    req.on('error', reject);
  });
}

let size = 0;
let lastError = null;

for (const [i, source] of SOURCES.entries()) {
  console.log(`  source ${i + 1}/${SOURCES.length}: ${source.split('/')[2]}`);
  try {
    size = await download(source, exe);
    if (size > 10 * 1024 * 1024) break;
    console.log(`\r  only ${size} bytes; trying the next source`);
    lastError = new Error(`short download (${size} bytes)`);
    size = 0;
  } catch (err) {
    console.log(`\r  failed: ${err.message}`);
    lastError = err;
  }
}

if (!size || size < 10 * 1024 * 1024) {
  console.error('');
  console.error('could not download cloudflared:', lastError ? lastError.message : 'unknown');
  console.error('');
  console.error('Get it manually from https://github.com/cloudflare/cloudflared/releases');
  console.error(`and save it as: ${exe}`);
  process.exit(1);
}

console.log(`\r  ${(size / 1048576).toFixed(1)} MB downloaded`);
if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
console.log(`ready: ${exe}`);
