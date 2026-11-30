// public-login-check.mjs - prove the shell can sign in through a public tunnel.
//
// This is the exact path a phone takes: load the app, type an email/password,
// and reach a server that is NOT on localhost. It exists because the previous
// failure was reported as "credentials are right but I cannot get in", which
// turned out to be an unreachable/blocked server plus a silent UI.
//
// Usage: node public-login-check.mjs https://your-tunnel-url
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.argv[2] || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('usage: node public-login-check.mjs https://tunnel-url');
  process.exit(1);
}

const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9377;
const WWW = path.resolve('mobile/www');
const PROFILE = path.resolve('mobile/.chrome-public');

fs.rmSync(PROFILE, { recursive: true, force: true });

// Serve the shell locally; the API it talks to is the tunnel.
const { createServer } = await import('node:http');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const web = createServer((req, res) => {
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(WWW, path.normalize(rel).replace(/^(\.\.\/)+/, ''));
  if (!fs.existsSync(file)) { res.writeHead(404).end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => web.listen(8793, '127.0.0.1', r));

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--headless=new', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null;
for (let i = 0; i < 40; i++) {
  await sleep(300);
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { ws = page.webSocketDebuggerUrl; break; }
  } catch { /* not up */ }
}
if (!ws) { chrome.kill(); web.close(); throw new Error('chrome did not start'); }

const sock = new WebSocket(ws);
await new Promise((r) => { sock.onopen = r; });
let id = 0;
const pending = new Map();
const logs = [];
sock.onmessage = (m) => {
  const g = JSON.parse(m.data);
  if (g.id && pending.has(g.id)) {
    const { res, rej } = pending.get(g.id);
    pending.delete(g.id);
    g.error ? rej(new Error(JSON.stringify(g.error))) : res(g.result);
  } else if (g.method === 'Log.entryAdded') {
    logs.push(g.params.entry.text.slice(0, 200));
  }
};
const send = (method, params = {}) => {
  const i = ++id;
  sock.send(JSON.stringify({ id: i, method, params }));
  return new Promise((res, rej) => {
    pending.set(i, { res, rej });
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error(`timeout ${method}`)); } }, 30000);
  });
};
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) return `EXC: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`;
  return r.result.value;
};

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail ?? ''}`}`);
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:8793/' });
  await sleep(1600);

  // 1. the tunnel itself answers
  const health = await ev(`fetch(${JSON.stringify(BASE)} + '/healthz', {cache:'no-store'})
    .then(r => r.status + ' ' + r.headers.get('content-type'))
    .catch(e => 'ERR ' + e.message)`);
  check('tunnel answers /healthz', String(health).startsWith('200'), health);

  // 2. a wrong password gives a clear, specific message (not silence)
  await ev(`document.getElementById('email').value = 'demo-a@pairly.local'`);
  await ev(`document.getElementById('password').value = 'definitely-wrong-password'`);
  await ev(`document.getElementById('apiBase').value = ${JSON.stringify(BASE)}`);
  await ev(`document.getElementById('signIn').click()`);
  await sleep(3500);
  const wrongMsg = await ev(`document.getElementById('toast').textContent`);
  check('wrong password explains itself', /does not match/i.test(wrongMsg), JSON.stringify(wrongMsg));
  check('wrong password does not let you in',
    await ev(`!document.getElementById('auth').classList.contains('hidden')`));

  // 3. the real password works over the public URL
  await ev(`document.getElementById('password').value = 'pairly-demo'`);
  await ev(`document.getElementById('signIn').click()`);
  await sleep(4500);

  check('correct password signs in over the tunnel',
    await ev(`!document.getElementById('tabbar').classList.contains('hidden')`),
    await ev(`document.getElementById('toast').textContent`));

  const partner = await ev(`document.getElementById('partnerName').textContent`);
  check('partner data loads through the tunnel', partner === 'Blair', partner);

  const apart = await ev(`document.getElementById('apartValue').textContent`);
  check('distance renders', /m|km/.test(apart || ''), apart);

  // 4. a stale session must bounce back to the form with a reason
  await ev(`localStorage.setItem('pairly.sid','not-a-real-token')`);
  await send('Page.navigate', { url: 'http://127.0.0.1:8793/' });
  await sleep(2500);
  const bounced = await ev(`!document.getElementById('auth').classList.contains('hidden')`);
  const reason = await ev(`document.querySelector('#auth .hint')?.textContent || ''`);
  check('invalid session returns to the form', bounced);
  check('the reason is explained', /expired|sign in/i.test(reason), JSON.stringify(reason));

  console.log();
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} public-login checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('CHECK FAILED:', err.message);
  if (logs.length) console.error(logs.slice(0, 6).join('\n'));
  process.exitCode = 1;
} finally {
  try { await send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
  web.close();
}
