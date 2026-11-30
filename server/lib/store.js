// store.js - thin, typed access layer over node:sqlite. No ORM, explicit SQL.
'use strict';
const { distance, humanDistance } = require('./geo');

function now() { return Date.now(); }

function createStore(db) {
  const q = (sql) => db.prepare(sql);

  // ---- users ---------------------------------------------------------------
  const userByIdStmt = q('SELECT * FROM users WHERE id = ?');
  const userByEmailStmt = q('SELECT * FROM users WHERE email = ?');
  const insertUser = q(`INSERT INTO users(id,email,display_name,avatar,pass_hash,created_at,last_seen)
                        VALUES(?,?,?,?,?,?,?)`);
  const userById = (id) => userByIdStmt.get(id) || null;
  const userByEmail = (email) => userByEmailStmt.get(String(email || '').toLowerCase()) || null;

  function createUser({ id, email, display_name, avatar, pass_hash }) {
    const t = now();
    insertUser.run(id, email.toLowerCase(), display_name, avatar || null, pass_hash, t, t);
    db.prepare('INSERT INTO consents(user_id,updated_at) VALUES(?,?)').run(id, t);
    return userById(id);
  }

  // ---- sessions ------------------------------------------------------------
  const insertSession = q('INSERT INTO sessions(token_hash,user_id,created_at,expires_at,device) VALUES(?,?,?,?,?)');
  const findSession = q('SELECT * FROM sessions WHERE token_hash = ?');
  function startSession(userId, tokenHash, ttlMs, device) {
    const t = now();
    insertSession.run(tokenHash, userId, t, t + ttlMs, device || null);
    return t + ttlMs;
  }
  function sessionUser(tokenHash) {
    const s = findSession.get(tokenHash);
    if (!s) return null;
    if (s.expires_at < now()) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash); return null; }
    return userById(s.user_id) || null;
  }

  // ---- pairs ---------------------------------------------------------------
  function activePairFor(userId) {
    return db.prepare(`SELECT * FROM pairs WHERE status='active' AND (a_user=? OR b_user=?)`).get(userId, userId) || null;
  }
  function partnerOf(pair, userId) {
    // An unpaired user has no partner; callers rely on null rather than a throw
    // (this used to be a bare `null;` statement, which made every /api/me call
    // for a fresh account return 500).
    if (!pair) return null;
    return pair.a_user === userId ? pair.b_user : pair.a_user;
  }
  function createPair(aUser, bUser) {
    const id = 'pair_' + Math.random().toString(36).slice(2, 10);
    db.prepare('INSERT INTO pairs(id,a_user,b_user,created_at,status) VALUES(?,?,?,?,?)')
      .run(id, aUser, bUser, now(), 'active');
    db.prepare(`INSERT INTO entitlements(pair_id,plan,started_at,expire_at) VALUES(?,?,?,?)`)
      .run(id, 'trial', now(), now() + 7 * 86400_000);
    return db.prepare('SELECT * FROM pairs WHERE id=?').get(id);
  }
  function setPairStatus(pairId, status, by) {
    db.prepare('UPDATE pairs SET status=?, paused_by=? WHERE id=?').run(status, by || null, pairId);
  }

  // ---- invites -------------------------------------------------------------
  function createInvite(id, userId, code) {
    db.prepare('INSERT INTO invites(code,user_id,created_at) VALUES(?,?,?)').run(code, userId, now());
    return code;
  }
  function liveInvite(userId) {
    return db.prepare('SELECT * FROM invites WHERE user_id=? AND used_at IS NULL ORDER BY created_at DESC').get(userId) || null;
  }
  function redeemInvite(code, userId) {
    const inv = db.prepare('SELECT * FROM invites WHERE code=? AND used_at IS NULL').get(code.toUpperCase());
    if (!inv) return { error: 'invalid_code' };
    if (inv.user_id === userId) return { error: 'self_invite' };
    if (activePairFor(userId)) return { error: 'already_paired' };
    if (activePairFor(inv.user_id)) return { error: 'partner_taken' };
    const pair = createPair(inv.user_id, userId);
    db.prepare('UPDATE invites SET used_at=?, used_by=? WHERE code=?').run(now(), userId, code.toUpperCase());
    return { pair };
  }

  // ---- consents ------------------------------------------------------------
  const CONSENT_FIELDS = new Set(['share_location', 'share_battery', 'share_network', 'share_screen', 'share_sleep']);
  function getConsent(userId) {
    return db.prepare('SELECT * FROM consents WHERE user_id=?').get(userId) ||
      { user_id: userId, share_location: 1, share_battery: 1, share_network: 1, share_screen: 0, share_sleep: 0 };
  }
  function setConsent(userId, patch) {
    const cur = getConsent(userId);
    const next = { ...cur };
    for (const [k, v] of Object.entries(patch || {})) if (CONSENT_FIELDS.has(k)) next[k] = v ? 1 : 0;
    db.prepare(`INSERT INTO consents(user_id,share_location,share_battery,share_network,share_screen,share_sleep,updated_at)
                VALUES(?,?,?,?,?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET share_location=excluded.share_location,
                  share_battery=excluded.share_battery, share_network=excluded.share_network,
                  share_screen=excluded.share_screen, share_sleep=excluded.share_sleep,
                  updated_at=excluded.updated_at`)
      .run(userId, next.share_location, next.share_battery, next.share_network, next.share_screen, next.share_sleep, now());
    return getConsent(userId);
  }

  /** Strip fields the partner has not consented to share. */
  function redact(state, consent) {
    if (!state) return null;
    const out = { ...state };
    if (!consent?.share_battery) { delete out.battery; delete out.charging; }
    if (!consent?.share_network) { delete out.net_type; delete out.net_ssid; }
    if (!consent?.share_screen) { delete out.screen_minutes; delete out.unlocks; delete out.last_unlock_at; }
    if (!consent?.share_location) { delete out.lat; delete out.lng; delete out.accuracy; delete out.speed; delete out.heading; }
    if (!consent?.share_sleep) { delete out.asleep; }
    out.redacted = {
      battery: !consent?.share_battery,
      network: !consent?.share_network,
      screen: !consent?.share_screen,
      location: !consent?.share_location,
      sleep: !consent?.share_sleep,
    };
    return out;
  }

  // ---- live state + points -------------------------------------------------
  const UPSERT_STATE = `INSERT INTO live_state
    (user_id,lat,lng,accuracy,speed,heading,battery,charging,net_type,net_ssid,app_state,
     screen_minutes,unlocks,last_unlock_at,device_model,device_os,in_call,call_started_at,activity,asleep,ts)
    VALUES(@user_id,@lat,@lng,@accuracy,@speed,@heading,@battery,@charging,@net_type,@net_ssid,@app_state,
           @screen_minutes,@unlocks,@last_unlock_at,@device_model,@device_os,@in_call,@call_started_at,@activity,@asleep,@ts)
    ON CONFLICT(user_id) DO UPDATE SET
      lat=CASE WHEN excluded.lat IS NULL THEN live_state.lat ELSE excluded.lat END,
      lng=CASE WHEN excluded.lng IS NULL THEN live_state.lng ELSE excluded.lng END,
      accuracy=COALESCE(excluded.accuracy, live_state.accuracy),
      speed=COALESCE(excluded.speed, live_state.speed),
      heading=COALESCE(excluded.heading, live_state.heading),
      battery=COALESCE(excluded.battery, live_state.battery),
      charging=COALESCE(excluded.charging, live_state.charging),
      net_type=COALESCE(excluded.net_type, live_state.net_type),
      net_ssid=COALESCE(excluded.net_ssid, live_state.net_ssid),
      app_state=COALESCE(excluded.app_state, live_state.app_state),
      screen_minutes=COALESCE(excluded.screen_minutes, live_state.screen_minutes),
      unlocks=COALESCE(excluded.unlocks, live_state.unlocks),
      last_unlock_at=COALESCE(excluded.last_unlock_at, live_state.last_unlock_at),
      device_model=COALESCE(excluded.device_model, live_state.device_model),
      device_os=COALESCE(excluded.device_os, live_state.device_os),
      in_call=COALESCE(excluded.in_call, live_state.in_call),
      call_started_at=COALESCE(excluded.call_started_at, live_state.call_started_at),
      activity=COALESCE(excluded.activity, live_state.activity),
      asleep=COALESCE(excluded.asleep, live_state.asleep),
      ts=COALESCE(excluded.ts, live_state.ts)`;
  const upsertStateStmt = q(UPSERT_STATE);

  function getLive(userId) {
    return db.prepare('SELECT * FROM live_state WHERE user_id=?').get(userId) || null;
  }
  function saveLive(userId, s) {
    upsertStateStmt.run({
      user_id: userId,
      lat: s.lat ?? null, lng: s.lng ?? null, accuracy: s.accuracy ?? null,
      speed: s.speed ?? null, heading: s.heading ?? null,
      battery: s.battery ?? null, charging: s.charging ?? null,
      net_type: s.net_type ?? null, net_ssid: s.net_ssid ?? null,
      app_state: s.app_state ?? null,
      screen_minutes: s.screen_minutes ?? null, unlocks: s.unlocks ?? null,
      last_unlock_at: s.last_unlock_at ?? null,
      device_model: s.device_model ?? null, device_os: s.device_os ?? null,
      in_call: s.in_call ?? null, call_started_at: s.call_started_at ?? null,
      activity: s.activity ?? null, asleep: s.asleep ?? null,
      ts: s.ts ?? now(),
    });
    db.prepare('UPDATE users SET last_seen=? WHERE id=?').run(now(), userId);
    return getLive(userId);
  }

  const insertPoint = q(`INSERT INTO location_points(user_id,lat,lng,accuracy,speed,battery,charging,net_type,app_state,ts)
                         VALUES(?,?,?,?,?,?,?,?,?,?)`);
  function addPoints(userId, points) {
    let n = 0;
    for (const p of points) {
      if (p.lat == null || p.lng == null) continue;
      insertPoint.run(userId, p.lat, p.lng, p.accuracy ?? null, p.speed ?? null, p.battery ?? null,
        p.charging == null ? null : (p.charging ? 1 : 0), p.net_type ?? null, p.app_state ?? null, p.ts ?? now());
      n++;
    }
    return n;
  }
  function pointsBetween(userId, from, to) {
    return db.prepare('SELECT * FROM location_points WHERE user_id=? AND ts>=? AND ts<=? ORDER BY ts ASC')
      .all(userId, from, to);
  }

  // ---- places --------------------------------------------------------------
  function upsertPlace(userId, place) {
    const exists = db.prepare('SELECT * FROM places WHERE user_id=? AND enter_at=?').get(userId, place.enter_at);
    if (exists) return exists;
    db.prepare('INSERT INTO places(user_id,lat,lng,label,enter_at,exit_at,seconds) VALUES(?,?,?,?,?,?,?)')
      .run(userId, place.lat, place.lng, place.label ?? null, place.enter_at, place.exit_at ?? null, place.seconds ?? 0);
    return db.prepare('SELECT * FROM places WHERE user_id=? AND enter_at=?').get(userId, place.enter_at);
  }
  function placesBetween(userId, from, to) {
    return db.prepare('SELECT * FROM places WHERE user_id=? AND enter_at>=? AND enter_at<=? ORDER BY enter_at ASC')
      .all(userId, from, to);
  }

  // ---- events --------------------------------------------------------------
  const insertEvent = q('INSERT INTO events(user_id,type,text,icon,payload,ts) VALUES(?,?,?,?,?,?)');
  function addEvents(userId, events) {
    const ids = [];
    for (const e of events) {
      const r = insertEvent.run(userId, e.type, e.text, e.icon || null, JSON.stringify(e.payload || {}), e.payload?.ts ?? now());
      ids.push({ id: Number(r.lastInsertRowid), ...e });
    }
    return ids;
  }
  function eventsBetween(userId, from, to, limit = 500) {
    return db.prepare('SELECT * FROM events WHERE user_id=? AND ts>=? AND ts<=? ORDER BY ts DESC LIMIT ?')
      .all(userId, from, to, limit);
  }
  function recentEvents(userId, limit = 60) {
    return db.prepare('SELECT * FROM events WHERE user_id=? ORDER BY ts DESC LIMIT ?').all(userId, limit);
  }

  // ---- geofences -----------------------------------------------------------
  function addGeofence(f) {
    db.prepare(`INSERT INTO geofences(id,owner_id,watch_user,label,lat,lng,radius,notify_in,notify_out,inside,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,0,?)`)
      .run(f.id, f.owner_id, f.watch_user, f.label, f.lat, f.lng, f.radius, f.notify_in ? 1 : 0, f.notify_out ? 1 : 0, now());
    return db.prepare('SELECT * FROM geofences WHERE id=?').get(f.id);
  }
  function listGeofences(ownerId) {
    return db.prepare('SELECT * FROM geofences WHERE owner_id=? ORDER BY created_at ASC').all(ownerId);
  }
  function deleteGeofence(ownerId, id) {
    return db.prepare('DELETE FROM geofences WHERE owner_id=? AND id=?').run(ownerId, id).changes > 0;
  }
  function setGeofenceInside(id, inside) {
    db.prepare('UPDATE geofences SET inside=? WHERE id=?').run(inside ? 1 : 0, id);
  }

  // ---- alerts --------------------------------------------------------------
  function addAlert(a) {
    db.prepare('INSERT INTO alerts(id,from_user,to_user,lat,lng,message,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(a.id, a.from_user, a.to_user, a.lat ?? null, a.lng ?? null, a.message ?? null, now());
    return db.prepare('SELECT * FROM alerts WHERE id=?').get(a.id);
  }
  function ackAlert(id, toUser) {
    return db.prepare('UPDATE alerts SET ack_at=? WHERE id=? AND to_user=?').run(now(), id, toUser).changes > 0;
  }
  function openAlerts(toUser) {
    return db.prepare('SELECT * FROM alerts WHERE to_user=? AND ack_at IS NULL ORDER BY created_at DESC').all(toUser);
  }

  // ---- entitlements --------------------------------------------------------
  function entitlement(pairId) {
    return db.prepare('SELECT * FROM entitlements WHERE pair_id=?').get(pairId) || null;
  }
  function isPro(pairId) {
    const e = entitlement(pairId);
    if (!e) return false;
    if (e.plan === 'none') return false;
    return e.expire_at > now();
  }
  function setPlan(pairId, plan, days) {
    const started = now();
    db.prepare(`INSERT INTO entitlements(pair_id,plan,started_at,expire_at) VALUES(?,?,?,?)
                ON CONFLICT(pair_id) DO UPDATE SET plan=excluded.plan, started_at=excluded.started_at,
                  expire_at=excluded.expire_at`)
      .run(pairId, plan, started, days ? started + days * 86400_000 : 0);
    return entitlement(pairId);
  }

  // ---- device reports ------------------------------------------------------
  function upsertReport(userId, day, patch) {
    const cur = db.prepare('SELECT * FROM device_reports WHERE user_id=? AND day=?').get(userId, day);
    if (!cur) {
      db.prepare(`INSERT INTO device_reports(user_id,day,screen_minutes,unlocks,top_apps,net_log,updated_at)
                  VALUES(?,?,?,?,?,?,?)`)
        .run(userId, day, patch.screen_minutes ?? 0, patch.unlocks ?? 0,
          JSON.stringify(patch.top_apps ?? []), JSON.stringify(patch.net_log ?? []), now());
    } else {
      db.prepare(`UPDATE device_reports SET screen_minutes=?,unlocks=?,top_apps=?,net_log=?,updated_at=?
                  WHERE user_id=? AND day=?`)
        .run(patch.screen_minutes ?? cur.screen_minutes, patch.unlocks ?? cur.unlocks,
          JSON.stringify(patch.top_apps ?? JSON.parse(cur.top_apps || '[]')),
          JSON.stringify(patch.net_log ?? JSON.parse(cur.net_log || '[]')),
          now(), userId, day);
    }
    return db.prepare('SELECT * FROM device_reports WHERE user_id=? AND day=?').get(userId, day);
  }
  function getReport(userId, day) {
    const r = db.prepare('SELECT * FROM device_reports WHERE user_id=? AND day=?').get(userId, day);
    if (!r) return null;
    return { ...r, top_apps: JSON.parse(r.top_apps || '[]'), net_log: JSON.parse(r.net_log || '[]') };
  }

  // ---- dashboard -----------------------------------------------------------
  function overview(pair, meId) {
    const partnerId = partnerOf(pair, meId);
    const me = userById(meId);
    const them = partnerId ? userById(partnerId) : null;
    const myState = redact(getLive(meId), getConsent(meId));
    const theirState = them ? redact(getLive(partnerId), getConsent(partnerId)) : null;
    let apart = null;
    if (myState?.lat != null && theirState?.lat != null) {
      const m = distance(myState, theirState);
      apart = { meters: Math.round(m), human: humanDistance(m) };
    }
    return {
      me: publicUser(me),
      partner: them ? publicUser(them) : null,
      pair: pair ? { id: pair.id, status: pair.status, created_at: pair.created_at } : null,
      my_state: myState,
      partner_state: theirState,
      apart,
      pro: pair ? isPro(pair.id) : false,
      entitlement: pair ? entitlement(pair.id) : null,
    };
  }

  function publicUser(u) {
    if (!u) return null;
    return { id: u.id, display_name: u.display_name, avatar: u.avatar, email: u.email, last_seen: u.last_seen };
  }

  return {
    db, now, createUser, userByEmail, userById, publicUser,
    startSession, sessionUser,
    activePairFor, partnerOf, createPair, setPairStatus,
    createInvite, liveInvite, redeemInvite,
    getConsent, setConsent, redact,
    getLive, saveLive, addPoints, pointsBetween,
    upsertPlace, placesBetween,
    addEvents, eventsBetween, recentEvents,
    addGeofence, listGeofences, deleteGeofence, setGeofenceInside,
    addAlert, ackAlert, openAlerts,
    entitlement, isPro, setPlan,
    upsertReport, getReport,
    overview,
  };
}

module.exports = { createStore };
