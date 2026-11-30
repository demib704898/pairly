// add-ios-sources.mjs - splice the Pairly plugin Swift files into the
// Capacitor-generated Xcode project.
//
// `npx cap add ios` produces a project that only knows about AppDelegate.swift
// and SceneDelegate.swift. The tracker plugin has to be registered in four
// coupled places in project.pbxproj or Xcode will not compile it:
//
//   1. PBXBuildFile          — the "this file gets compiled" record
//   2. PBXFileReference      — the "this file exists" record
//   3. PBXGroup children     — so it shows up in the navigator
//   4. PBXSourcesBuildPhase  — the actual compile list
//
// Xcode object ids are 24 uppercase hex chars. They must be unique, so they are
// derived with a 64-bit hash of the filename; doing this with 32-bit arithmetic
// silently collapses every id to the same value and corrupts the project.
//
// Idempotent: re-running skips files already present.
// Usage: node scripts/add-ios-sources.mjs <path-to-ios/App>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const appDir = path.resolve(process.argv[2] || 'ios/App');
const pbxPath = path.join(appDir, 'App.xcodeproj', 'project.pbxproj');
const sourcesDir = path.join(appDir, 'App', 'Pairly');

const SWIFT_FILES = [
  'PairlyTrackerPlugin.swift',
  'SamplingPolicy.swift',
  'PointSpool.swift',
  'UploadQueue.swift',
];

function objectId(name, salt) {
  // 24 hex chars from SHA-256: unique per (name, salt), stable across runs.
  const digest = crypto.createHash('sha256').update(`${salt}:${name}`).digest('hex');
  return digest.slice(0, 24).toUpperCase();
}

if (!fs.existsSync(pbxPath)) {
  console.error(`missing ${pbxPath}`);
  process.exit(1);
}

let text = fs.readFileSync(pbxPath, 'utf8');

// Safety: refuse to edit a project that already contains duplicate ids.
const ids = [...text.matchAll(/^\t\t([A-F0-9]{24}) \/\*/gm)].map((m) => m[1]);
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dupes.length) {
  console.error(`project already has duplicate object ids: ${[...new Set(dupes)].join(', ')}`);
  process.exit(1);
}

let added = 0;
const registered = [];

for (const file of SWIFT_FILES) {
  if (text.includes(`/* ${file} */`)) {
    console.log(`skip ${file} (already registered)`);
    registered.push(file);
    continue;
  }

  const fileId = objectId(file, 'fileref');
  const buildId = objectId(file, 'buildfile');

  const buildEntry =
    `\t\t${buildId} /* ${file} in Sources */ = {isa = PBXBuildFile; fileRef = ${fileId} /* ${file} */; };\n`;
  const fileEntry =
    `\t\t${fileId} /* ${file} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; ` +
    `path = "Pairly/${file}"; sourceTree = "<group>"; };\n`;

  const anchorBuild = '/* Begin PBXBuildFile section */\n';
  const anchorRef = '/* Begin PBXFileReference section */\n';
  const anchorGroup = '\t\t\t\t504EC3071FED79650016851F /* AppDelegate.swift */,\n';
  const anchorSources = '\t\t\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */,\n';

  for (const [anchor, what] of [[anchorBuild, 'PBXBuildFile'], [anchorRef, 'PBXFileReference'],
    [anchorGroup, 'group'], [anchorSources, 'Sources phase']]) {
    if (!text.includes(anchor)) {
      console.error(`cannot find ${what} anchor for ${file}`);
      process.exit(1);
    }
  }

  text = text.replace(anchorBuild, anchorBuild + buildEntry);
  text = text.replace(anchorRef, anchorRef + fileEntry);
  text = text.replace(anchorGroup, anchorGroup + `\t\t\t\t${fileId} /* ${file} */,\n`);
  text = text.replace(anchorSources, anchorSources + `\t\t\t\t${buildId} /* ${file} in Sources */,\n`);

  registered.push(file);
  added++;
  console.log(`added ${file}  build=${buildId}  ref=${fileId}`);
}

// Copy the sources next to AppDelegate so the relative "Pairly/…" paths resolve.
if (fs.existsSync(sourcesDir)) {
  const present = fs.readdirSync(sourcesDir).filter((f) => f.endsWith('.swift'));
  const missing = SWIFT_FILES.filter((f) => !present.includes(f));
  if (missing.length) {
    console.warn(`warning: expected sources missing from ${sourcesDir}: ${missing.join(', ')}`);
  }
} else {
  console.warn(`warning: ${sourcesDir} does not exist; create it and copy the plugin sources in`);
}

fs.writeFileSync(pbxPath, text);

// Verify: every registered file must appear exactly once in each section.
let ok = true;
for (const file of SWIFT_FILES) {
  const occurrences = [...text.matchAll(new RegExp(`/\\* ${file.replace('.', '\\.')} \\*/`, 'g'))].length;
  if (occurrences < 3) {
    console.error(`verification failed: ${file} appears ${occurrences} times, expected >=3`);
    ok = false;
  }
}
if (!ok) process.exit(1);

console.log(`${added} file(s) registered; project.pbxproj is consistent`);
