# Native background location

The Android app in `android/` is what makes Pairly a presence app rather than a
web page that only reports while a tab is open. This file explains what it does,
why each piece exists, and what has and has not been verified on this machine.

## Why a foreground service

A location request attached to an `Activity` is cancelled the moment the user
backgrounds the app or the screen turns off. That is exactly when a couple app
needs fixes. Android 8+ additionally throttles background work unless it is
expressed as one of the sanctioned patterns.

`LocationService` therefore:

- calls `startForeground(..., FOREGROUND_SERVICE_TYPE_LOCATION)`, which is the
  only way to keep a location request alive with the screen off on Android 10+
- registers both `GPS_PROVIDER` and `NETWORK_PROVIDER` so indoor fixes keep
  coming when GPS drops out
- requests every 30 s / 15 m — a route-resolution compromise that does not drain
  the battery like a 1 s interval would
- holds a `PARTIAL_WAKE_LOCK` with a 10-minute expiry, so doze does not suspend
  the process mid-fix while still letting the OS idle between fixes

## The permission ladder

This is the part most location apps get wrong. `MainActivity.requestPermissionLadder()`
asks in dependency order and re-enters itself after each grant:

1. `ACCESS_FINE_LOCATION` — runtime dialog
2. `POST_NOTIFICATIONS` — Android 13+ needs this for the ongoing notification
3. `ACCESS_BACKGROUND_LOCATION` — on Android 11+ the system will not offer
   "Allow all the time" until foreground access already exists, so the intent
   goes through `requestPermissions` and the user is told which option to pick
4. battery optimisation exemption — OEM builds (Xiaomi, Huawei, Samsung) kill
   foreground services aggressively; this is not optional in practice

## Offline-first upload

`UploadQueue` is the piece that makes the server's view converge on the phone's
history even across airplane mode:

- every accepted point is appended to `points.ndjson` in `getFilesDir()` the
  instant it arrives, so a process death or reboot loses nothing
- a background loop drains the spool in batches of 100, gzipping anything over
  512 bytes (these rows compress about 6×)
- **only the lines the server acknowledged (`2xx`) are removed**; a `401` clears
  the session but keeps the spool, so nothing is silently discarded
- the spool is capped at 5000 points so a long offline stint cannot fill the disk

## Sampling decisions (`Sampler.java`)

| Rule | Threshold | Why |
|---|---|---|
| reject noise | accuracy > 200 m | a 500 m fix would draw the marker in the wrong neighbourhood |
| reject teleport | implied speed > 90 m/s | GPS↔network handoffs produce jumps; keep the newer fix but do not count the gap as travel |
| coalesce stationary | within 25 m | a parked phone would otherwise post ~120 identical points an hour |
| heartbeat | 5 min | while stationary, one point still proves the phone is alive |

`Sampler` has **no `android.*` imports** on purpose: it compiles and runs on a
plain JVM, which is how it is tested here (see below).

## Verification status — read this before believing the app works

**Built and verified on this machine**

```
assembleDebug                      BUILD SUCCESSFUL -> app-debug.apk (1.4 MB)
aapt2 dump badging                 declares ACCESS_BACKGROUND_LOCATION,
                                   FOREGROUND_SERVICE_LOCATION, RECEIVE_BOOT_COMPLETED
SamplerTest (plain JVM)            18/18  sampling rules
spool-test.mjs (live server)       13/13  offline drain, batch ack, auth-failure safety
```

**Not verified: on-device behaviour.** This host has no hypervisor driver
installed, and the emulator refuses both hardware and software CPU emulation:

```
ERROR | Android Emulator hypervisor driver is not installed on this machine
ERROR | Software CPU emulation (-accel off) is not supported.
```

So the following are **designed and compiled but not observed running**:
the foreground notification appearing, the Doze behaviour over an hour,
the boot receiver firing after a real reboot, and OEM battery killers.
Certifying those needs either a physical phone (`adb install`) or a machine
with VT-x exposed to the emulator.

## Trying it on a real phone

```bash
# 1. run the API on the host, reachable from the phone
PAIRLY_HOST=0.0.0.0 node server/index.js

# 2. build and install
cd android
JAVA_HOME=<jdk17> ANDROID_HOME=<sdk> ./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk

# 3. point the app at the host and sign in
#    (debug builds default to http://10.0.2.2:8787, which only works in an
#     emulator — on a phone, set the LAN IP in the app's prefs or rebuild with
#     -PapiBase=http://192.168.1.x:8787)
```

Then: grant the permission ladder in order, start sharing, and confirm from the
other account that the map follows the phone with the app closed.
