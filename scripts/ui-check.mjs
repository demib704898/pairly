// ui-check.mjs - drive the real UI in Chrome via CDP-free Playwright-less approach:
// uses the browser's remote debugging port + plain WebSocket calls.
// Run: node scripts/ui-check.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const OUT = path.resolve('shots');
const BASE = process.env.PAIRLY_BASE || 'http://127.0.0.1:8787';

fs.mkdirSync(OUT, { recursive: true });

// --- minimal CDP client -----------------------------------------------------
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) c.events.push(msg);
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
  async shot(file, fullPage = false) {
    const params = { format: 'png' };
    if (fullPage) {
      const m = await this.send('Page.getLayoutMetrics');
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: Math.min(m.cssContentSize.height, 4000), scale: 1 };
    }
    const r = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
}

// --- boot chrome ------------------------------------------------------------
const profile = path.resolve('.chrome-profile');
// a leftover profile from a killed run makes Chrome refuse the debug port
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,900',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let wsUrl = null;
for (let i = 0; i < 40; i++) {
  await sleep(300);
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch { /* not up yet */ }
}
if (!wsUrl) { chrome.kill(); throw new Error('could not attach to chrome'); }

const cdp = await CDP.connect(wsUrl);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

const errors = [];
cdp.ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  }
});

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + (detail ?? '')}`);
};

async function goto(url) {
  await cdp.send('Page.navigate', { url });
  await sleep(1400);
}
async function text(sel) {
  return cdp.eval(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`);
}
async function count(sel) {
  return cdp.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
}
async function click(sel) {
  return cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'missing'; el.click(); return 'clicked'; })()`);
}
async function fill(sel, value) {
  return cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return 'missing';
    el.focus();
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return 'ok';
  })()`);
}

try {
  // 1. auth screen
  await goto(BASE + '/');
  check('auth screen renders', (await text('.auth-card h1')).includes('Stay close'));
  await cdp.shot(path.join(OUT, '01-auth.png'));

  // 2. log in
  await fill('input[name=email]', 'demo-a@pairly.local');
  await fill('input[name=password]', 'pairly-demo');
  await click('button[type=submit]');
  await sleep(1800);

  const hasTopbar = await count('.topbar');
  check('logged in → topbar', hasTopbar === 1);
  const brand = await text('.brand');
  check('brand renders', brand.trim().startsWith('Pairly'));

  // 3. map view
  const mapView = await count('canvas.map-canvas');
  check('live map canvas present', mapView === 1);
  const mapPainted = await cdp.eval(`(() => {
    const cv = document.querySelector('canvas.map-canvas');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4000) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return seen.size;
  })()`);
  check('map actually painted pixels', mapPainted > 5, `unique colours: ${mapPainted}`);
  const apartText = await text('.apart-card');
  check('distance card shows a number', /km|m\b/.test(apartText), apartText);
  await cdp.shot(path.join(OUT, '02-home.png'));

  // 4. timeline
  await goto(BASE + '/#/timeline');
  await sleep(1200);
  const timelineItems = await count('.timeline li');
  check('timeline lists events', timelineItems > 0, `${timelineItems} items`);
  check('timeline groups by day', (await count('.day-sep')) > 0);
  await cdp.shot(path.join(OUT, '03-timeline.png'));

  // switch to my device tab
  const tabsText = await cdp.eval(`[...document.querySelectorAll('.tabs button')].map(b => b.innerText)`);
  check('timeline has partner + me tabs', tabsText.length === 2, tabsText.join('|'));

  // 5. daily report
  await goto(BASE + '/#/day');
  await sleep(1500);
  const ring = await count('svg.ring');
  check('report renders screen ring', ring === 1);
  const reportText = await text('.stack');
  check('report has app usage', /min|h /.test(reportText));
  await cdp.shot(path.join(OUT, '04-report.png'));

  // 6. history
  await goto(BASE + '/#/history');
  await sleep(1600);
  const routePoints = await cdp.eval(`(() => {
    const cv = document.querySelector('canvas.map-canvas');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4000) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return seen.size;
  })()`);
  check('history route map painted', routePoints > 5, `colours: ${routePoints}`);
  const stops = await count('.route-list li');
  check('history lists stops', stops > 0, `${stops} stops`);
  await cdp.shot(path.join(OUT, '05-history.png'));

  // 7. settings + consent toggle
  await goto(BASE + '/#/settings');
  await sleep(1200);
  const switches = await count('.switch .toggle');
  check('settings shows 5 consent switches', switches === 5, `${switches}`);
  const beforeState = await cdp.eval(`document.querySelectorAll('.toggle')[3].getAttribute('aria-checked')`);
  await cdp.eval(`document.querySelectorAll('.toggle')[3].click()`);
  await sleep(900);
  const afterState = await cdp.eval(`document.querySelectorAll('.toggle')[3].getAttribute('aria-checked')`);
  check('consent toggle flips', beforeState !== afterState, `${beforeState} → ${afterState}`);
  await cdp.shot(path.join(OUT, '06-settings.png'));

  // restore
  await cdp.eval(`document.querySelectorAll('.toggle')[3].click()`);
  await sleep(700);

  // 8. mobile viewport
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await goto(BASE + '/#/home');
  await sleep(1400);
  const tabbar = await count('.tabbar');
  check('tab bar appears on mobile', tabbar === 1);
  const overflow = await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth + 2`);
  check('no horizontal overflow on mobile', overflow);
  await cdp.shot(path.join(OUT, '07-mobile-home.png'));
  await goto(BASE + '/#/day');
  await sleep(1200);
  await cdp.shot(path.join(OUT, '08-mobile-report.png'));

  check('no uncaught JS errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} UI checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('UI CHECK FAILED:', err.message);
  if (errors.length) console.error('page errors:', errors.slice(0, 5));
  process.exitCode = 1;
} finally {
  try { await cdp.send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
}
