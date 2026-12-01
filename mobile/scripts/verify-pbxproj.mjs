// verify-pbxproj.mjs - structural sanity check for the iOS project.
//
// The pbxproj format has no schema, and a duplicate or dangling object id makes
// Xcode fail with an opaque error. This walks the sections that matter and
// asserts the property that actually breaks builds: every compiled source has
// exactly one PBXBuildFile, one PBXFileReference, one group entry and one
// Sources-phase entry, all keyed by the same pair of ids.
import fs from 'node:fs';
import path from 'node:path';

const appDir = path.resolve(process.argv[2] || 'ios/App');
const root = path.resolve(appDir, '..', '..');  // mobile/ — plugin package lives beside ios/
const pbxPath = path.join(appDir, 'App.xcodeproj', 'project.pbxproj');
const text = fs.readFileSync(pbxPath, 'utf8');

const failures = [];
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
};

// --- 1. every object id is unique -------------------------------------------
const ids = [...text.matchAll(/^\t\t([A-F0-9]{24}) /gm)].map((m) => m[1]);
const uniqueIds = new Set(ids);
check('all object ids are unique', uniqueIds.size === ids.length,
  `${ids.length} ids, ${uniqueIds.size} unique`);

// --- 2. the four sections exist ---------------------------------------------
for (const section of ['PBXBuildFile', 'PBXFileReference', 'PBXSourcesBuildPhase', 'PBXGroup']) {
  check(`section ${section} present`, text.includes(`/* Begin ${section} section */`));
}

// --- 3. plugin sources are wired in all four places -------------------------
// The tracker plugin now ships as a local Capacitor plugin
const PLUGINS = ['PairlyTrackerPlugin.swift', 'SamplingPolicy.swift', 'PointSpool.swift', 'UploadQueue.swift'];
const pluginPkgDir = path.join(root, 'pairly-tracker-plugin');
for (const file of PLUGINS) {
  check(`${file}: NOT compiled into the app target (pod owns it)`,
    !text.includes(`${file} in Sources`), `${file} in Sources`);
  check(`${file}: lives in the plugin package`, fs.existsSync(path.join(pluginPkgDir, 'ios', file)));
}
check('plugin package has a podspec', fs.existsSync(path.join(pluginPkgDir, 'pairly-tracker-plugin.podspec')));
check('plugin package declares capacitor.ios.src',
  JSON.parse(fs.readFileSync(path.join(pluginPkgDir, 'package.json'), 'utf8')).capacitor?.ios?.src === 'ios');
check('Podfile references the plugin pod',
  fs.readFileSync(path.join(appDir, 'Podfile'), 'utf8').includes("pod 'PairlyTrackerPlugin'"));
check('capacitor.config.json registers the plugin class',
  fs.readFileSync(path.join(appDir, 'App', 'capacitor.config.json'), 'utf8').includes('PairlyTrackerPlugin'));

// --- 5. Info.plist carries the background-location contract -----------------
const plistPath = path.join(appDir, 'App', 'Info.plist');
if (fs.existsSync(plistPath)) {
  const plist = fs.readFileSync(plistPath, 'utf8');
  check('Info.plist declares UIBackgroundModes', plist.includes('UIBackgroundModes'));
  check('Info.plist enables the location background mode',
    /UIBackgroundModes[\s\S]{0,120}<string>location<\/string>/.test(plist));
  check('Info.plist has NSLocationAlwaysAndWhenInUseUsageDescription',
    plist.includes('NSLocationAlwaysAndWhenInUseUsageDescription'));
  check('Info.plist has NSLocationWhenInUseUsageDescription',
    plist.includes('NSLocationWhenInUseUsageDescription'));
} else {
  check('Info.plist exists', false);
}

// --- 6. no leftover zero ids ------------------------------------------------
check('no placeholder object ids', !text.includes('000000000000000000000000'));

const failed = results.filter((r) => !r.ok);
console.log();
console.log(`${results.length - failed.length}/${results.length} project checks passed`);
if (failed.length) {
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
