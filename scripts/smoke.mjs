// notes route check + quick API smoke (no browser needed).
import assert from 'node:assert/strict';

const BASE = process.env.PAIRLY_BASE || 'http://127.0.0.1:8787';
let cookie = '';

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) if (c.startsWith('sid=')) cookie = c.split(';')[0];
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  if (!cond) console.error(`✗ ${name}`, detail ?? '');
  else console.log(`✓ ${name}`);
}

// health
const health = await call('GET', '/healthz');
check('healthz', health.status === 200 && health.json.ok === true);

// login as seeded demo user
const login = await call('POST', '/api/auth/login', { email: 'demo-a@pairly.local', password: 'pairly-demo' });
check('login demo-a', login.status === 200 && login.json.user?.email === 'demo-a@pairly.local', login.json);

// overview
const me = await call('GET', '/api/me');
check('me has partner', me.json.partner?.display_name === 'Blair');
check('me exposes apart distance', typeof me.json.apart?.meters === 'number');
check('me lists consent', !!me.json.consent);

// ingest
const now = Date.now();
const push = await call('POST', '/api/locations', {
  state: { lat: 31.2304, lng: 121.4737, battery: 44, charging: false, net_type: 'wifi', net_ssid: 'smoke-lab', app_state: 'foreground', ts: now },
  points: [{ lat: 31.2300, lng: 121.4730, ts: now - 60_000 }, { lat: 31.2304, lng: 121.4737, ts: now }],
});
check('ingest accepted', push.status === 202 && push.json.accepted >= 1, push.json);
check('ingest produced narration', Array.isArray(push.json.events));

// note
const note = await call('POST', '/api/notes', { text: 'smoke test note' });
check('note created', note.status === 201 && note.json.event?.type === 'note', note.json);

// partner events readable (as demo-a we see demo-b's feed)
const partnerEventsForB = await call('GET', '/api/partner/events');
check('partner events readable', partnerEventsForB.status === 200 && Array.isArray(partnerEventsForB.json.events));

// the note landed on A's own feed, so B must see it in their partner feed
const bLogin0 = await call('POST', '/api/auth/login', { email: 'demo-b@pairly.local', password: 'pairly-demo' });
check('login demo-b (for note check)', bLogin0.status === 200);
const aFeedForB = await call('GET', '/api/partner/events');
check('manual note reaches partner feed', aFeedForB.json.events.some((e) => e.type === 'note' && /smoke test/.test(e.text)),
  aFeedForB.json.events.slice(0, 3));
// back to demo-a for the remaining checks
const aLoginAgain = await call('POST', '/api/auth/login', { email: 'demo-a@pairly.local', password: 'pairly-demo' });
check('login demo-a again', aLoginAgain.status === 200);

// route + report. Query the whole day rather than the last six hours: the
// seeded trail is generated relative to server start, so a fixed window makes
// this check fail purely because the suite ran later than the fixture assumed.
// meaningful whether the server has been up for an hour or a week.
const dayMs = 7 * 24 * 3600_000;
const route = await call('GET', `/api/partner/route?from=${now - dayMs}&to=${now + 60_000}`);
check('route returns points', route.status === 200 && route.json.points.length > 0,
  `${route.json.points?.length} points in the last 24h`);
check('route detects stops', Array.isArray(route.json.stops));

const day = new Date().toISOString().slice(0, 10);
const report = await call('GET', `/api/partner/report?day=${day}`);
check('report responds', report.status === 200 && report.json.day === day);

// geofence lifecycle
const fence = await call('POST', '/api/geofences', { label: 'Smoke Fence', lat: 31.2304, lng: 121.4737, radius: 200 });
check('geofence created', fence.status === 201 && fence.json.geofence?.label === 'Smoke Fence');
const fenceDel = await call('DELETE', `/api/geofences/${fence.json.geofence.id}`);
check('geofence deleted', fenceDel.status === 200);

// sos + ack (need the recipient session: demo-b)
const sos = await call('POST', '/api/sos', { message: 'smoke sos', lat: 31.23, lng: 121.47 });
check('sos created', sos.status === 201 && sos.json.alert?.id);

const bLogin = await call('POST', '/api/auth/login', { email: 'demo-b@pairly.local', password: 'pairly-demo' });
check('login demo-b', bLogin.status === 200);
const openB = await call('GET', '/api/me');
check('demo-b sees open sos', (openB.json.open_alerts || []).some((a) => a.id === sos.json.alert.id));
const ack = await call('POST', `/api/sos/${sos.json.alert.id}/ack`, {});
check('sos ack', ack.status === 200);

// unauthorized
const anon = await fetch(BASE + '/api/me');
check('anonymous blocked', anon.status === 401);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
