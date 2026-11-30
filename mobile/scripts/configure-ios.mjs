// configure-ios.mjs - apply the iOS settings the tracker needs.
//
// `npx cap add ios` regenerates Info.plist from a template, so any manual edit
// is lost the moment the platform is re-added. This script is the single source
// of truth for those keys and is safe to run repeatedly.
//
// Usage: node scripts/configure-ios.mjs <path-to-ios/App>
import fs from 'node:fs';
import path from 'node:path';

const appDir = path.resolve(process.argv[2] || 'ios/App');
const plistPath = path.join(appDir, 'App', 'Info.plist');

const REQUIRED = {
  UIBackgroundModes: `\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>location</string>\n\t</array>`,
  NSLocationWhenInUseUsageDescription:
    `\t<key>NSLocationWhenInUseUsageDescription</key>\n\t<string>Pairly shows your partner where you are while the app is open.</string>`,
  NSLocationAlwaysAndWhenInUseUsageDescription:
    `\t<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>\n\t<string>Pairly keeps sharing your location with your partner when the app is closed or the screen is off, so they can see you are on your way and safe.</string>`,
  NSLocationAlwaysUsageDescription:
    `\t<key>NSLocationAlwaysUsageDescription</key>\n\t<string>Pairly keeps sharing your location with your partner when the app is closed or the screen is off.</string>`,
  NSMotionUsageDescription:
    `\t<key>NSMotionUsageDescription</key>\n\t<string>Pairly uses motion data to tell walking and driving apart, so movement updates stay accurate without draining the battery.</string>`,
  NSAppTransportSecurity:
    `\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>`,
};

if (!fs.existsSync(plistPath)) {
  console.error(`missing ${plistPath}`);
  process.exit(1);
}

let text = fs.readFileSync(plistPath, 'utf8');
let changed = 0;

for (const [key, block] of Object.entries(REQUIRED)) {
  if (text.includes(`<key>${key}</key>`)) {
    console.log(`skip ${key} (already set)`);
    continue;
  }
  // Insert before the document's closing </dict></plist>.
  const anchor = '</dict>\n</plist>';
  if (!text.includes(anchor)) {
    console.error('unexpected plist shape: no closing dict');
    process.exit(1);
  }
  text = text.replace(anchor, `${block}\n${anchor}`);
  changed++;
  console.log(`added ${key}`);
}

if (changed) fs.writeFileSync(plistPath, text);

// Fail loudly if anything is still missing: an app that requests location
// without these strings is terminated by iOS at the first permission call.
const missing = Object.keys(REQUIRED).filter((k) => !text.includes(`<key>${k}</key>`));
if (missing.length) {
  console.error(`still missing: ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`${changed} key group(s) added; Info.plist is complete`);
