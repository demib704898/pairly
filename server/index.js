// index.js - Pairly API server. Zero npm dependencies: http + node:sqlite.
'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const { Router, Hub, HttpError, sendJSON, readJSON, cookie, serveStatic, parseURL } = require('./lib/http');
const { open } = require('./lib/db');
const { createStore } = require('./lib/store');
const auth = require('./lib/auth');
const rules = require('./lib/rules');
const { distance, humanDistance, bearing } = require('./lib/geo');

const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const PORT = Number(process.env.PAIRLY_PORT || 8787);
const HOST = process.env.PAIRLY_HOST || '127.0.0.1';
const DB_FILE = process.env.PAIRLY_DB || path.join(__dirname, 'data', 'pairly.db');
const SESSION_TTL = 30 * 86400_000;
const SECURE_COOKIE = process.env.PAIRLY_SECURE_COOKIE === '1';

const db = open(DB_FILE);
const store = createStore(db);
const hub = new Hub();
const router = new Router();

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
class ApiError extends HttpError {}

function fail(status, code, detail) { throw new ApiError(status, code, detail); }

function currentUser(req) {
  // Two carriers, on purpose:
  //  * a browser session cookie, which the web client uses
  //  * an Authorization: Bearer token, because a cross-origin fetch (the iOS
  //    WebView) cannot set a Cookie header — it is a forbidden header name —
  //    and cannot read Set-Cookie either.
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  const token = bearer ? bearer[1] : cookie(req, 'sid');
  if (!token) return null;
  return store.sessionUser(auth.tokenHash(token));
}

function requireUser(req) {
  const u = currentUser(req);
  if (!u) fail(401, 'auth_required');
  return u;
}

function requirePair(userId) {
  const pair = store.activePairFor(userId);
  if (!pair) fail(409, 'no_active_pair', 'Pair with someone first');
  return pair;
}

function setSid(res, token, maxAgeSec) {
  const parts = [
    `sid=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`,
  ];
  if (SECURE_COOKIE) parts.push('Secure');
  res.setHeader('set-cookie', parts.join('; '));
}

function clearSid(res) {
  res.setHeader('set-cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validEmail(e) { return typeof e === 'string' && EMAIL_RX.test(e.trim()); }

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function sanitizeState(body, userId) {
  const lat = num(body.lat), lng = num(body.lng);
  const state = {
    user_id: userId,
    lat: lat == null ? null : clamp(lat, -90, 90),
    lng: lng == null ? null : clamp(lng, -180, 180),
    accuracy: num(body.accuracy),
    speed: num(body.speed),
    heading: num(body.heading),
    battery: body.battery == null ? null : clamp(num(body.battery) ?? 0, 0, 100),
    charging: body.charging == null ? null : (body.charging ? 1 : 0),
    net_type: ['wifi', 'cellular', 'offline', 'ethernet'].includes(body.net_type) ? body.net_type : null,
    net_ssid: typeof body.net_ssid === 'string' ? body.net_ssid.slice(0, 64) : null,
    app_state: ['foreground', 'background', 'offline'].includes(body.app_state) ? body.app_state : null,
    screen_minutes: body.screen_minutes == null ? null : clamp(num(body.screen_minutes) ?? 0, 0, 1440),
    unlocks: body.unlocks == null ? null : clamp(num(body.unlocks) ?? 0, 0, 10000),
    last_unlock_at: body.last_unlock_at == null ? null : num(body.last_unlock_at),
    device_model: typeof body.device_model === 'string' ? body.device_model.slice(0, 40) : null,
    device_os: typeof body.device_os === 'string' ? body.device_os.slice(0, 40) : null,
    in_call: body.in_call == null ? null : (body.in_call ? 1 : 0),
    call_started_at: body.call_started_at == null ? null : num(body.call_started_at),
    activity: ['still', 'walking', 'running', 'cycling', 'driving'].includes(body.activity) ? body.activity : null,
    asleep: body.asleep == null ? null : (body.asleep ? 1 : 0),
    ts: num(body.ts) ?? Date.now(),
  };
  if (state.ts > Date.now() + 60_000) state.ts = Date.now();
  return state;
}

function emit(userId, type, payload) {
  hub.send(userId, type, payload);
}

function pushTimeline(userId, events) {
  if (!events.length) return;
  emit(userId, 'timeline', { events: events.map((e) => ({ ...e, ts: e.payload?.ts ?? Date.now() })) });
}

// recompute geofence crossings for a watcher watching userId
function evalGeofences(watcherId, watchedId, state) {
  if (state.lat == null) return [];
  const fenced = store.listGeofences(watcherId).filter((f) => f.watch_user === watchedId);
  const out = [];
  for (const f of fenced) {
    const inside = distance(state, f) <= f.radius;
    const was = !!f.inside;
    if (inside === was) continue;
    store.setGeofenceInside(f.id, inside);
    const type = inside ? 'geofence-in' : 'geofence-out';
    if ((inside && !f.notify_in) || (!inside && !f.notify_out)) continue;
    const ev = {
      type,
      text: inside ? `${f.label}: arrived` : `${f.label}: left`,
      icon: inside ? '🎯' : '👋',
      payload: { ts: Date.now(), fence_id: f.id, label: f.label, lat: state.lat, lng: state.lng },
    };
    out.push(ev);
  }
  return out;
}

// ---------------------------------------------------------------------------
// auth
// ---------------------------------------------------------------------------
router.post('/api/auth/register', async (req, res) => {
  const b = await readJSON(req);
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  const name = String(b.display_name || '').trim().slice(0, 40) || email.split('@')[0];
  if (!validEmail(email)) fail(400, 'invalid_email');
  if (password.length < 8) fail(400, 'weak_password', 'Use at least 8 characters');
  if (store.userByEmail(email)) fail(409, 'email_taken');
  const user = store.createUser({
    id: auth.id('usr_'), email, display_name: name,
    avatar: null, pass_hash: auth.hashPassword(password),
  });
  const token = auth.newToken();
  const ttl = store.startSession(user.id, auth.tokenHash(token), SESSION_TTL, req.headers['user-agent']);
  setSid(res, token, Math.floor(ttl / 1000) * 1000 > 0 ? Math.floor(SESSION_TTL / 1000) : 3600);
  sendJSON(res, 201, { user: store.publicUser(user), token });
});

router.post('/api/auth/login', async (req, res) => {
  const b = await readJSON(req);
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  const user = store.userByEmail(email);
  if (!user || !auth.verifyPassword(password, user.pass_hash)) fail(401, 'bad_credentials');
  const token = auth.newToken();
  store.startSession(user.id, auth.tokenHash(token), SESSION_TTL, req.headers['user-agent']);
  setSid(res, token, Math.floor(SESSION_TTL / 1000));
  // The token is returned in the body as well as the cookie: a cross-origin
  // fetch (the iOS WebView loads the shell from capacitor://localhost) cannot
  // read Set-Cookie, so the native client has to keep it and send it back.
  sendJSON(res, 200, { user: store.publicUser(user), token });
});

router.post('/api/auth/logout', async (req, res) => {
  const token = cookie(req, 'sid');
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(auth.tokenHash(token));
  clearSid(res);
  sendJSON(res, 200, { ok: true });
});

// ---------------------------------------------------------------------------
// me / pairing
// ---------------------------------------------------------------------------
router.get('/api/me', (req, res) => {
  const u = requireUser(req);
  const pair = store.activePairFor(u.id);
  const body = store.overview(pair, u.id);
  body.consent = store.getConsent(u.id);
  body.invite = pair ? null : (store.liveInvite(u.id)?.code ?? null);
  body.partner_consent = body.partner ? store.getConsent(body.partner.id) : null;
  body.open_alerts = store.openAlerts(u.id);
  body.geofences = store.listGeofences(u.id);
  sendJSON(res, 200, body);
});

router.post('/api/pair/invite', (req, res) => {
  const u = requireUser(req);
  if (store.activePairFor(u.id)) fail(409, 'already_paired');
  const existing = store.liveInvite(u.id);
  if (existing) return sendJSON(res, 200, { code: existing.code, reused: true });
  let code = auth.inviteCode();
  for (let i = 0; i < 5; i++) {
    try { store.createInvite(auth.id('inv_'), u.id, code); return sendJSON(res, 201, { code }); }
    catch { code = auth.inviteCode(); }
  }
  fail(500, 'invite_failed');
});

router.post('/api/pair/join', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req);
  const code = String(b.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) fail(400, 'invalid_code');
  const r = store.redeemInvite(code, u.id);
  if (r.error) fail(409, r.error);
  const mePair = r.pair;
  const partnerId = store.partnerOf(mePair, u.id);
  emit(u.id, 'pair', { status: 'active' });
  emit(partnerId, 'pair', { status: 'active' });
  sendJSON(res, 201, { pair: { id: mePair.id, status: mePair.status } });
});

router.post('/api/pair/pause', async (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const b = await readJSON(req).catch(() => ({}));
  const paused = b.paused !== false;
  store.setPairStatus(pair.id, paused ? 'paused' : 'active', u.id);
  const partner = store.partnerOf(pair, u.id);
  emit(u.id, 'pair', { status: paused ? 'paused' : 'active' });
  emit(partner, 'pair', { status: paused ? 'paused' : 'active' });
  sendJSON(res, 200, { status: paused ? 'paused' : 'active' });
});

router.post('/api/pair/unpair', (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  store.setPairStatus(pair.id, 'unpaired', u.id);
  const partner = store.partnerOf(pair, u.id);
  emit(u.id, 'pair', { status: 'unpaired' });
  emit(partner, 'pair', { status: 'unpaired' });
  sendJSON(res, 200, { ok: true });
});

router.put('/api/consent', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req);
  const consent = store.setConsent(u.id, b);
  const pair = store.activePairFor(u.id);
  if (pair) emit(store.partnerOf(pair, u.id), 'consent', { user_id: u.id });
  sendJSON(res, 200, { consent });
});

router.patch('/api/me', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req);
  const name = typeof b.display_name === 'string' ? b.display_name.trim().slice(0, 40) : null;
  if (name) db.prepare('UPDATE users SET display_name=? WHERE id=?').run(name, u.id);
  sendJSON(res, 200, { user: store.publicUser(store.userById(u.id)) });
});

// ---------------------------------------------------------------------------
// telemetry ingest
// ---------------------------------------------------------------------------
router.post('/api/locations', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req, 2 * 1024 * 1024);
  const points = Array.isArray(b.points) ? b.points.slice(0, 2000) : [];
  let state = b.state && typeof b.state === 'object' ? b.state : (points.length ? points[points.length - 1] : null);
  if (!state) fail(400, 'no_state');

  const clean = sanitizeState(state, u.id);
  const prev = store.getLive(u.id);
  const consent = store.getConsent(u.id);

  // persist raw breadcrumbs (only if location sharing is on)
  let stored = 0;
  if (consent.share_location) {
    stored = store.addPoints(u.id, points.map((p) => ({
      lat: num(p.lat), lng: num(p.lng), accuracy: num(p.accuracy), speed: num(p.speed),
      battery: num(p.battery), charging: p.charging == null ? null : !!p.charging,
      net_type: p.net_type, app_state: p.app_state, ts: num(p.ts) ?? clean.ts,
    })).filter((p) => p.lat != null && p.lng != null));
  }

  const saved = store.saveLive(u.id, clean);

  // --- narration ----------------------------------------------------------
  const pair = store.activePairFor(u.id);
  const partnerId = pair ? store.partnerOf(pair, u.id) : null;
  const labels = pair ? store.placesBetween(u.id, Date.now() - 30 * 86400_000, Date.now())
    .filter((p) => p.label) : [];
  let events = rules.deriveEvents(prev, clean, { places: labels });
  events = rules.throttle(events, 30_000);
  if (partnerId) events = events.concat(evalGeofences(partnerId, u.id, clean));
  const inserted = events.length ? store.addEvents(u.id, events) : [];

  // push to self (so the sender's own timeline is consistent) and to partner
  pushTimeline(u.id, inserted);
  if (partnerId) {
    const redacted = store.redact(saved, consent);
    const timeline = inserted.filter((e) => !consent.share_location || e.type !== 'move');
    emit(partnerId, 'partner-state', {
      state: redacted,
      events: timeline.map((e) => ({ ...e, ts: e.payload?.ts ?? Date.now() })),
    });
  }

  sendJSON(res, 202, {
    accepted: stored,
    state: store.redact(saved, consent),
    events: inserted.map((e) => ({ ...e, ts: e.payload?.ts ?? Date.now() })),
  });
});

// ---------------------------------------------------------------------------
// timeline / history
// ---------------------------------------------------------------------------
router.get('/api/events', (req, res) => {
  const u = requireUser(req);
  const url = parseURL(req);
  const since = num(url.searchParams.get('since'));
  const limit = clamp(num(url.searchParams.get('limit')) ?? 80, 1, 500);
  const rows = store.recentEvents(u.id, limit);
  const out = rows
    .filter((r) => (since ? r.ts > since : true))
    .map((r) => ({ ...r, payload: safeJSON(r.payload) }));
  sendJSON(res, 200, { events: out });
});

router.get('/api/partner/events', (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const partner = store.partnerOf(pair, u.id);
  const url = parseURL(req);
  const limit = clamp(num(url.searchParams.get('limit')) ?? 80, 1, 500);
  const rows = store.recentEvents(partner, limit).map((r) => ({ ...r, payload: safeJSON(r.payload) }));
  sendJSON(res, 200, { events: rows });
});

// saved-place labels the requester has defined for the partner (used to name stops)
function fenceLabels(ownerId, watchedId) {
  return store.listGeofences(ownerId)
    .filter((f) => f.watch_user === watchedId)
    .map((f) => ({ label: f.label, lat: f.lat, lng: f.lng, radius: f.radius }));
}

router.get('/api/partner/route', (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const partner = store.partnerOf(pair, u.id);
  const url = parseURL(req);
  const to = num(url.searchParams.get('to')) ?? Date.now();
  const from = num(url.searchParams.get('from')) ?? (to - 86400_000);
  const pts = store.pointsBetween(partner, from, to);
  const labels = [...fenceLabels(u.id, partner), ...store.placesBetween(partner, from, to).filter((p) => p.label)];
  const stops = rules.detectStops(pts, { labels });
  const dist = pts.reduce((acc, p, i) => (i ? acc + distance(pts[i - 1], p) : 0), 0);
  sendJSON(res, 200, {
    from, to,
    points: pts.map((p) => ({ lat: p.lat, lng: p.lng, ts: p.ts, speed: p.speed })),
    stops,
    distance_m: Math.round(dist),
    distance_human: humanDistance(dist),
  });
});

router.get('/api/partner/report', (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const partner = store.partnerOf(pair, u.id);
  const url = parseURL(req);
  const day = url.searchParams.get('day') || new Date().toISOString().slice(0, 10);
  const report = store.getReport(partner, day);
  const state = store.getLive(partner);
  const from = Date.parse(day + 'T00:00:00');
  const labels = [...fenceLabels(u.id, partner), ...store.placesBetween(partner, from, from + 86400_000).filter((p) => p.label)];
  const stops = rules.detectStops(store.pointsBetween(partner, from, from + 86400_000), { labels });
  const consent = store.getConsent(partner);
  const events = store.eventsBetween(partner, from, from + 86400_000, 500);
  const calls = events.filter((e) => e.type === 'call-end');
  const callSeconds = calls.reduce((a, e) => {
    try { return a + (JSON.parse(e.payload || '{}').seconds || 0); } catch { return a; }
  }, 0);
  sendJSON(res, 200, {
    day,
    device: { model: state?.device_model ?? null, os: state?.device_os ?? null },
    report: report ? {
      ...report,
      screen_minutes: consent.share_screen ? report.screen_minutes : null,
      unlocks: consent.share_screen ? report.unlocks : null,
      top_apps: consent.share_screen ? report.top_apps : [],
    } : null,
    stops,
    places_count: stops.length,
    calls: { count: calls.length, seconds: callSeconds, human: callSeconds ? rules.durationShort(callSeconds) : null },
    battery: consent.share_battery ? state?.battery ?? null : null,
    net_type: consent.share_network ? state?.net_type ?? null : null,
    asleep: consent.share_sleep ? state?.asleep ?? null : null,
  });
});

router.post('/api/report', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req);
  const day = String(b.day || new Date().toISOString().slice(0, 10));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail(400, 'bad_day');
  const saved = store.upsertReport(u.id, day, {
    screen_minutes: num(b.screen_minutes) ?? 0,
    unlocks: num(b.unlocks) ?? 0,
    top_apps: Array.isArray(b.top_apps) ? b.top_apps.slice(0, 10) : [],
    net_log: Array.isArray(b.net_log) ? b.net_log.slice(0, 20) : [],
  });
  sendJSON(res, 200, { report: saved });
});

// ---------------------------------------------------------------------------
// geofences
// ---------------------------------------------------------------------------
router.get('/api/geofences', (req, res) => {
  const u = requireUser(req);
  sendJSON(res, 200, { geofences: store.listGeofences(u.id) });
});

router.post('/api/geofences', async (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const partner = store.partnerOf(pair, u.id);
  const b = await readJSON(req);
  const lat = num(b.lat), lng = num(b.lng), radius = num(b.radius) ?? 200;
  const label = String(b.label || '').trim().slice(0, 40);
  if (lat == null || lng == null) fail(400, 'bad_coords');
  if (!label) fail(400, 'label_required');
  const f = store.addGeofence({
    id: auth.id('geo_'), owner_id: u.id, watch_user: partner, label,
    lat: clamp(lat, -90, 90), lng: clamp(lng, -180, 180), radius: clamp(radius, 50, 5000),
    notify_in: b.notify_in !== false, notify_out: b.notify_out !== false,
  });
  sendJSON(res, 201, { geofence: f });
});

router.del('/api/geofences/:id', (req, res, params) => {
  const u = requireUser(req);
  const ok = store.deleteGeofence(u.id, params.id);
  if (!ok) fail(404, 'not_found');
  sendJSON(res, 200, { ok: true });
});

// ---------------------------------------------------------------------------
// sos
// ---------------------------------------------------------------------------
router.post('/api/sos', async (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const partner = store.partnerOf(pair, u.id);
  const b = await readJSON(req).catch(() => ({}));
  const state = store.getLive(u.id);
  const alert = store.addAlert({
    id: auth.id('sos_'), from_user: u.id, to_user: partner,
    lat: num(b.lat) ?? state?.lat ?? null,
    lng: num(b.lng) ?? state?.lng ?? null,
    message: String(b.message || '').slice(0, 200) || 'Needs help',
  });
  emit(partner, 'sos', { alert, from: store.publicUser(u) });
  sendJSON(res, 201, { alert });
});

router.post('/api/sos/:id/ack', (req, res, params) => {
  const u = requireUser(req);
  const ok = store.ackAlert(params.id, u.id);
  if (!ok) fail(404, 'not_found');
  sendJSON(res, 200, { ok: true });
});

// ---------------------------------------------------------------------------
// manual notes (things phones cannot observe)
// ---------------------------------------------------------------------------
router.post('/api/notes', async (req, res) => {
  const u = requireUser(req);
  const b = await readJSON(req);
  const text = String(b.text || '').trim().slice(0, 120);
  if (!text) fail(400, 'empty_note');
  const [row] = store.addEvents(u.id, [{
    type: 'note', text, icon: '📝', payload: { ts: Date.now(), manual: true },
  }]);
  const pair = store.activePairFor(u.id);
  if (pair) emit(store.partnerOf(pair, u.id), 'partner-state', { events: [{ ...row, ts: row.payload.ts }] });
  pushTimeline(u.id, [row]);
  sendJSON(res, 201, { event: { ...row, ts: row.payload.ts } });
});

// ---------------------------------------------------------------------------
// plan (demo checkout - no real payment)
// ---------------------------------------------------------------------------
router.post('/api/plan', async (req, res) => {
  const u = requireUser(req);
  const pair = requirePair(u.id);
  const b = await readJSON(req);
  const plans = { monthly: 30, quarterly: 90, yearly: 365, trial: 7, none: 0 };
  const plan = String(b.plan || 'none');
  if (!(plan in plans)) fail(400, 'unknown_plan');
  const ent = store.setPlan(pair.id, plan, plans[plan]);
  sendJSON(res, 200, { entitlement: ent });
});

// ---------------------------------------------------------------------------
// sse
// ---------------------------------------------------------------------------
router.get('/api/stream', (req, res) => {
  const u = requireUser(req);
  hub.add(u.id, res);
  req.on('close', () => { /* hub cleans up on res close */ });
});

router.get('/healthz', (req, res) => {
  sendJSON(res, 200, {
    ok: true,
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    pairs: db.prepare("SELECT COUNT(*) c FROM pairs WHERE status='active'").get().c,
    streams: [...hub.clients.values()].reduce((a, s) => a + s.size, 0),
    uptime_s: Math.round(process.uptime()),
  });
});

function safeJSON(s) { try { return JSON.parse(s || '{}'); } catch { return {}; } }

// ---------------------------------------------------------------------------
// server
// ---------------------------------------------------------------------------
function sendCORS(res, origin) {
  // The iOS WebView loads the shell from capacitor://localhost (or
  // https://localhost), so every API call is cross-origin from the browser's
  // point of view. The session cookie travels as an explicit Cookie header
  // rather than a browser-managed cookie, so credentials are not needed here —
  // but the origin still has to be allowed or the fetch never leaves.
  if (!origin) return;
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type, authorization');
  res.setHeader('access-control-expose-headers', 'set-cookie');
  res.setHeader('access-control-max-age', '600');
}

const server = http.createServer(async (req, res) => {
  const url = parseURL(req);
  const pathname = url.pathname;

  const origin = req.headers.origin;
  if (origin) {
    sendCORS(res, origin);
    // Preflight: answer before routing so no handler has to know about it.
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
  }

  if (pathname === '/healthz') {
    return sendJSON(res, 200, {
      ok: true,
      users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
      pairs: db.prepare("SELECT COUNT(*) c FROM pairs WHERE status='active'").get().c,
      streams: [...hub.clients.values()].reduce((a, s) => a + s.size, 0),
      uptime_s: Math.round(process.uptime()),
    });
  }

  if (pathname.startsWith('/api/')) {
    const route = router.match(req.method, pathname);
    if (!route) return sendJSON(res, 404, { error: 'not_found' });
    try {
      await route.handler(req, res, route.params);
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJSON(res, err.status, { error: err.code, detail: err.detail || null });
      }
      console.error('[api]', req.method, pathname, err);
      if (!res.headersSent) sendJSON(res, 500, { error: 'internal' });
      else res.end();
    }
    return;
  }

  if (serveStatic(WEB_DIR, req, res, pathname)) return;
  // SPA fallback for hash-less deep links
  if (!path.extname(pathname)) {
    const index = path.join(WEB_DIR, 'index.html');
    if (fs.existsSync(index)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      fs.createReadStream(index).pipe(res);
      return;
    }
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const demo = process.env.PAIRLY_SEED === '1';
    console.log(`Pairly API  http://${HOST}:${PORT}  (db: ${DB_FILE})`);
    if (demo) {
      try {
        require('../scripts/seed').seed(store, db, auth);
        console.log('Seeded demo accounts: demo-a@pairly.local / demo-b@pairly.local (password: pairly-demo)');
      } catch (e) { console.error('seed failed', e.message); }
    }
  });
}

module.exports = { server, store, db, hub, router, sanitizeState, evalGeofences };
