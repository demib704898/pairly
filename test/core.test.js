// Node test suite: rules engine, geo math, store invariants, HTTP contract.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const rules = require('../server/lib/rules');
const geo = require('../server/lib/geo');
const auth = require('../server/lib/auth');
const { open } = require('../server/lib/db');
const { createStore } = require('../server/lib/store');

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairly-'));
  return open(path.join(dir, 'test.db'));
}

// ---------------------------------------------------------------- geo ------
test('distance is symmetric and roughly correct', () => {
  const a = { lat: 31.2304, lng: 121.4737 };
  const b = { lat: 31.2404, lng: 121.4737 }; // ~1.11 km north
  const d1 = geo.distance(a, b);
  const d2 = geo.distance(b, a);
  assert.equal(Math.round(d1), Math.round(d2));
  assert.ok(d1 > 1000 && d1 < 1200, `unexpected distance ${d1}`);
});

test('humanDistance switches units at 1 km', () => {
  assert.equal(geo.humanDistance(420), '420 m');
  assert.equal(geo.humanDistance(1500), '1.5 km');
  assert.equal(geo.humanDistance(24000), '24 km');
});

test('bearing points the right way', () => {
  const north = geo.bearing({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  assert.ok(Math.abs(north) < 1 || Math.abs(north - 360) < 1);
  const east = geo.bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 });
  assert.ok(Math.abs(east - 90) < 1);
});

// ---------------------------------------------------------------- auth -----
test('password hash verifies and rejects', () => {
  const h = auth.hashPassword('correct horse battery');
  assert.ok(auth.verifyPassword('correct horse battery', h));
  assert.equal(auth.verifyPassword('wrong', h), false);
  assert.equal(auth.verifyPassword('correct horse battery', 'garbage'), false);
});

test('invite codes avoid ambiguous glyphs', () => {
  for (let i = 0; i < 50; i++) {
    const c = auth.inviteCode();
    assert.equal(c.length, 6);
    assert.ok(!/[01ILO]/.test(c), `ambiguous glyph in ` + c);
  }
});

// ---------------------------------------------------------------- rules ----
const t0 = 1_700_000_000_000;

test('first sample only announces sharing', () => {
  const evs = rules.deriveEvents(null, { lat: 1, lng: 1, ts: t0 });
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'hello');
});

test('charging transitions produce exactly one event each', () => {
  const prev = { lat: 31.23, lng: 121.47, charging: 0, battery: 40, ts: t0 };
  const next = { lat: 31.23, lng: 121.47, charging: 1, battery: 40, ts: t0 + 1000 };
  const evs = rules.deriveEvents(prev, next);
  const charging = evs.filter((e) => e.type === 'charging');
  assert.equal(charging.length, 1);
  assert.match(charging[0].text, /Started charging at 40%/);
});

test('battery only narrates on 5% steps downward', () => {
  const mk = (b) => rules.deriveEvents({ battery: b + 1, charging: 0, lat: 1, lng: 1, ts: t0 }, { battery: b, charging: 0, lat: 1, lng: 1, ts: t0 + 1 })
    .filter((e) => e.type === 'battery');
  assert.equal(mk(97).length, 0, 'within same step, silent');   // 98 -> 97
  assert.equal(mk(94).length, 1, 'crossing a step, narrates');  // 95 -> 94
});

test('low battery warns once', () => {
  const prev = { battery: 17, charging: 0, lat: 1, lng: 1, ts: t0 };
  const next = { battery: 14, charging: 0, lat: 1, lng: 1, ts: t0 + 1 };
  const evs = rules.deriveEvents(prev, next);
  assert.equal(evs.filter((e) => e.type === 'battery-low').length, 1);
  const again = rules.deriveEvents({ battery: 14, charging: 0, lat: 1, lng: 1, ts: t0 }, { battery: 12, charging: 0, lat: 1, lng: 1, ts: t0 + 2 });
  assert.equal(again.filter((e) => e.type === 'battery-low').length, 0, 'does not repeat below threshold');
});

test('network switch names the wifi', () => {
  const evs = rules.deriveEvents(
    { net_type: 'cellular', lat: 1, lng: 1, ts: t0 },
    { net_type: 'wifi', net_ssid: 'cafe-guest', lat: 1, lng: 1, ts: t0 + 1 },
  );
  const net = evs.find((e) => e.type === 'network');
  assert.match(net.text, /cafe-guest/);
});

test('movement distance bands map to walk / drive / travel', () => {
  const far = rules.deriveEvents({ lat: 31.23, lng: 121.47, ts: t0 }, { lat: 31.3, lng: 121.47, ts: t0 + 1 });
  assert.match(far.find((e) => e.type === 'move').text, /Moved [\d.]+ km/);

  const drive = rules.deriveEvents(
    { lat: 31.2304, lng: 121.4737, ts: t0 },
    { lat: 31.2334, lng: 121.4737, speed: 12, ts: t0 + 1 },
  );
  assert.match(drive.find((e) => e.type === 'move').text, /Driving at ~43 km\/h/);

  const walk = rules.deriveEvents(
    { lat: 31.2304, lng: 121.4737, ts: t0 },
    { lat: 31.2319, lng: 121.4737, speed: 1.2, ts: t0 + 1 },
  );
  assert.match(walk.find((e) => e.type === 'move').text, /Moving/);
});

test('arrival and departure fire against saved places', () => {  const places = [{ id: 1, label: 'Home', lat: 31.2304, lng: 121.4737, radius: 150 }];
  const outside = { lat: 31.2400, lng: 121.4737 };
  const inside = { lat: 31.2305, lng: 121.4738 };
  const arrive = rules.deriveEvents({ ...outside, ts: t0 }, { ...inside, ts: t0 + 1 }, { places });
  assert.equal(arrive.find((e) => e.type === 'arrive')?.payload.label, 'Home');
  const depart = rules.deriveEvents({ ...inside, ts: t0 }, { ...outside, ts: t0 + 1 }, { places });
  assert.equal(depart.find((e) => e.type === 'depart')?.payload.label, 'Home');
});

test('throttle collapses repeats inside the window', () => {
  const evs = [
    { type: 'battery', text: 'x', payload: { ts: t0 } },
    { type: 'battery', text: 'x', payload: { ts: t0 + 1000 } },
    { type: 'battery', text: 'x', payload: { ts: t0 + 120_000 } },
  ];
  assert.equal(rules.throttle(evs, 60_000).length, 2);
});

test('detectStops only returns stops past the minimum duration', () => {
  const points = [];
  for (let i = 0; i < 20; i++) points.push({ lat: 31.23, lng: 121.47, ts: t0 + i * 60_000 });      // 19 min stay
  for (let i = 0; i < 3; i++) points.push({ lat: 31.24, lng: 121.48, ts: t0 + (20 + i) * 60_000 }); // 2 min blip
  const stops = rules.detectStops(points, { minMinutes: 10 });
  assert.equal(stops.length, 1);
  assert.ok(stops[0].seconds >= 18 * 60);
});

// ------------------------------------------------- new narration rules ------
test('call start and end narrate with a duration', () => {
  const prev = { in_call: 0, lat: 1, lng: 1, ts: t0 };
  const ringing = { in_call: 1, call_started_at: t0, lat: 1, lng: 1, ts: t0 };
  const started = rules.deriveEvents(prev, ringing);
  assert.equal(started.find((e) => e.type === 'call')?.text, 'Started a call');

  const ended = rules.deriveEvents(
    { ...ringing },
    { in_call: 0, call_started_at: t0, lat: 1, lng: 1, ts: t0 + 153_000 },
  );
  const e = ended.find((x) => x.type === 'call-end');
  assert.equal(e.text, 'Ended a call, lasted 2m 33s');
  assert.equal(e.payload.seconds, 153);
});

test('durationShort formats seconds, minutes and hours', () => {
  assert.equal(rules.durationShort(45), '45s');
  assert.equal(rules.durationShort(153), '2m 33s');
  assert.equal(rules.durationShort(120), '2m');
  assert.equal(rules.durationShort(3720), '1h 2m');
});

test('walking while the app is open is called out separately', () => {
  const base = { lat: 1, lng: 1, ts: t0 };
  const walkingWithPhone = rules.deriveEvents(
    { ...base, activity: 'still', app_state: 'background' },
    { ...base, activity: 'walking', app_state: 'foreground', ts: t0 + 1 },
  );
  assert.ok(walkingWithPhone.some((e) => e.type === 'walk-phone'));

  const justWalking = rules.deriveEvents(
    { ...base, activity: 'still', app_state: 'background' },
    { ...base, activity: 'walking', app_state: 'background', ts: t0 + 1 },
  );
  assert.ok(justWalking.some((e) => e.type === 'activity' && e.text === 'Walking'));
  assert.ok(!justWalking.some((e) => e.type === 'walk-phone'));
});

test('sleep transitions narrate once each way', () => {
  const base = { lat: 1, lng: 1, ts: t0 };
  const asleep = rules.deriveEvents({ ...base, asleep: 0 }, { ...base, asleep: 1, ts: t0 + 1 });
  assert.ok(asleep.some((e) => e.type === 'asleep'));
  const awake = rules.deriveEvents({ ...base, asleep: 1 }, { ...base, asleep: 0, ts: t0 + 1 });
  assert.ok(awake.some((e) => e.type === 'awake'));
  const steady = rules.deriveEvents({ ...base, asleep: 1 }, { ...base, asleep: 1, ts: t0 + 1 });
  assert.ok(!steady.some((e) => e.type === 'asleep' || e.type === 'awake'));
});

test('call and sleep fields are absent from old samples without breaking', () => {
  const evs = rules.deriveEvents(
    { lat: 1, lng: 1, ts: t0 },
    { lat: 2, lng: 2, ts: t0 + 1 },
  );
  assert.ok(Array.isArray(evs));
  assert.ok(!evs.some((e) => e.type === 'call' || e.type === 'asleep'));
});

test('detectStops labels stops from a saved-place list', () => {  const points = [];
  for (let i = 0; i < 15; i++) points.push({ lat: 31.23, lng: 121.47, ts: t0 + i * 60_000 });
  const stops = rules.detectStops(points, { labels: [{ label: 'Office', lat: 31.23, lng: 121.47, radius: 200 }] });
  assert.equal(stops[0].label, 'Office');
});

// ---------------------------------------------------------------- store ----
test('store: pair, invite, consent and redaction', () => {
  const db = tmpDb();
  const store = createStore(db);
  const pass = auth.hashPassword('password123');
  const a = store.createUser({ id: 'u_a', email: 'a@x.io', display_name: 'A', pass_hash: pass });
  const b = store.createUser({ id: 'u_b', email: 'b@x.io', display_name: 'B', pass_hash: pass });
  assert.ok(store.userByEmail('A@X.IO'), 'email lookups are case-insensitive');

  const code = store.createInvite('i1', a.id, 'ABC234');
  const r = store.redeemInvite('abc234', b.id);
  assert.ok(r.pair, 'invite redeems case-insensitively');
  assert.equal(r.pair.a_user, a.id);

  const again = store.redeemInvite('ABC234', b.id);
  assert.equal(again.error, 'invalid_code', 'invite is single use');

  const pair = store.activePairFor(a.id);
  assert.equal(store.partnerOf(pair, a.id), b.id);

  store.saveLive(a.id, { lat: 1, lng: 2, battery: 55, net_type: 'wifi', net_ssid: 'x', screen_minutes: 90, unlocks: 4, ts: Date.now() });
  store.setConsent(a.id, { share_screen: 0, share_network: 0 });
  const red = store.redact(store.getLive(a.id), store.getConsent(a.id));
  assert.equal(red.screen_minutes, undefined);
  assert.equal(red.net_ssid, undefined);
  assert.equal(red.battery, 55);
  assert.equal(red.redacted.screen, true);
});

test('store: entitlement expiry drives isPro', () => {
  const db = tmpDb();
  const store = createStore(db);
  const pass = auth.hashPassword('password123');
  const a = store.createUser({ id: 'u_a', email: 'a@x.io', display_name: 'A', pass_hash: pass });
  const b = store.createUser({ id: 'u_b', email: 'b@x.io', display_name: 'B', pass_hash: pass });
  const pair = store.createPair(a.id, b.id);
  assert.equal(store.isPro(pair.id), true, 'trial is active');
  store.setPlan(pair.id, 'monthly', 30);
  assert.equal(store.entitlement(pair.id).plan, 'monthly');
  assert.equal(store.isPro(pair.id), true);
  store.setPlan(pair.id, 'none', 0);
  assert.equal(store.isPro(pair.id), false);
});

test('store: points and events are scoped per user', () => {
  const db = tmpDb();
  const store = createStore(db);
  const pass = auth.hashPassword('password123');
  const a = store.createUser({ id: 'u_a', email: 'a@x.io', display_name: 'A', pass_hash: pass });
  const b = store.createUser({ id: 'u_b', email: 'b@x.io', display_name: 'B', pass_hash: pass });
  store.addPoints(a.id, [{ lat: 1, lng: 1, ts: t0 }]);
  store.addPoints(b.id, [{ lat: 2, lng: 2, ts: t0 }]);
  store.addEvents(a.id, [{ type: 'note', text: 'a only', payload: { ts: t0 } }]);
  assert.equal(store.pointsBetween(a.id, t0 - 1, t0 + 1).length, 1);
  assert.equal(store.pointsBetween(b.id, t0 - 1, t0 + 1)[0].lat, 2);
  assert.equal(store.recentEvents(b.id).length, 0, 'other users events stay invisible');
});

test('store: an unpaired user has no partner and overview still works', () => {
  const db = tmpDb();
  const store = createStore(db);
  const pass = auth.hashPassword('password123');
  const a = store.createUser({ id: 'u_a', email: 'a@x.io', display_name: 'A', pass_hash: pass });

  // Regression: partnerOf() used to be a bare `null;` statement, so this threw
  // and /api/me returned 500 for every freshly registered account.
  assert.equal(store.partnerOf(null, a.id), null);
  assert.equal(store.activePairFor(a.id), null);

  const ov = store.overview(null, a.id);
  assert.equal(ov.partner, null);
  assert.equal(ov.pair, null);
  assert.equal(ov.apart, null);
  assert.equal(ov.me.email, 'a@x.io');
  assert.equal(ov.pro, false);
});

test('store: geofences belong to their owner', () => {  const db = tmpDb();
  const store = createStore(db);
  const pass = auth.hashPassword('password123');
  const a = store.createUser({ id: 'u_a', email: 'a@x.io', display_name: 'A', pass_hash: pass });
  const b = store.createUser({ id: 'u_b', email: 'b@x.io', display_name: 'B', pass_hash: pass });
  store.addGeofence({ id: 'g1', owner_id: a.id, watch_user: b.id, label: 'Home', lat: 1, lng: 1, radius: 100, notify_in: 1, notify_out: 1 });
  assert.equal(store.listGeofences(a.id).length, 1);
  assert.equal(store.listGeofences(b.id).length, 0);
  assert.equal(store.deleteGeofence(b.id, 'g1'), false, 'cannot delete another owners fence');
  assert.equal(store.deleteGeofence(a.id, 'g1'), true);
});
