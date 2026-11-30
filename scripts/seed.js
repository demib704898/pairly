// seed.js - demo data so the UI has something to show on first run.
'use strict';

function seed(store, db, auth) {
  const A = 'demo-a@pairly.local';
  const B = 'demo-b@pairly.local';
  if (store.userByEmail(A)) return;

  const pass = auth.hashPassword('pairly-demo');
  const a = store.createUser({ id: auth.id('usr_'), email: A, display_name: 'Avery', pass_hash: pass });
  const b = store.createUser({ id: auth.id('usr_'), email: B, display_name: 'Blair', pass_hash: pass });
  const pair = store.createPair(a.id, b.id);
  // demo consent: everything on except sleep inference, so screens show real data
  store.setConsent(a.id, { share_location: 1, share_battery: 1, share_network: 1, share_screen: 1, share_sleep: 0 });
  store.setConsent(b.id, { share_location: 1, share_battery: 1, share_network: 1, share_screen: 1, share_sleep: 0 });

  const baseLat = 31.2304, baseLng = 121.4737;
  const t0 = Date.now() - 6 * 3600_000;

  // a day of breadcrumbs for both users: a morning at the saved place, then a
  // short trip, so the stop list and the route both have something to show.
  const trail = (seedLat, seedLng, n, phase, spread = 1) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = t0 + i * 4 * 60_000;
      const leg = i < n * 0.35 ? 0.0002 : 0.0034; // stay near home, then leave
      out.push({
        lat: seedLat + Math.sin((i + phase) / 9) * 0.0016 * spread + leg * Math.sin(phase + 1),
        lng: seedLng + Math.cos((i + phase) / 11) * 0.0021 * spread + leg * Math.cos(phase + 1),
        accuracy: 8 + (i % 5),
        speed: i < n * 0.35 ? 0 : 1.2,
        battery: 90 - Math.floor(i / 12),
        charging: i > n - 4 ? 1 : 0,
        net_type: i % 17 === 0 ? 'cellular' : 'wifi',
        app_state: 'background',
        ts: t,
      });
    }
    return out;
  };

  const ptsA = trail(baseLat, baseLng, 40, 0);
  const ptsB = trail(baseLat + 0.0032, baseLng + 0.0041, 40, 5);
  store.addPoints(a.id, ptsA);
  store.addPoints(b.id, ptsB);

  const lastA = ptsA[ptsA.length - 1];
  const lastB = ptsB[ptsB.length - 1];
  store.saveLive(a.id, {
    ...lastA, screen_minutes: 412, unlocks: 63, last_unlock_at: Date.now() - 240_000,
    device_model: 'iPhone 14', device_os: 'iOS 17.4',
    in_call: 0, activity: 'still', asleep: 0,
  });
  store.saveLive(b.id, {
    ...lastB, screen_minutes: 268, unlocks: 41, last_unlock_at: Date.now() - 900_000,
    device_model: 'iPhone 13 mini', device_os: 'iOS 17.3',
    in_call: 0, activity: 'walking', asleep: 0,
  });

  store.upsertReport(a.id, dayStr(), {    screen_minutes: 412, unlocks: 63,
    top_apps: [{ name: 'Messages', minutes: 96 }, { name: 'Maps', minutes: 74 }, { name: 'Reader', minutes: 51 }],
    net_log: [{ net: 'wifi', ssid: 'pancake999', from: '00:00', to: '10:07' }, { net: 'cellular', from: '10:07', to: '14:30' }],
  });
  store.upsertReport(b.id, dayStr(), {
    screen_minutes: 268, unlocks: 41,
    top_apps: [{ name: 'Photos', minutes: 61 }, { name: 'Music', minutes: 44 }],
    net_log: [{ net: 'wifi', ssid: 'loft-2g', from: '07:10', to: '18:40' }],
  });

  store.addEvents(a.id, [
    { type: 'arrive', text: 'Arrived at Riverside Park', icon: '🎯', payload: { ts: Date.now() - 5400_000, label: 'Riverside Park' } },
    { type: 'charging', text: 'Started charging at 22%', icon: '🔌', payload: { ts: Date.now() - 4200_000 } },
    { type: 'walk-phone', text: 'Walking while using the phone', icon: '🚶', payload: { ts: Date.now() - 3600_000 } },
    { type: 'network', text: 'Connected to Wi-Fi pancake999', icon: '📶', payload: { ts: Date.now() - 3000_000 } },
    { type: 'call-end', text: 'Ended a call, lasted 2m 33s', icon: '📞', payload: { ts: Date.now() - 2400_000, seconds: 153 } },
    { type: 'unlock', text: 'Unlocked the phone 4 times', icon: '🔓', payload: { ts: Date.now() - 1800_000 } },
    { type: 'activity', text: 'Driving', icon: '🚗', payload: { ts: Date.now() - 1200_000 } },
    { type: 'move', text: 'Driving at ~38 km/h', icon: '🚗', payload: { ts: Date.now() - 900_000 } },
    { type: 'asleep', text: 'Fell asleep', icon: '😴', payload: { ts: Date.now() - 45 * 60_000 } },
  ]);
  store.addEvents(b.id, [
    { type: 'depart', text: 'Left Studio Loft', icon: '👋', payload: { ts: Date.now() - 5000_000 } },
    { type: 'battery', text: 'Battery dropped to 65%', icon: '🪫', payload: { ts: Date.now() - 2600_000 } },
    { type: 'call-end', text: 'Ended a call, lasted 2m 33s', icon: '📞', payload: { ts: Date.now() - 2100_000, seconds: 153 } },
    { type: 'call-end', text: 'Ended a call, lasted 8m 04s', icon: '📞', payload: { ts: Date.now() - 3000_000, seconds: 484 } },
    { type: 'walk-phone', text: 'Walking while using the phone', icon: '🚶', payload: { ts: Date.now() - 1500_000 } },
    { type: 'arrive', text: 'Arrived at Riverside Park', icon: '🎯', payload: { ts: Date.now() - 700_000 } },
  ]);

  const rules = require('../server/lib/rules');

  // label the two legs of Blair's day so the stop list reads like a real report
  const stopsB = rules.detectStops(ptsB, { minMinutes: 8 });
  const fenceLabels = ['Home', 'Riverside Park', 'Studio Loft', 'Market'];
  stopsB.slice(0, 2).forEach((s, i) => {
    store.addGeofence({
      id: auth.id('geo_'), owner_id: a.id, watch_user: b.id, label: fenceLabels[i],
      lat: s.lat, lng: s.lng, radius: 220, notify_in: true, notify_out: true,
    });
  });
  if (stopsB.length) store.setGeofenceInside(store.listGeofences(a.id)[0]?.id, true);

  return { a, b, pair };
}

function dayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

module.exports = { seed };
