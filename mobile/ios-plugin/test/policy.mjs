// policy.mjs - JavaScript twin of ios-plugin/ios/SamplingPolicy.swift.
//
// This file exists for one reason: the Swift original cannot be compiled on a
// Windows host, so its decision table is validated here against the same
// `policy-cases.json` that the Swift test consumes. If the two ever drift, the
// shared narration on the server would treat iOS and Android phones
// differently, so the constants are duplicated on purpose and checked against
// a fixture rather than hidden behind an abstraction.

export const LIMITS = {
  maxAccuracyMeters: 200,
  maxPlausibleSpeed: 90,        // m/s
  stationaryRadiusMeters: 25,
  stationaryHeartbeat: 5 * 60,  // seconds
};

const DROP = { accept: false, stationary: false };
const MOVING = { accept: true, stationary: false };
const STILL = { accept: true, stationary: true };

export class SamplingPolicy {
  constructor() {
    this.reset();
  }

  reset() {
    this.hasLast = false;
    this.last = null;
    this.lastT = null;
    this.lastStationaryT = null;
  }

  /** @param {{lat:number,lng:number,accuracy:number,t:number}} s seconds since start */
  decide(s) {
    // 1. Reject nonsense before it can poison the reference point.
    if (!(s.accuracy >= 0) || s.accuracy > LIMITS.maxAccuracyMeters) return DROP;
    if (s.lat < -90 || s.lat > 90 || s.lng < -180 || s.lng > 180) return DROP;

    if (!this.hasLast) {
      this.adopt(s);
      return MOVING;
    }

    const distance = distanceMeters(this.last, s);
    const elapsed = Math.max(1, s.t - this.lastT);
    const impliedSpeed = distance / elapsed;

    // 2. Handoff jump: keep the newer fix, do not count the gap as travel.
    if (impliedSpeed > LIMITS.maxPlausibleSpeed) {
      this.adopt(s);
      return MOVING;
    }

    // 3. Parked: coalesce to a heartbeat.
    if (distance < LIMITS.stationaryRadiusMeters) {
      this.last = { lat: s.lat, lng: s.lng };
      this.lastT = s.t;
      // Do NOT touch lastStationaryT on a dropped fix: it records when a
      // heartbeat was actually emitted, not when the phone last moved.
      if (this.lastStationaryT != null && s.t - this.lastStationaryT < LIMITS.stationaryHeartbeat) {
        return DROP;
      }
      this.lastStationaryT = s.t;
      return STILL;
    }

    this.adopt(s);
    return MOVING;
  }

  adopt(s) {
    this.hasLast = true;
    this.last = { lat: s.lat, lng: s.lng };
    this.lastT = s.t;
    this.lastStationaryT = s.t;
  }
}

export function distanceMeters(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
