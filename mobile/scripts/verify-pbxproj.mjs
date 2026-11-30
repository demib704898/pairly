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
const PLUGINS = ['PairlyTrackerPlugin.swift', 'SamplingPolicy.swift', 'PointSpool.swift', 'UploadQueue.swift'];

for (const file of PLUGINS) {
  const escaped = file.replace('.', '\\.');
  const buildMatch = text.match(new RegExp(`\\t\\t([A-F0-9]{24}) /\\* ${escaped} in Sources \\*/ = \\{isa = PBXBuildFile; fileRef = ([A-F0-9]{24})`));
  const refMatch = text.match(new RegExp(`\\t\\t([A-F0-9]{24}) /\\* ${escaped} \\*/ = \\{isa = PBXFileReference`));

  check(`${file}: has PBXBuildFile`, !!buildMatch);
  check(`${file}: has PBXFileReference`, !!refMatch);
  if (buildMatch && refMatch) {
    check(`${file}: buildFile references its own fileRef`,
      buildMatch[2] === refMatch[1], `${buildMatch[2]} vs ${refMatch[1]}`);

    const groupHit = text.includes(`\t\t\t\t${refMatch[1]} /* ${file} */,`);
    const sourcesHit = text.includes(`\t\t\t\t${buildMatch[1]} /* ${file} in Sources */,`);
    check(`${file}: listed in its group`, groupHit);
    check(`${file}: listed in the Sources phase`, sourcesHit);
  }
  check(`${file}: path is Pairly/${file}`, text.includes(`path = "Pairly/${file}"`));
}

// --- 4. the sources actually exist on disk ----------------------------------
const dir = path.join(appDir, 'App', 'Pairly');
for (const file of PLUGINS) {
  check(`${file}: exists at App/Pairly/`, fs.existsSync(path.join(dir, file)));
}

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
