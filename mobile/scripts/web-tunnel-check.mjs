// web-tunnel-check.mjs - confirm the browser client also works through the
// public tunnel (the laptop view, as opposed to the iPhone shell).
// Usage: node mobile/scripts/web-tunnel-check.mjs https://tunnel-url
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const BASE = (process.argv[2] || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('usage: node web-tunnel-check.mjs https://tunnel-url');
  process.exit(1);
}

const PORT = 9379;
const PROFILE = 'D:/桌面/DSH/pairly/.chrome-webtun';
fs.rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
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
if (!ws) { chrome.kill(); throw new Error('chrome did not start'); }

const sock = new WebSocket(ws);
await new Promise((r) => { sock.onopen = r; });
let id = 0;
const pending = new Map();
sock.onmessage = (m) => {
  const g = JSON.parse(m.data);
  if (g.id && pending.has(g.id)) {
    const { res, rej } = pending.get(g.id);
    pending.delete(g.id);
    g.error ? rej(new Error(JSON.stringify(g.error))) : res(g.result);
  }
};
const send = (method, params = {}) => {
  const i = ++id;
  sock.send(JSON.stringify({ id: i, method, params }));
  return new Promise((res, rej) => {
    pending.set(i, { res, rej });
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error(`timeout ${method}`)); } }, 25000);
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
  await send('Page.navigate', { url: `${BASE}/` });

  // Wait for the SPA to actually paint instead of guessing a duration: the
  // module graph has to load over a tunnel before boot() can render anything.
  const waited = await waitFor(`!!document.querySelector('.auth-card, .topbar')`, 15000);
  check('the web client painted its first screen', waited,
    `#app children: ${await ev(`document.getElementById('app')?.childElementCount`)}`);

  check('the web client loads over https', (await ev('document.title')).includes('Pairly'),
    await ev('document.title'));
  check('sign-in form is shown', await ev(`!!document.querySelector('.auth-card h1')`));

  await ev(`document.querySelector('input[name=email]').value = 'demo-a@pairly.local'`);
  await ev(`document.querySelector('input[name=password]').value = 'pairly-demo'`);
  await ev(`document.querySelector('button[type=submit]').click()`);
  await sleep(800);

  const signedIn = await waitFor(`!!document.querySelector('.topbar')`, 15000);
  check('sign-in succeeds through the tunnel', signedIn,
    await ev(`document.querySelector('.err-text')?.innerText || ''`));
  check('dashboard rendered', await ev(`(document.getElementById('view')||{}).innerHTML?.length > 200`),
    await ev(`(document.getElementById('view')||{}).innerHTML?.length`));

  const partnerName = await ev(`document.querySelectorAll('.card b')[0]?.innerText || ''`);
  check('data arrives from the server', partnerName.length > 0, partnerName);

  console.log();
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} web-tunnel checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  try { await send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
}

/** Poll a boolean expression until it is true or the deadline passes. */
async function waitFor(expression, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await ev(expression);
    if (value === true) return true;
    await sleep(250);
  }
  return false;
}
