// globe-check.mjs - verify the 3D globe actually renders and reacts to data.
//
// A canvas that throws no error can still be blank. This checks real pixel
// content, that markers project to distinct points, and that two far-apart
// cities produce a visible arc rather than overlapping dots.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9401;
const SHOTS = path.resolve('mobile/shots');
const WWW = path.resolve('mobile/www');
const PROFILE = path.resolve('mobile/.chrome-globe');

fs.mkdirSync(SHOTS, { recursive: true });
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }

const { createServer } = await import('node:http');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const web = createServer((req, res) => {
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(WWW, path.normalize(rel).replace(/^(\.\.\/)+/, ''));
  if (!fs.existsSync(file)) { res.writeHead(404).end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => web.listen(8792, '127.0.0.1', r));

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--headless=new', '--disable-gpu', '--window-size=390,844', 'about:blank',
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
const errors = [];
sock.onmessage = (m) => {
  const g = JSON.parse(m.data);
  if (g.id && pending.has(g.id)) {
    const { res, rej } = pending.get(g.id);
    pending.delete(g.id);
    g.error ? rej(new Error(JSON.stringify(g.error))) : res(g.result);
  } else if (g.method === 'Runtime.exceptionThrown') {
    errors.push((g.params.exceptionDetails?.exception?.description || '').split('\n')[0]);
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
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:8792/' });
  await sleep(2200);

  // Load the module directly and drive it, independent of the app's login flow.
  const mounted = await ev(`(async () => {
    const mod = await import('/globe.js');
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:500px;z-index:99999';
    const cv = document.createElement('canvas');
    // An explicit id matters: the page also contains the app's own canvases and
    // a probe that grabs "the first canvas" measures the wrong surface.
    cv.id = 'globetest';
    cv.style.cssText = 'width:390px;height:500px;display:block';
    host.appendChild(cv);
    document.body.appendChild(host);
    window.__globe = new mod.Globe(cv, { autoRotate: false });
    // Beijing <-> San Francisco: far apart, so the arc must be obvious.
    window.__globe.setMarkers([
      { lat: 39.9042, lng: 116.4074, label: 'You', color: '#6C8CFF' },
      { lat: 37.7749, lng: -122.4194, label: 'Partner', color: '#7BD23D' },
    ]);
    await new Promise(r => setTimeout(r, 300));
    return 'mounted';
  })()`);
  check('globe module mounts', mounted === 'mounted', mounted);

  const CV = `document.getElementById('globetest')`;

  // 1. real pixels, not a blank canvas
  const colours = await ev(`(() => {
    const cv = ${CV};
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 400) seen.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
    return seen.size;
  })()`);
  check('globe painted many distinct colours', colours > 40, `${colours} colours`);

  // 2. the circle is a sphere: the body is brighter than the starfield corners
  const centreVsCorner = await ev(`(() => {
    const cv = ${CV};
    const ctx = cv.getContext('2d');
    const c = ctx.getImageData(cv.width/2 - 5, cv.height/2 - 5, 10, 10).data;
    const k = ctx.getImageData(5, 5, 10, 10).data;
    const avg = (a) => (a.reduce((s,v,i) => i % 4 === 3 ? s : s + v, 0) / (a.length * 0.75));
    return JSON.stringify({ centre: Math.round(avg(c)), corner: Math.round(avg(k)) });
  })()`);
  const cvc = JSON.parse(centreVsCorner);
  check('globe body is brighter than the starfield corners', cvc.centre > cvc.corner + 10, centreVsCorner);

  // 3. the two markers land on different pixels
  const projection = await ev(`(() => {
    const g = window.__globe;
    const a = g.project(39.9042, 116.4074);
    const b = g.project(37.7749, -122.4194);
    return JSON.stringify({
      a: { x: Math.round(a.x), y: Math.round(a.y), z: +a.z.toFixed(2), vis: a.visible },
      b: { x: Math.round(b.x), y: Math.round(b.y), z: +b.z.toFixed(2), vis: b.visible },
      gap: Math.round(Math.hypot(a.x - b.x, a.y - b.y)),
    });
  })()`);
  const pj = JSON.parse(projection);
  check('both markers project onto the canvas', pj.a.vis && pj.b.vis, projection);
  check('markers are far apart on screen', pj.gap > 40, `gap ${pj.gap}px`);

  // 4. the arc between them drew something green
  const greenPixels = await ev(`(() => {
    const cv = document.getElementById('globetest');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 90 && d[i] < 160 && d[i+1] > 190 && d[i+2] < 110) n++;
    }
    return n;
  })()`);
  check('great-circle arc rendered in accent green', greenPixels > 200, `${greenPixels} px`);

  await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
    fs.writeFileSync(path.join(SHOTS, 'globe-bj-sf.png'), Buffer.from(r.data, 'base64'));
  });

  // 5. back-face culling: rotate until the marker is provably on the far side.
  //    A fixed 180 deg is not a reliable test — it depends where the globe
  //    started. Instead, put the camera on the opposite meridian from Beijing
  //    and check the sign of z, which is what "behind the sphere" means.
  const hidden = await ev(`(() => {
    const g = window.__globe;
    g._userRotated = true;
    // Beijing is at 116.4E. Facing 116.4 - 180 = -63.6 puts it directly behind.
    g.spin = -(116.4074 - 180) * Math.PI / 180;
    g.tilt = 0;
    g.draw();
    const beijing = g.project(39.9042, 116.4074);
    const sf = g.project(37.7749, -122.4194);
    return JSON.stringify({
      beijingZ: +beijing.z.toFixed(2), beijingVisible: beijing.visible,
      sfZ: +sf.z.toFixed(2), sfVisible: sf.visible,
    });
  })()`);
  const hj = JSON.parse(hidden);
  check('marker on the far side is culled', hj.beijingZ < 0 && hj.beijingVisible === false, hidden);
  check('marker on the near side stays visible', hj.sfZ > 0 && hj.sfVisible === true, hidden);

  // 6. recentre brings both back
  const recentred = await ev(`(() => {
    const g = window.__globe;
    g.recentre();
    const a = g.project(39.9042, 116.4074);
    const b = g.project(37.7749, -122.4194);
    return JSON.stringify({ a: a.visible, b: b.visible });
  })()`);
  check('recentre faces both markers again', /true.*true/.test(recentred), recentred);

  // 7. distance maths
  const km = await ev(`(async () => {
    const mod = await import('/globe.js');
    return Math.round(mod.distanceKm({lat:39.9042,lng:116.4074},{lat:37.7749,lng:-122.4194}));
  })()`);
  check('Beijing-San Francisco distance ~9,500 km', km > 9000 && km < 10000, `${km} km`);

  check('no uncaught JS errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  const failed = results.filter((r) => !r.ok);
  console.log();
  console.log(`${results.length - failed.length}/${results.length} globe checks passed`);
  process.exitCode = failed.length ? 1 : 0;
} catch (err) {
  console.error('GLOBE CHECK FAILED:', err.message);
  if (errors.length) console.error(errors.slice(0, 4).join('\n'));
  process.exitCode = 1;
} finally {
  try { await send('Browser.close'); } catch { /* ignore */ }
  chrome.kill();
  web.close();
}
