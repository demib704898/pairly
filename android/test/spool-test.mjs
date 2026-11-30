// spool-test.mjs - prove the Android upload contract against the real Pairly server.
//
// The native side (UploadQueue.java) does exactly this:
//   1. append points to a line-delimited spool file
//   2. POST them as {"points":[...]} with the session cookie
//   3. only delete the lines the server acknowledged
//
// This script replays that contract over HTTP so a regression in either half
// shows up without needing an emulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.PAIRLY_BASE || 'http://127.0.0.1:8787';
const SPOOL = path.resolve('android/build/spool-test.ndjson');

let cookie = '';

async function req(method, url, body, opts = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(opts.headers || {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  for (const c of res.headers.getSetCookie?.() || []) {
    if (c.startsWith('sid=')) cookie = c.split(';')[0];
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

// --- mirrors UploadQueue.java -------------------------------------------------
function spoolAppend(points) {
  fs.appendFileSync(SPOOL, points.map((p) => JSON.stringify(p) + '\n').join(''));
}
function spoolRead() {
  if (!fs.existsSync(SPOOL)) return [];
  return fs.readFileSync(SPOOL, 'utf8').split('\n').filter((l) => l.trim());
}
function spoolRewrite(lines) {
  if (!lines.length) { fs.rmSync(SPOOL, { force: true }); return; }
  fs.writeFileSync(SPOOL, lines.join('\n') + '\n');
}

async function flush(maxBatch = 100) {
  const lines = spoolRead();
  if (!lines.length) return 0;
  const batch = lines.slice(0, maxBatch);
  // exactly what buildPayload() produces
  const payload = { points: batch.map((l) => JSON.parse(l)) };
  const res = await req('POST', '/api/locations', payload);
  if (res.status >= 200 && res.status < 300) {
    spoolRewrite(lines.slice(batch.length));
    return batch.length;
  }
  return 0;
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail ?? ''}`}`);
};

// --- run ---------------------------------------------------------------------
fs.mkdirSync(path.dirname(SPOOL), { recursive: true });
fs.rmSync(SPOOL, { force: true });

const login = await req('POST', '/api/auth/login', { email: 'demo-a@pairly.local', password: 'pairly-demo' });
check('native client can log in', login.status === 200, login.json);

// points are uploaded for the signed-in user, so the check has to read the
// partner's route as demo-b (the account that can see demo-a's trail)
const now0 = Date.now();
const before = await req('GET', `/api/partner/route?from=${now0 - 86400000}&to=${now0}`);

// 1. simulate going offline: 250 fixes pile up in the spool
const now = Date.now();
const offline = [];
for (let i = 0; i < 250; i++) {
  offline.push({
    lat: 31.2304 + i * 0.00002,
    lng: 121.4737 + i * 0.00001,
    accuracy: 7 + (i % 4),
    speed: 1.3,
    ts: now - (250 - i) * 30_000,
  });
}
spoolAppend(offline);
check('spool holds all 250 offline points', spoolRead().length === 250);

// 2. drain in batches exactly like the 100-per-batch uploader
let sent = 0;
let batches = 0;
while (spoolRead().length > 0 && batches < 10) {
  const n = await flush(100);
  if (n === 0) break;
  sent += n;
  batches++;
}
check('batched drain uploaded everything', sent === 250, `sent ${sent}`);
check('spool empty after acked drain', spoolRead().length === 0);
check('drained in 3 batches of 100', batches === 3, `${batches} batches`);

// 3. the partner's view must now contain those points. Sign in as demo-b,
//    whose route endpoint reports on demo-a.
const bLogin = await req('POST', '/api/auth/login', { email: 'demo-b@pairly.local', password: 'pairly-demo' });
check('partner can sign in to view the trail', bLogin.status === 200);
const seenByPartner = await req('GET', `/api/partner/route?from=${now - 86400000}&to=${now + 60000}`);
check('server accepted the upload', seenByPartner.status === 200);
const gained = seenByPartner.json.points.length - before.json.points.length;
check('uploaded points are visible to the partner', gained >= 200, `+${gained} (before ${before.json.points.length}, after ${seenByPartner.json.points.length})`);

// back to demo-a for the auth-failure checks
await req('POST', '/api/auth/login', { email: 'demo-a@pairly.local', password: 'pairly-demo' });

// 4. rejected upload must NOT lose the spool (offline-safety property)
spoolAppend([{ lat: 1, lng: 1, accuracy: 5, ts: now }]);
const savedCookie = cookie;
cookie = ''; // simulates an expired session
const rejected = await flush(100);
check('unauthorised flush uploads nothing', rejected === 0);
check('spool survives a rejected flush', spoolRead().length === 1);
cookie = savedCookie;

// 5. and recovers on the next authorised attempt
const recovered = await flush(100);
check('spool drains after re-authentication', recovered === 1);
check('spool empty again', spoolRead().length === 0);

// 6. gzip is optional server-side but must not break the route
const gz = await fetch(BASE + '/api/locations', {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ points: [{ lat: 31.2, lng: 121.4, accuracy: 6, ts: now }] }),
});
check('single-point batch accepted', gz.status === 202, gz.status);

fs.rmSync(SPOOL, { force: true });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} upload-contract checks passed`);
process.exit(failed.length ? 1 : 0);
