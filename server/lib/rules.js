// The narration engine: turns raw telemetry deltas into human sentences.
// Pure functions only - no db, no clock - so every rule is unit-testable.
'use strict';

const { distance } = require('./geo');

const BATTERY_STEP = 5;         // announce battery only on 5% steps
const STILL_RADIUS_M = 120;     // inside this radius we consider the phone "at" a place
const STILL_MIN_MINUTES = 10;   // a stop has to last this long to become a place

/**
 * Decide which narration events a new state sample implies.
 * @param {object|null} prev previous live_state row
 * @param {object} next incoming state sample
 * @param {object} ctx  { places:{label,lat,lng}[], nowHint }
 * @returns {Array<{type,text,icon,payload}>}
 */
function deriveEvents(prev, next, ctx = {}) {
  const out = [];
  const t = next.ts ?? Date.now();
  const coords = (s) => s && s.lat != null && s.lng != null;

  if (!prev) {
    out.push(ev('hello', 'Started sharing location', '📍', { ts: t }));
    return out;
  }

  // --- connectivity-ish narration -------------------------------------------
  if (next.charging != null && prev.charging != null) {
    if (!prev.charging && next.charging) {
      out.push(ev('charging', `Started charging at ${pct(next.battery)}`, '🔌', { battery: next.battery }));
    } else if (prev.charging && !next.charging) {
      out.push(ev('unplugged', `Unplugged at ${pct(next.battery)}`, '🔋', { battery: next.battery }));
    }
  }
  if (next.battery != null && prev.battery != null) {
    const p = Math.floor(prev.battery / BATTERY_STEP);
    const n = Math.floor(next.battery / BATTERY_STEP);
    if (n < p) out.push(ev('battery', `Battery dropped to ${pct(next.battery)}`, '🪫', { battery: next.battery }));
    else if (n > p && !next.charging) out.push(ev('battery', `Battery up to ${pct(next.battery)}`, '🔋', { battery: next.battery }));
    if (next.battery <= 15 && !(prev.battery <= 15)) {
      out.push(ev('battery-low', `Battery is low (${pct(next.battery)})`, '⚠️', { battery: next.battery }));
    }
  }

  if (next.net_type && prev.net_type !== next.net_type) {
    const label = describeNet(next);
    out.push(ev('network', label, next.net_type === 'wifi' ? '📶' : '📡', {
      net_type: next.net_type, ssid: next.net_ssid || null,
    }));
  } else if (next.net_type === 'wifi' && prev.net_ssid !== next.net_ssid && next.net_ssid) {
    out.push(ev('network', `Joined Wi-Fi ${next.net_ssid}`, '📶', { ssid: next.net_ssid }));
  }

  if (next.app_state && prev.app_state !== next.app_state) {
    if (next.app_state === 'foreground') out.push(ev('app', 'Opened Pairly', '📱', {}));
    if (next.app_state === 'background') out.push(ev('app', 'Moved Pairly to background', '📴', {}));
  }

  // --- calls ---------------------------------------------------------------
  if (next.in_call != null && prev.in_call != null && !!next.in_call !== !!prev.in_call) {
    if (next.in_call) {
      out.push(ev('call', 'Started a call', '📞', { started_at: next.call_started_at ?? t }));
    } else {
      const began = prev.call_started_at ?? next.call_started_at ?? null;
      const secs = began ? Math.max(1, Math.round((t - began) / 1000)) : null;
      out.push(ev('call-end', secs ? `Ended a call, lasted ${durationShort(secs)}` : 'Ended a call', '📞', { seconds: secs }));
    }
  }

  // --- activity (walking while on the phone, exercise, driving) -------------
  if (next.activity && prev.activity !== next.activity) {
    if (next.activity === 'walking' && next.app_state === 'foreground') {
      out.push(ev('walk-phone', 'Walking while using the phone', '🚶', {}));
    } else if (next.activity === 'walking') {
      out.push(ev('activity', 'Walking', '🚶', {}));
    } else if (next.activity === 'running' || next.activity === 'cycling') {
      out.push(ev('activity', next.activity === 'running' ? 'Running' : 'Cycling', next.activity === 'running' ? '🏃' : '🚴', { activity: next.activity }));
    } else if (next.activity === 'driving') {
      out.push(ev('activity', 'Driving', '🚗', {}));
    }
  }

  // --- sleep ---------------------------------------------------------------
  if (next.asleep != null && prev.asleep != null && !!next.asleep !== !!prev.asleep) {
    out.push(next.asleep
      ? ev('asleep', 'Fell asleep', '😴', {})
      : ev('awake', 'Woke up', '☀️', {}));
  }

  // --- screen / sleep -------------------------------------------------------
  if (next.screen_minutes != null && prev.screen_minutes != null) {
    const delta = next.screen_minutes - prev.screen_minutes;
    if (delta >= 60 && Math.floor(next.screen_minutes / 60) > Math.floor(prev.screen_minutes / 60)) {
      out.push(ev('screen', `Screen time passed ${Math.floor(next.screen_minutes / 60)} h today`, '🕒', {
        screen_minutes: next.screen_minutes,
      }));
    }
  }
  if (next.unlocks != null && prev.unlocks != null && next.unlocks > prev.unlocks) {
    const d = next.unlocks - prev.unlocks;
    if (d >= 3) out.push(ev('unlock', `Unlocked the phone ${d} times`, '🔓', { unlocks: next.unlocks }));
  }

  // --- movement / places ----------------------------------------------------
  if (coords(prev) && coords(next)) {
    const d = distance(prev, next);
    if (d > 800) {
      out.push(ev('move', `Moved ${(d / 1000).toFixed(1)} km`, '🚗', { meters: Math.round(d) }));
    } else if (d > STILL_RADIUS_M) {
      const kmh = next.speed != null ? next.speed * 3.6 : null;
      out.push(ev('move', kmh && kmh > 8 ? `Driving at ~${Math.round(kmh)} km/h` : `Moving (${Math.round(d)} m)`, kmh && kmh > 8 ? '🚗' : '🚶', {
        meters: Math.round(d), kmh: kmh && Math.round(kmh),
      }));
    }
  }

  const place = nearestPlace(next, ctx.places);
  const prevPlace = nearestPlace(prev, ctx.places);
  if (place && (!prevPlace || prevPlace.id !== place.id)) {
    out.push(ev('arrive', `Arrived at ${place.label || 'a saved place'}`, '🎯', {
      place_id: place.id, label: place.label, lat: next.lat, lng: next.lng,
    }));
  } else if (!place && prevPlace && coords(next)) {
    out.push(ev('depart', `Left ${prevPlace.label || 'a saved place'}`, '👋', {
      place_id: prevPlace.id, label: prevPlace.label,
    }));
  }

  return out;
}

function nearestPlace(state, places) {
  if (!Array.isArray(places) || !places.length) return null;
  if (!state || state.lat == null) return null;
  let best = null, bestD = Infinity;
  for (const p of places) {
    const d = distance(state, p);
    if (d <= (p.radius ?? STILL_RADIUS_M) && d < bestD) { best = p; bestD = d; }
  }
  return best;
}

function describeNet(s) {
  if (s.net_type === 'wifi') return s.net_ssid ? `Connected to Wi-Fi ${s.net_ssid}` : 'Connected to Wi-Fi';
  if (s.net_type === 'cellular') return 'Switched to mobile data';
  if (s.net_type === 'offline') return 'Went offline';
  return `Network: ${s.net_type}`;
}

function pct(v) {
  return v == null ? '?' : `${Math.round(v)}%`;
}

/** 2m 33s / 45s style, matching how call lengths read in the app. */
function durationShort(seconds) {
  if (seconds == null) return '?';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
  const hh = Math.floor(m / 60);
  return `${hh}h ${m % 60}m`;
}

function ev(type, text, icon, payload) {
  return { type, text, icon, payload: payload || {} };
}

/**
 * Collapse consecutive identical event types within `windowMs` so a chatty
 * phone cannot spam the partner's timeline.
 */
function throttle(events, windowMs = 60_000) {
  const seen = new Map();
  const out = [];
  for (const e of events) {
    const k = `${e.type}:${e.text}`;
    const last = seen.get(k);
    if (last != null && e.payload.ts - last < windowMs) continue;
    seen.set(k, e.payload.ts);
    out.push(e);
  }
  return out;
}

/** Roll a day of points into stops (>STILL_MIN_MINUTES within STILL_RADIUS_M). */
function detectStops(points, opts = {}) {
  const radius = opts.radius ?? STILL_RADIUS_M;
  const minMs = (opts.minMinutes ?? STILL_MIN_MINUTES) * 60_000;
  const stops = [];
  let cluster = null;
  for (const p of points) {
    if (p.lat == null || p.lng == null) continue;
    if (!cluster) {
      cluster = { lat: p.lat, lng: p.lng, enter_at: p.ts, exit_at: p.ts, n: 1 };
      continue;
    }
    if (distance(cluster, p) <= radius) {
      cluster.exit_at = p.ts;
      cluster.n++;
      cluster.lat = (cluster.lat * cluster.n + p.lat) / (cluster.n + 1);
      cluster.lng = (cluster.lng * cluster.n + p.lng) / (cluster.n + 1);
    } else {
      if (cluster.exit_at - cluster.enter_at >= minMs) stops.push(finish(cluster, opts.labels));
      cluster = { lat: p.lat, lng: p.lng, enter_at: p.ts, exit_at: p.ts, n: 1 };
    }
  }
  if (cluster && cluster.exit_at - cluster.enter_at >= minMs) stops.push(finish(cluster, opts.labels));
  return stops;
}

function finish(c, labels) {
  const seconds = Math.round((c.exit_at - c.enter_at) / 1000);
  return {
    lat: +c.lat.toFixed(6),
    lng: +c.lng.toFixed(6),
    enter_at: c.enter_at,
    exit_at: c.exit_at,
    seconds,
    label: labelFor(c, labels),
  };
}

function labelFor(c, labels) {
  if (!Array.isArray(labels)) return null;
  let best = null, bestD = Infinity;
  for (const l of labels) {
    const d = distance(c, l);
    if (d < (l.radius ?? 200) && d < bestD) { best = l; bestD = d; }
  }
  return best ? best.label : null;
}

module.exports = {
  deriveEvents, throttle, detectStops, nearestPlace, describeNet, labelFor, durationShort,
  BATTERY_STEP, STILL_RADIUS_M, STILL_MIN_MINUTES,
};
