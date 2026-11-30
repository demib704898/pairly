# Pairly for iPhone

Native background location on iOS, wrapped in a Capacitor shell so the UI stays
web-tech while the tracking is real CoreLocation.

## The hard constraint, stated first

**iOS cannot be built, signed, or installed from Windows.** Xcode and Apple's
codesign toolchain are macOS-only. What this directory gives you is a project
that produces an installable app **the moment it touches a Mac** — either yours
or a GitHub Actions `macos-14` runner, which the included workflow sets up.

## Why the tracker is native, not JavaScript

iOS only keeps delivering location updates to a suspended app if all of these
hold:

1. the app declares `UIBackgroundModes: location` in Info.plist
2. the user granted `authorizedAlways`
3. the updates are requested by a `CLLocationManager` the system can wake the
   process for

WebKit exposes none of that. A pure-web app stops the instant the screen locks,
which is exactly when a presence app matters. So `PairlyTrackerPlugin.swift`
owns the location engine and the web layer only renders state.

## Files

| Path | Role |
|---|---|
| `ios-plugin/ios/PairlyTrackerPlugin.swift` | `CLLocationManager` owner, permission handling, power-mode switching |
| `ios-plugin/ios/SamplingPolicy.swift` | sampling rules; no `CoreLocation` dependency, so it is testable in isolation |
| `ios-plugin/ios/PointSpool.swift` | append-only NDJSON spool on disk |
| `ios-plugin/ios/UploadQueue.swift` | batched, acknowledged upload with backoff |
| `www/` | the UI that ships inside the app |
| `scripts/add-ios-sources.mjs` | registers the Swift files in `project.pbxproj` |
| `scripts/configure-ios.mjs` | applies the Info.plist keys |
| `scripts/verify-pbxproj.mjs` | structural check of the generated Xcode project |
| `build.sh` | one-command build on macOS |
| `../.github/workflows/ios.yml` | builds an `.ipa` on a macOS runner |

## Battery strategy

Naive `startUpdatingLocation` flattens a phone in a few hours. The plugin
switches modes instead:

- **moving** — full updates, `kCLLocationAccuracyBest`, 15 m distance filter
- **stopped > 10 min** — drop to `startMonitoringSignificantLocationChanges`
  and let the OS idle the process
- **movement resumes** — re-arm full updates

A parked phone therefore costs almost nothing, and a walking one keeps a
route-accurate trail. `SamplingPolicy` additionally coalesces a stationary phone
to one heartbeat point every 5 minutes and rejects fixes worse than 200 m.

## Permission ladder

iOS will not offer "Always" until "When In Use" exists, and the second prompt
sometimes only appears on a later call, so `ensureAlways()` retries up to five
times and reports what the system actually said. The UI shows the live
authorization state instead of pretending the request succeeded.

## Build it

### On a Mac

```bash
cd mobile
npm install
./build.sh --device --team ABCDE12345      # build for a phone
./build.sh --device --install              # build + install + launch
./build.sh                                 # simulator build, no signing
```

`--team` is your Apple Developer team id (Xcode → Settings → Accounts).

### Without a Mac (GitHub Actions)

Push to a repo and run the **iOS** workflow. It uses `macos-14`, runs the same
scripts, and uploads `Pairly.ipa` as an artifact. Add these repository secrets
to get a signed build instead of an unsigned one:

| Secret | Where it comes from |
|---|---|
| `APPLE_TEAM_ID` | Apple Developer portal |
| `APPLE_P12_BASE64` | `base64 -i cert.p12` |
| `APPLE_P12_PASSWORD` | the password you chose exporting the .p12 |
| `APPLE_PROFILE_BASE64` | `base64 -i profile.mobileprovision` |

An unsigned `.ipa` can still be sideloaded with AltStore or Sideloadly using a
free Apple ID (7-day expiry), which is enough to test background tracking.

## Point it at your server

The app's sign-in screen takes the server URL. From a phone that must be your
computer's LAN address, **not** `127.0.0.1`:

```bash
# on the computer
PAIRLY_HOST=0.0.0.0 node server/index.js
# then in the app: http://192.168.1.20:8787
```

`NSAllowsLocalNetworking` is set so plain-http LAN traffic is permitted.

## What is verified, and what is not

**Verified on this Windows machine**

```
npx cap add ios                  generated ios/App
node scripts/add-ios-sources.mjs 4 files registered, ids unique
node scripts/verify-pbxproj.mjs  38/38 structural checks
node scripts/configure-ios.mjs   Info.plist keys applied (idempotent)
node ios-plugin/test/run-cases.mjs  20/20 sampling-policy checks
```

The policy fixture is shared between the Swift and JavaScript implementations,
which caught a real bug: a dropped stationary fix was resetting the heartbeat
timestamp, so a parked phone would have gone silent instead of sending a
keep-alive point every five minutes. Both sides are fixed and covered.

**Not verified: anything that requires Swift to compile or a device to run.**

The Swift toolchain for Windows installs but cannot typecheck here (the runtime
loader fails with `0xC0000135` because the MSVC toolset is absent), so:

- the four Swift files are **not** compiler-verified
- the permission ladder, the foreground behaviour, the power-mode switching,
  and the boot-restore path are **designed and reviewed, not observed**
- no `.ipa` has been produced from this machine

The GitHub Actions workflow exists precisely to close that gap in one click. Once
it runs, the first job output to read is the `xcodebuild` step — that is where any
Swift error will surface.
