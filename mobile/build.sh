#!/usr/bin/env bash
# build.sh - build and (optionally) install Pairly on an iPhone.
#
# Must run on macOS: iOS builds need Xcode and Apple's signing tools, neither of
# which exists on Windows or Linux.
#
#   ./build.sh                          # build for simulator
#   ./build.sh --device                 # build for a connected iPhone
#   ./build.sh --device --install       # build + install + launch via adb-equivalent
#
# Requirements:
#   - Xcode 15+ with the iOS platform installed
#   - CocoaPods (`brew install cocoapods`) for Capacitor's native deps
#   - an Apple developer team id in DEVELOPMENT_TEAM (see below)
set -euo pipefail

cd "$(dirname "$0")"

TEAM="${DEVELOPMENT_TEAM:-}"
MODE="simulator"
DO_INSTALL=0
BUNDLE_ID="top.pairly.app"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device) MODE="device"; shift ;;
    --install) DO_INSTALL=1; shift ;;
    --team) TEAM="$2"; shift 2 ;;
    *) echo "unknown argument: $1"; exit 1 ;;
  esac
done

require() {
  command -v "$1" >/dev/null 2>&1 || { echo "missing required tool: $1"; exit 1; }
}
require node
require xcodebuild

echo "==> 1/6  web assets -> native project"
# Capacitor copies www/ into App/App/public. The tracker plugin lives in
# ios/App/App/Pairly and is registered in project.pbxproj by our script.
npx --yes @capacitor/cli@8.6.3 sync ios

echo "==> 2/6  register the tracker plugin sources"
# Copies the plugin Swift files next to AppDelegate and splices them into
# project.pbxproj (four coupled sections). Idempotent.
mkdir -p ios/App/App/Pairly
cp ios-plugin/ios/*.swift ios/App/App/Pairly/
node scripts/add-ios-sources.mjs ios/App

echo "==> 3/6  apply Info.plist keys (background location + permission strings)"
node scripts/configure-ios.mjs ios/App

echo "==> 4/6  structural check of the Xcode project"
node scripts/verify-pbxproj.mjs ios/App

echo "==> 5/6  pod install"
if command -v pod >/dev/null 2>&1; then
  (cd ios/App && pod install --repo-update)
else
  echo "    CocoaPods not found; Capacitor 8 can also resolve plugins via SPM."
  echo "    Install with: brew install cocoapods"
fi

echo "==> 6/6  xcodebuild ($MODE)"
BUILD_DIR="build"
if [[ "$MODE" == "device" ]]; then
  if [[ -z "$TEAM" ]]; then
    echo "error: --device needs a signing team."
    echo "       Find it in Xcode > Settings > Accounts, or pass --team ABCDE12345"
    exit 1
  fi
  xcodebuild \
    -workspace ios/App/App.xcworkspace \
    -scheme App \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -derivedDataPath "$BUILD_DIR" \
    -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM" \
    CODE_SIGN_STYLE=Automatic \
    build
  APP_PATH="$BUILD_DIR/Build/Products/Release-iphoneos/App.app"
  echo "built: $APP_PATH"

  if [[ $DO_INSTALL -eq 1 ]]; then
    echo "==> installing on the connected device"
    # devicectl ships with Xcode 15+; xcrun picks the right toolchain.
    xcrun devicectl device install app --device "$(xcrun devicectl list devices \
      | awk '/available/ {print $1; exit}')" "$APP_PATH"
    xcrun devicectl device process launch --device "$(xcrun devicectl list devices \
      | awk '/available/ {print $1; exit}')" "$BUNDLE_ID" || true
  fi
else
  xcodebuild \
    -workspace ios/App/App.xcworkspace \
    -scheme App \
    -configuration Debug \
    -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$BUILD_DIR" \
    CODE_SIGNING_ALLOWED=NO \
    build
  echo "built for simulator: $BUILD_DIR/Build/Products/Debug-iphonesimulator/App.app"
fi

echo
echo "Reminder: iOS only delivers background location when"
echo "  - UIBackgroundModes contains 'location'   (set by configure-ios.mjs)"
echo "  - the user granted 'Always'               (in-app permission ladder)"
echo "  - Low Power Mode is off"
