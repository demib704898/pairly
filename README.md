# Pairly

A couple-presence app: live location, automatic arrival/departure narration, a
device daily report, and one-tap SOS — built from scratch as an original
reimplementation of the *category* represented by Lookus
(`com.masseffect.near`), not a copy of its assets or protocol.

- **Zero npm dependencies.** Node 22 built-ins only: `http` + `node:sqlite`.
- **No build step for the web client.** Plain ES modules; `node server/index.js` serves it.
- **Native Android client** in [`android/`](android/README.md) with a real
  foreground location service, so tracking continues with the screen off.
- **Every signal is opt-in per user.** Location, battery, network, screen time and
  sleep hint each have their own switch, enforced server-side on read *and* write.

See [`docs/ANALYSIS.md`](docs/ANALYSIS.md) for the reverse-engineering notes that
drove the feature set and data model.

---

## Run it

```bash
node server/index.js          # http://127.0.0.1:8787
npm run demo                  # same, but seeds demo-a / demo-b first
```

Demo credentials after `npm run demo`:

| Account | Email | Password |
|---|---|---|
| Avery | `demo-a@pairly.local` | `pairly-demo` |
| Blair | `demo-b@pairly.local` | `pairly-demo` |

Environment:

| Variable | Default | Meaning |
|---|---|---|
| `PAIRLY_PORT` | `8787` | listen port |
| `PAIRLY_HOST` | `127.0.0.1` | bind address (`0.0.0.0` to expose on a LAN / to a phone) |
| `PAIRLY_DB` | `server/data/pairly.db` | SQLite file |
| `PAIRLY_SEED` | unset | `1` seeds the demo pair on boot |
| `PAIRLY_SECURE_COOKIE` | unset | `1` adds `Secure` to the session cookie |

## Android client

```bash
android\build.bat          # -> android\app\build\outputs\apk\debug\app-debug.apk
android\test-all.bat       # 18 sampler checks + 13 upload-contract checks
```

A foreground service keeps GPS fixes flowing while the app is closed; points
spool to disk and drain in acknowledged batches, so a dead zone costs nothing.
Permission ladder, sampling rules and verification status are in
[`android/README.md`](android/README.md).

## Verify it

```bash
npm test              # 24 unit tests: narration rules, geo math, store invariants
npm run smoke         # 22 end-to-end API checks against a running server
npm run ui            # 18 browser checks in headless Chrome, screenshots in shots/
android\test-all.bat  # 18 native sampler + 13 native upload-contract checks
```

The web suites pass on a clean checkout. `npm run ui` needs Chrome at
`C:\Program Files\Google\Chrome\Application\chrome.exe` (override with
`PAIRLY_CHROME`).

---

## What the app does

| Surface | Route | Behaviour |
|---|---|---|
| **Now** | `#/home` | Canvas map, both markers with battery/app-state, live distance, partner tiles, drop-a-place alert, pause, SOS |
| **Activity** | `#/timeline` | The narration feed - "Arrived at Riverside Park", "Battery dropped to 65%", "Driving at ~38 km/h" - grouped by day, filterable by type, plus manual notes |
| **Day** | `#/day` | Screen-time ring, unlock count, stops with durations, per-app bars, network log |
| **History** | `#/history` | Route replay for any of the last 7 days, drawn on the map with a stop-by-stop list |
| **You** | `#/settings` | Five consent switches, the mirror of what the partner shares, plan, live device simulator |

### The narration engine

`server/lib/rules.js` is a set of pure functions. It takes the previous and the
incoming state sample and returns sentences:

```
charging / unplugged   鈫?charging flag flips
battery (5% steps)     鈫?floor(battery/5) changes
battery-low            鈫?crosses 15% downward, once
network                鈫?net_type or SSID changes
app                    鈫?foreground/background flips
call / call-end        鈫?in_call flips; the end event carries the duration
walk-phone             鈫?activity=walking while the app is in the foreground
activity               鈫?still/walking/running/cycling/driving transitions
asleep / awake         鈫?sleep flag flips
screen / unlock        鈫?hourly screen-time and 3+ unlock deltas
move (walk/drive/trip) <- <800 m, 800 m-infinity, or speed-based
arrive / depart        鈫?geofence or saved-place entry/exit
```

Each of these mirrors a line visible in the reference app's screenshots:
"Started charging at 2%", "Connected to Wi-Fi pancake999", "Walking while using
the phone", "Ended a call, lasted 2m 33s", "Fell asleep".

Pure functions mean every rule is unit-tested without a database or clock, and
the same code runs both live (on ingest) and in replay (on stored points).

Two guards keep it from becoming noise: battery only narrates on 5% steps, and
`throttle()` collapses identical sentences inside a 30 s window.

### Privacy model

1. `consents` holds one row per user with five independent flags.
2. `store.redact()` strips disallowed fields before anything leaves the server - the partner's browser never receives the raw row.
3. `GET /api/me` also returns the *partner's* consent so the UI can say "not
   shared with you" instead of silently showing dashes.
4. Turning a signal off does not back-fill when turned back on.
5. No location points are even stored while `share_location` is off.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/auth/register` 路 `login` 路 `logout` | scrypt + opaque session token in an HttpOnly cookie |
| `GET` | `/api/me` | overview: partner, states, distance, consent, gates, alerts |
| `POST` | `/api/pair/invite` 路 `join` 路 `pause` 路 `unpair` | pairing lifecycle (6-char single-use codes) |
| `PUT` | `/api/consent` | flip one or more sharing signals |
| `POST` | `/api/locations` | batch breadcrumbs + latest state; returns the events it generated |
| `POST` | `/api/notes` | manual timeline entry |
| `GET` | `/api/events` 路 `/api/partner/events` | own / partner narration feed |
| `GET` | `/api/partner/route?from&to` | points, detected stops, total distance |
| `GET` | `/api/partner/report?day` | daily device report + stops |
| `POST` | `/api/report` | caller uploads their own daily aggregate |
| `GET/POST/DELETE` | `/api/geofences` | place alerts |
| `POST` | `/api/sos` 路 `/api/sos/:id/ack` | emergency alert with location |
| `GET` | `/api/stream` | SSE: `partner-state`, `timeline`, `pair`, `consent`, `sos` |
| `GET` | `/healthz` | counts and uptime |

## Layout

```
server/index.js        routes, SSE hub, ingest pipeline
server/lib/db.js       schema (users, pairs, consents, live_state, points, places,
                       events, geofences, alerts, entitlements, device_reports)
server/lib/store.js    SQL access layer + redaction + overview
server/lib/rules.js    narration rules, throttle, stop detection
server/lib/geo.js      haversine, bearing, cell keys
server/lib/http.js     router, JSON helpers, static files, SSE hub
web/js/app.js          shell, hash router, SSE wiring
web/js/map.js          canvas map: Mercator projection, procedural streets, trails
web/js/views/*.js      auth, home, timeline, report, history, settings
scripts/seed.js        demo pair with a day of telemetry
scripts/smoke.mjs      end-to-end API checks
scripts/ui-check.mjs   headless-Chrome checks + screenshots
test/core.test.js      unit tests
```

## Deliberate differences from the reference app

- **Consent-first, not consent-by-policy.** The reference app ships the same
  battery/network/screen telemetry, but this build makes each one a live switch
  that also governs storage - and shows the user the mirror view of what their
  partner shares.
- **Symmetric by construction.** Both parties see the same surfaces; there is no
  one-way mode to build.
- **No third-party telemetry, no marketing analytics.** The server has no
  outbound calls at all.
- **Original protocol and UI.** Nothing is decompiled or reused; the only shared
  thing with the reference is the problem being solved.
