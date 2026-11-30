// long-distance-check.mjs - simulate the actual product scenario.
//
// Two people, far apart, on different networks, each with their own phone:
//   * both register against the server
//   * one generates an invite, the other joins
//   * both push locations from different countries
//   * each side must see the other, with a plausible great-circle distance
//   * the globe must show two separate markers
//
// This is the thing the user actually asked for ("异地配对连接"), so it is
// tested as a scenario rather than as a pile of endpoints.
//
// Usage: node mobile/scripts/long-distance-check.mjs [baseUrl]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const CHROME = process.env.PAIRLY_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9411;
const WWW = path.resolve('mobile/www');
const SHOTS = path.resolve('mobile/shots');
const PROFILE = path.resolve('mobile/.chrome-ld');

fs.mkdirSync(SHOTS, { recursive: true });
try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail ?? ''}`}`);
};

// ------------------------------------------------------------ two accounts
async function apiCall(base, method, endpoint, body, token) {
  const res = await fetch(base + endpoint, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json, text };
}

const stamp = Date.now();
const alice = { email: `alice-${stamp}@pairly.local`, password: 'long-distance-1', name: 'Alice' };
const bob = { email: `bob-${stamp}@pairly.local`, password: 'long-distance-1', name: 'Bob' };

console.log(`testing against ${BASE}`);
console.log('');

const ra = await apiCall(BASE, 'POST', '/api/auth/register', {
  email: alice.email, password: alice.password, display_name: alice.name,
});
check('Alice registers', ra.status === 201 && !!ra.json?.token, ra.status);
alice.token = ra.json?.token;

const rb = await apiCall(BASE, 'POST', '/api/auth/register', {
  email: bob.email, password: bob.password, display_name: bob.name,
});
check('Bob registers', rb.status === 201 && !!rb.json?.token, rb.status);
bob.token = rb.json?.token;

// ------------------------------------------------------------------ pairing
const invite = await apiCall(BASE, 'POST', '/api/pair/invite', {}, alice.token);
check('Alice generates an invite', /^[A-Z0-9]{6}$/.test(invite.json?.code || ''), invite.json);

const join = await apiCall(BASE, 'POST', '/api/pair/join', { code: invite.json.code }, bob.token);
check('Bob joins from the far side', join.status === 201, join.json);

const aMe = await apiCall(BASE, 'GET', '/api/me', null, alice.token);
const bMe = await apiCall(BASE, 'GET', '/api/me', null, bob.token);
check('Alice sees Bob as partner', aMe.json?.partner?.display_name === 'Bob', aMe.json?.partner);
check('Bob sees Alice as partner', bMe.json?.partner?.display_name === 'Alice', bMe.json?.partner);

// ------------------------------------------- two locations, two continents
// Beijing and San Francisco: what "long distance" means for this product.
const now = Date.now();
const pushA = await apiCall(BASE, 'POST', '/api/locations', {
  state: {
    lat: 39.9042, lng: 116.4074, accuracy: 12, battery: 82, charging: false,
    net_type: 'wifi', net_ssid: 'alice-home', app_state: 'background', ts: now,
  },
  points: [{ lat: 39.9042, lng: 116.4074, accuracy: 12, ts: now }],
}, alice.token);

const pushB = await apiCall(BASE, 'POST', '/api/locations', {
  state: {
    lat: 37.7749, lng: -122.4194, accuracy: 15, battery: 61, charging: true,
    net_type: 'cellular', app_state: 'background', ts: now,
  },
  points: [{ lat: 37.7749, lng: -122.4194, accuracy: 15, ts: now }],
}, bob.token);

check('Alice pushes her location', pushA.status === 202, pushA.status);
check('Bob pushes his location', pushB.status === 202, pushB.status);

const after = await apiCall(BASE, 'GET', '/api/me', null, alice.token);
const apart = after.json?.apart;

// Beijing to San Francisco is ~9,500 km; anything under 1000 would mean the
// server mixed the two up.
const km = apart ? apart.meters / 1000 : 0;
check('Alice sees a long-distance gap', km > 8000 && km < 11000, `${Math.round(km)} km`);
check('the reported distance is humanised', /km/.test(apart?.human || ''), apart?.human);

const partnerState = after.json?.partner_state;
check('Alice can see Bob\'s battery', partnerState?.battery === 61, partnerState?.battery);
check('Alice can see Bob\'s network', partnerState?.net_type === 'cellular', partnerState?.net_type);

// ------------------------------------------------------- render both in a UI
const { createServer } = await import('node:http');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const web = createServer((req, res) => {
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(WWW, path.normalize(rel).replace(/^(\.\.\/)+/, ''));
  if (!fs.existsSync(file)) { res.writeHead(404).end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => web.listen(8788, '127.0.0.1', r));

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

if (!ws) {
  check('browser started', false);
} else {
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
  const waitFor = async (expr, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr) === true) return true;
      await sleep(250);
    }
    return false;
  };

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Page.navigate', { url: 'http://127.0.0.1:8788/' });
    await waitFor(`!!document.querySelector('.auth-card h1')`, 15000);

    await ev(`document.getElementById('email').value = ${JSON.stringify(alice.email)}`);
    await ev(`document.getElementById('password').value = ${JSON.stringify(alice.password)}`);
    await ev(`document.getElementById('apiBase').value = ${JSON.stringify(BASE)}`);
    await ev(`document.getElementById('signIn').click()`);

    check('Alice signs in on the app', await waitFor(`!document.getElementById('tabbar').classList.contains('hidden')`, 20000));

    check('the globe is the first thing she sees',
      await waitFor(`document.getElementById('globe').width > 100`, 10000));

    await sleep(2500);
    const globeDistance = await ev(`document.getElementById('globeDistance')?.textContent || ''`);
    check('the globe caption shows the real distance', /9,?\d{3}/.test(globeDistance.replace(/\s/g, '')), globeDistance);

    // Two markers far apart: count both accent colours on the globe.
    const counts = await ev(`(() => {
      const cv = document.getElementById('globe');
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let green = 0, blue = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i+1], b = d[i+2];
        if (r > 90 && r < 160 && g > 185 && b < 115) green++;
        if (r > 80 && r < 130 && g > 120 && b > 220) blue++;
      }
      return JSON.stringify({ green, blue });
    })()`);
    const cj = JSON.parse(counts);
    check('Bob\'s marker is drawn on the globe', cj.green > 60, counts);
    check('Alice\'s marker is drawn on the globe', cj.blue > 60, counts);

    await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
      fs.writeFileSync(path.join(SHOTS, 'long-distance.png'), Buffer.from(r.data, 'base64'));
    });

    check('no uncaught JS errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (err) {
    check('browser scenario completed', false, err.message);
  } finally {
    try { await send('Browser.close'); } catch { /* ignore */ }
    chrome.kill();
  }
}

web.close();

console.log('');
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} long-distance checks passed`);
if (failed.length) {
  console.log('');
  console.log('failures:');
  for (const f of failed) console.log(`  - ${f.name}`);
}
process.exitCode = failed.length ? 1 : 0;
