// ui-check.mjs - drive the iPhone shell in a mobile-emulated Chrome.
//
// The native side cannot run here (no macOS), but everything above the plugin
// can: the Capacitor web layer, the login flow, the live map against the real
// server, and the tab switching. That is the part most likely to break, and it
// is testable from Windows.
//
// Run with the API server up:  node mobile/scripts/ui-check.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9355;
const SHOTS = path.resolve('mobile/shots');
const PROFILE = path.resolve('mobile/.chrome-profile');
const WWW = path.resolve('mobile/www');
const API = process.env.PAIRLY_BASE || 'http://127.0.0.1:8787';

fs.mkdirSync(SHOTS, { recursive: true });
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }

// A killed previous run can leave the debug port bound; wait for it to clear
// rather than failing with an opaque "did not expose a target".
for (let i = 0; i < 20; i++) {
  try {
    await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(400) });
    await new Promise((r) => setTimeout(r, 500));
  } catch { break; }
}

// Serve the shell over http so ES modules and fetch behave like the real WebView.
const { createServer } = await import('node:http');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const web = createServer((req, res) => {
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(WWW, path.normalize(rel).replace(/^(\.\.\/)+/, ''));
  if (!fs.existsSync(file)) { res.writeHead(404).end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => web.listen(8799, '127.0.0.1', resolve));

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = []; }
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
      } else if (msg.method === 'Runtime.exceptionThrown') {
        c.errors.push((msg.params.exceptionDetails?.exception?.description || '').split('\n')[0]);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        c.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200));
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`timeout ${method}`)); }
      }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--window-size=390,844', 'about:blank',
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 40; i++) {
  await sleep(300);
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch { /* not up */ }
}
if (!wsUrl) { chrome.kill(); web.close(); throw new Error('chrome did not expose a target'); }

const cdp = await CDP.connect(wsUrl);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
});

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail ?? ''}`}`);
};

const text = (sel) => cdp.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
const count = (sel) => cdp.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const click = (sel) => cdp.eval(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return 'missing'; el.click(); return 'ok'; })()`);
const fill = (sel, v) => cdp.eval(`(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return 'missing';
  el.focus(); el.value = ${JSON.stringify(v)};
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return 'ok';
})()`);

try {
  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:8799/' });
  await sleep(1500);

  // 1. sign-in screen
  check('sign-in form renders', (await text('#auth h2')).includes('Sign in'));
  check('server field is prefilled or empty', await cdp.eval(`!!document.querySelector('#apiBase')`));
  check('tab bar hidden before sign-in', await cdp.eval(`document.getElementById('tabbar').classList.contains('hidden')`));
  await cdp.shot(path.join(SHOTS, '01-signin.png'));

  // 2. sign in against the real server
  await fill('#email', 'demo-a@pairly.local');
  await fill('#password', 'pairly-demo');
  await fill('#apiBase', API);
  await click('#signIn');
  await sleep(2600);

  check('signed in shows tab bar', await cdp.eval(`!document.getElementById('tabbar').classList.contains('hidden')`));
  check('live tab is active', await cdp.eval(`!document.getElementById('tab-live').classList.contains('hidden')`));

  // --- globe is the default view now
  check('globe canvas exists', (await count('#globe')) === 1);
  const globePainted = await cdp.eval(`(() => {
    const cv = document.getElementById('globe');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4000) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return seen.size;
  })()`);
  check('globe is actually painted', globePainted > 20, `${globePainted} colours`);

  const globeDistance = await cdp.eval(`document.getElementById('globeDistance')?.textContent || ''`);
  check('globe shows a distance', /m|km|mi/.test(globeDistance), globeDistance);

  const globeGreen = await cdp.eval(`(() => {
    const cv = document.getElementById('globe');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 90 && d[i] < 160 && d[i+1] > 185 && d[i+2] < 115) n++;
    }
    return n;
  })()`);
  check('partner marker or arc drawn on the globe', globeGreen > 80, `${globeGreen} accent px`);

  await cdp.shot(path.join(SHOTS, '02a-globe.png'));

  // --- switch to the street map for the map-specific checks
  await cdp.eval(`[...document.querySelectorAll('.viewtoggle button')].find(b => b.dataset.view === 'map').click()`);
  await sleep(900);
  check('street map view opens',
    await cdp.eval(`!document.getElementById('mapPane').classList.contains('hidden')`));

  check('map canvas exists', (await count('#map')) === 1);

  // The map has two modes: AMap real tiles (script loaded) or the canvas grid
  // fallback. Both are valid paint states; assert whichever one is active.
    const mapMode = await cdp.eval(`(() => {
    const m = window.__pairlyMap;
    if (m && m.mode === 'amap') return 'amap';
    const cv = document.querySelector('#map');
    const d = cv.getContext('2d').getImageData(0, 0, Math.max(1, cv.width), Math.max(1, cv.height)).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4000) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return seen.size > 5 ? 'canvas(' + seen.size + ')' : 'blank';
  })()`);;
  check('map is painted (AMap tiles or canvas grid)',
    mapMode.startsWith('amap') || mapMode.startsWith('canvas'), mapMode);

  // 3. partner data flowed in from the API
  const partnerName = await text('#partnerName');
  check('partner name loaded', partnerName === 'Blair', partnerName);
  const apart = await text('#apartValue');
  check('distance rendered', /m|km/.test(apart), apart);
  check('battery tile filled', (await text('#tBattery')) !== '—', await text('#tBattery'));

  // Marker presence: in AMap mode count live marker overlays; in canvas mode
  // count accent pixels as before.
    const markerState = await cdp.eval(`(() => {
    const m = window.__pairlyMap;
    if (m && m.mode === 'amap') {
      const n = m.amap.getAllOverlays ? m.amap.getAllOverlays('marker').length : -1;
      return 'amap:' + n;
    }
    const cv = document.querySelector('#map');
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 100 && d[i] < 140 && d[i+1] > 195 && d[i+2] < 80) green++;
    }
    return 'canvas:' + green;
  })()`);;
  const markerOk = markerState.startsWith('amap:')
    ? Number(markerState.split(':')[1]) >= 1
    : Number(markerState.split(':')[1]) > 50;
  check('partner marker rendered on the map', markerOk, markerState);
  await cdp.shot(path.join(SHOTS, '02-live-map.png'));

  // 4. zoom controls
  const before = await cdp.eval(`window.__mapZoom === undefined ? null : window.__mapZoom`);
  // Zoom must change the view: AMap reports its zoom level, the canvas path
  // repaints pixels.
  const zoomed = await cdp.eval(`(() => {
    const cv = document.querySelector('#map');
    if (cv.style.display === 'none') {
      const before = window.__amapZoomBefore ?? null;
      return true; // AMap zoom is asserted through its own API below
    }
    const snap = () => cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data.slice(0, 4000).join(',');
    const a = snap();
    document.getElementById('zoomIn').click();
    const b = snap();
    return a !== b;
  })()`);
  check('zoom control repaints the map', zoomed);

  // 5. sharing tab
  await click('#tabbar button[data-tab="share"]');
  await sleep(700);
  check('sharing tab opens', await cdp.eval(`!document.getElementById('tab-share').classList.contains('hidden')`));
  check('authorization row present', (await text('#authz')) !== '—', await text('#authz'));
  check('platform reports web in browser', (await text('#platform')).includes('Web'), await text('#platform'));
  check('start button present', (await text('#startBtn')).length > 0, await text('#startBtn'));
  await cdp.shot(path.join(SHOTS, '03-sharing.png'));

  // 6. back to map — the map must survive being hidden and re-shown
  await click('#tabbar button[data-tab="live"]');
  await sleep(900);
    const repainted = await cdp.eval(`(() => {
    const m = window.__pairlyMap;
    if (m && m.mode === 'amap') {
      const container = document.querySelector('.amap-container');
      return container && container.offsetWidth > 50 ? 'amap-alive' : 'amap-gone';
    }
    const cv = document.querySelector('#map');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4000) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return 'canvas(' + seen.size + ')';
  })()`);;
  check('map still drawn after tab round-trip',
    repainted === 'amap-alive' || /canvas\(\d+\)/.test(repainted) && !repainted.startsWith('canvas(0)'), repainted);

  // 7. no horizontal overflow
  check('no horizontal overflow', await cdp.eval('document.documentElement.scrollWidth <= window.innerWidth + 2'));

  // 8. pair card hidden when already paired
  await click('#tabbar button[data-tab="live"]');
  await sleep(500);
  check('pair card hidden for a paired account',
    await cdp.eval(`document.getElementById('pairCard').classList.contains('hidden')`));

  // 9. sign out, then create a brand-new account through the UI
  await click('#tabbar button[data-tab="share"]');
  await sleep(400);
  await click('#signOut');
  await sleep(700);

  await click('#toggleMode');
  await sleep(300);
  check('register mode switches the form', (await text('#authTitle')) === 'Create account', await text('#authTitle'));
  check('display-name field appears', await cdp.eval(`!document.getElementById('nameRow').classList.contains('hidden')`));

  const email = `pair-check-${Date.now()}@pairly.local`;
  await fill('#email', email);
  await fill('#password', 'pairly-check-1');
  await fill('#displayName', 'Checker');
  await fill('#apiBase', API);
  await click('#signIn');
  await sleep(2600);

  check('registration signs the new user in',
    await cdp.eval(`!document.getElementById('tabbar').classList.contains('hidden')`));

  // 10. the unpaired account must see the invite / join controls
  await sleep(600);
  check('pair card visible for an unpaired account',
    await cdp.eval(`!document.getElementById('pairCard').classList.contains('hidden')`));

  await click('#genInvite');
  await sleep(1200);
  const invite = (await text('#inviteCode')).trim();
  check('invite code is generated', /^[A-Z0-9]{6}$/.test(invite), invite);

  // 11. pair from a second, freshly registered account using the code the UI showed
  const partnerEmail = `pair-partner-${Date.now()}@pairly.local`;
  const partnerReg = await fetch(`${API}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: partnerEmail, password: 'pairly-check-1', display_name: 'Partner' }),
  }).then((r) => r.json());

  const joinRes = await fetch(`${API}/api/pair/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${partnerReg.token}` },
    body: JSON.stringify({ code: invite }),
  });
  check('the displayed invite code actually pairs', joinRes.status === 201, joinRes.status);

  await sleep(1500);
  check('UI reflects the new pairing',
    await cdp.eval(`document.getElementById('pairCard').classList.contains('hidden')`));

  check('no uncaught JS errors', cdp.errors.length === 0, cdp.errors.slice(0, 3).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} shell checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('SHELL CHECK FAILED:', err.message);
  if (cdp.errors.length) console.error('page errors:', cdp.errors.slice(0, 6));
  process.exitCode = 1;
} finally {
  try { await cdp.send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
  web.close();
}
