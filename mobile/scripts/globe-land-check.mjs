// globe-land-check.mjs - verify the globe draws real land, not just a grid.
//
// The unit checks up to now proved geometry; this proves the pixels look like
// Earth: green land covers a meaningful share of the disc, and rotating the
// globe changes which land is visible.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9421;
const SHOTS = path.resolve('mobile/shots');
const WWW = path.resolve('mobile/www');
const PROFILE = path.resolve('mobile/.chrome-land');

fs.mkdirSync(SHOTS, { recursive: true });
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }

const { createServer } = await import('node:http');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const web = createServer((req, res) => {
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(WWW, path.normalize(rel).replace(/^(\.\.\/)+/, ''));
  if (!fs.existsSync(file)) { res.writeHead(404).end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => web.listen(8798, '127.0.0.1', r));

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--headless=new', '--disable-gpu', '--window-size=390,600', 'about:blank',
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
  if (r.exceptionDetails) return `EXC: ${r.exceptionDetails.exception?.description || ''}`;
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
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:8798/' });
  await sleep(1800);

  const mount = await ev(`(async () => {
    const mod = await import('/globe.js');
    const cv = document.createElement('canvas');
    cv.id = 'landtest';
    cv.style.cssText = 'width:390px;height:500px;display:block;position:fixed;inset:0;z-index:9999;background:#060b14';
    document.body.appendChild(cv);
    const g = new mod.Globe(cv, { autoRotate: false });
    window.__g = g;
    g.setMarkers([
      { lat: 31.2304, lng: 121.4737, label: 'XiaoYu', color: '#22C55E' },
      { lat: 23.13, lng: 113.26, label: 'You', color: '#3B82F6' },
    ]);
    await g.loadCoastline('http://127.0.0.1:8787/geo/coastline.json');
    await new Promise(r => setTimeout(r, 400));
    return JSON.stringify({ rings: g.rings ? g.rings.length : 0 });
  })()`);
  const mounted = JSON.parse(mount);
  check('coastline loaded', mounted.rings > 50, mount);

  // Land pixels: the land fill is a green at ~rgb(45,95,70) on the dark ocean.
  const landPixels = await ev(`(() => {
    const cv = document.getElementById('landtest');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let land = 0, total = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i+1], b = d[i+2];
      total++;
      // land: green clearly above blue, and not the bright marker green
      if (g > r + 8 && g > b - 10 && g < 190 && r < 120) land++;
    }
    return JSON.stringify({ land, total, pct: +(land / total * 100).toFixed(1) });
  })()`);
  const lp = JSON.parse(landPixels);
  // The globe disc is ~40% of the canvas; land should cover a good share of it.
  check('land covers a meaningful part of the visible disc', lp.pct > 3, `${lp.pct}% of canvas`);

  await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
    fs.writeFileSync(path.join(SHOTS, 'globe-land.png'), Buffer.from(r.data, 'base64'));
  });

  // Rotating must change which land is visible.
  const rotated = await ev(`(() => {
    const g = window.__g;
    const cv = document.getElementById('landtest');
    const snap = () => {
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let sig = 0;
      for (let i = 0; i < d.length; i += 4000) sig = (sig + d[i] * 3 + d[i+1]) % 999983;
      return sig;
    };
    const before = snap();
    g._userRotated = true;
    g.spin += Math.PI;      // half a turn: the other hemisphere
    g.draw();
    const after = snap();
    return JSON.stringify({ changed: before !== after });
  })()`);
  check('rotating the globe shows different land', JSON.parse(rotated).changed, rotated);

  // Zoom must keep land rendering (not blank out).
  const zoomed = await ev(`(() => {
    const g = window.__g;
    g.zoomBy(1.6);
    const cv = document.getElementById('landtest');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let land = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g2 = d[i+1], b = d[i+2];
      if (g2 > r + 8 && g2 > b - 10 && g2 < 190 && r < 120) land++;
    }
    return JSON.stringify({ land, zoom: g.zoom });
  })()`);
  const z = JSON.parse(zoomed);
  check('land still drawn when zoomed in', z.land > 1000, zoomed);

  await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
    fs.writeFileSync(path.join(SHOTS, 'globe-land-zoom.png'), Buffer.from(r.data, 'base64'));
  });

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} land checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('LAND CHECK FAILED:', err.message);
  process.exitCode = 1;
} finally {
  try { await send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
  web.close();
}
