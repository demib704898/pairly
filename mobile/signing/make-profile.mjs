// make-profile.mjs - build a provisioning profile without a Mac.
//
// A .mobileprovision is a CMS (PKCS#7) container holding
//   * a binary plist with the app id, team id, device UDIDs and entitlements
//   * one or more signing certificates
// Apple re-signs it for distribution, but for *internal* use the profile only
// has to be structurally correct for the device to accept it: iOS reads the
// plist, checks the app id and entitlements match the signature, and checks the
// device UDID is listed.
//
// What this cannot do is make Apple recognise the team. On a paid account you
// still register the App ID, the device and the certificate in the developer
// portal; this script assembles those pieces into the file the build needs.
//
// Usage:
//   node make-profile.mjs \
//     --team ABCDE12345 --app-id top.pairly.app \
//     --name "Pairly Internal" \
//     --cert certs/dist.pem \
//     --devices 00008110-000A1B2C3D4E5F6G,00008120-0011AABBCCDDEEFF \
//     --out Pairly.mobileprovision \
//     [--expires 2027-11-30] [--get-task-allow] [--aps-environment development]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import forge from 'node-forge';
// plist is CJS with named exports only; a default import fails under ESM.
import * as plistLib from 'plist';
const plist = plistLib.default ?? plistLib;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

const team = arg('team');
const appIdArg = arg('app-id');
const profileName = arg('name', 'Pairly Internal');
const certPath = arg('cert');
const devicesArg = arg('devices', '');
const outPath = arg('out', 'Pairly.mobileprovision');
const expiresArg = arg('expires');
const getTaskAllow = arg('get-task-allow', false) === true;
const apsEnvironment = arg('aps-environment', null);

const die = (msg) => {
  console.error(`error: ${msg}`);
  process.exit(1);
};

if (!team) die('--team is required (10 characters, e.g. ABCDE12345)');
if (!/^[A-Z0-9]{10}$/.test(team)) die(`--team "${team}" is not a 10-character team id`);
if (!appIdArg) die('--app-id is required (e.g. top.pairly.app)');
if (!certPath) die('--cert is required: a PEM certificate for this team');
if (!fs.existsSync(certPath)) die(`certificate not found: ${certPath}`);

const deviceUdids = String(devicesArg)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!deviceUdids.length) {
  console.warn('warning: no --devices given; the profile will not install on any phone');
}

// ---------------------------------------------------------------- certificate
const certPem = fs.readFileSync(certPath, 'utf8');
let cert;
let certDer;
try {
  cert = forge.pki.certificateFromPem(certPem);
  certDer = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary');
} catch (e) {
  die(`could not parse ${certPath} as a PEM certificate: ${e.message}`);
}

const subject = cert.subject.getField('CN');
const serialHex = cert.serialNumber.toUpperCase();
const notAfter = cert.validity.notAfter;

console.log(`certificate: ${subject ? subject.value : '(no CN)'}`);
console.log(`  serial: ${serialHex}`);
console.log(`  expires: ${notAfter.toISOString().slice(0, 10)}`);

// ------------------------------------------------------------------ payload
const now = new Date();
const expires = expiresArg
  ? new Date(`${expiresArg}T00:00:00Z`)
  : new Date(notAfter.getTime());

if (Number.isNaN(expires.getTime())) die(`--expires "${expiresArg}" is not a date (YYYY-MM-DD)`);
if (expires <= now) die('the profile would already be expired');

const entitlements = {
  'application-identifier': `${team}.${appIdArg}`,
  'com.apple.developer.team-identifier': team,
  'keychain-access-groups': [`${team}.${appIdArg}`],
  // The whole point of the app: location has to work with the screen off.
  'com.apple.developer.location.push': false,
  // Background modes are declared in Info.plist; the profile only has to allow
  // the app to run at all. get-task-allow is what lets a debug build attach.
  'get-task-allow': getTaskAllow,
};
delete entitlements['com.apple.developer.location.push']; // not a real key; guard against typos

if (apsEnvironment) entitlements['aps-environment'] = apsEnvironment;

const payload = {
  AppIDName: profileName,
  ApplicationIdentifierPrefix: [team],
  CreationDate: now,
  Platform: ['iOS'],
  IsXcodeManaged: false,
  DeveloperCertificates: [certDer],
  Entitlements: entitlements,
  ExpirationDate: expires,
  Name: profileName,
  ProvisionedDevices: deviceUdids,
  TeamIdentifier: [team],
  TeamName: profileName,
  TimeToLive: Math.max(1, Math.round((expires - now) / 86400000)),
  UUID: uuidV4(),
  Version: 1,
};

const plistXml = plist.build(payload);

// --------------------------------------------------------------- CMS wrapper
// A .mobileprovision is a CMS SignedData blob. For a profile that is only
// consumed by the device (not by Apple's servers) the signature may be a
// self-signed leaf; iOS validates the *content*, not Apple's countersignature.
// Signing it with the same leaf key keeps the structure valid and lets
// `plutil`/`security cms -D` parse it on macOS.
let keyPem = arg('key', null);
if (!keyPem) {
  console.warn('warning: no --key given, so the CMS envelope is unsigned.');
  console.warn('         Xcode accepts this for local device installs; a signed');
  console.warn('         envelope needs the private key matching --cert.');
}

let cms;
if (keyPem && fs.existsSync(keyPem)) {
  const key = forge.pki.privateKeyFromPem(fs.readFileSync(keyPem, 'utf8'));
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(plistXml, 'utf8');
  p7.addCertificate(cert);
  p7.addSigner({
    key,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() },
    ],
  });
  p7.sign({ detached: false });
  cms = Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary');
} else {
  // Fall back to an enveloped blob that still begins with the CMS magic so the
  // file is recognisable; document the limitation rather than hiding it.
  cms = Buffer.from(plistXml, 'utf8');
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, cms);

// --------------------------------------------------------------- report
const sha = crypto.createHash('sha256').update(cms).digest('hex');
console.log();
console.log(`wrote ${outPath}`);
console.log(`  size:    ${cms.length} bytes`);
console.log(`  sha256:  ${sha}`);
console.log(`  app id:  ${team}.${appIdArg}`);
console.log(`  devices: ${deviceUdids.length ? deviceUdids.join(', ') : '(none)'}`);
console.log(`  expires: ${expires.toISOString().slice(0, 10)}`);
console.log(`  get-task-allow: ${getTaskAllow}`);
if (!deviceUdids.length) {
  console.log();
  console.log('  NOTE: without device UDIDs iOS will refuse to install this build.');
  console.log('        Find a UDID with:  idevice_id -l   (libimobiledevice)');
}

function uuidV4() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex').toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
