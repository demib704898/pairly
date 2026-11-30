// verify-profile.mjs - read a .mobileprovision back and assert its contents.
//
// A profile that is merely well-formed is not enough: if the app id or a UDID
// is wrong the build installs nowhere, and if the entitlements disagree with the
// app's signature iOS kills the process at launch. This parses the CMS envelope,
// pulls the plist out, and checks the fields that actually decide installability.
//
// Usage: node verify-profile.mjs <profile> [--team ABCDE12345] [--app-id top.pairly.app]
//        [--expect-device UDID ...]
import fs from 'node:fs';
import forge from 'node-forge';
import * as plistLib from 'plist';

const plist = plistLib.default ?? plistLib;

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('usage: node verify-profile.mjs <profile> [--team T] [--app-id ID] [--expect-device UDID]');
  process.exit(1);
}

const argv = process.argv.slice(3);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1];
};
const flags = (name) => {
  const out = [];
  argv.forEach((a, i) => { if (a === `--${name}`) out.push(argv[i + 1]); });
  return out;
};

const expectTeam = flag('team');
const expectAppId = flag('app-id');
const expectDevices = flags('expect-device');

const raw = fs.readFileSync(file);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || detail === undefined ? '' : ` — ${detail}`}`);
};

// ------------------------------------------------------ CMS -> plist payload
let xml;
let signed = false;
try {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(raw.toString('binary')));
  const p7 = forge.pkcs7.messageFromAsn1(asn1);
  signed = true;
  // Content may be inside the SignedData (encapsulated) or detached.
  xml = p7.content?.getBytes?.() ?? null;
  if (!xml) {
    // Some envelopes store the octet string directly; walk it out.
    const found = findOctetString(asn1);
    if (found) xml = found;
  }
} catch {
  // Not a CMS blob: accept a plain plist so the tool still works on the
  // unsigned fallback path.
  xml = raw.toString('utf8');
}

if (!xml) {
  // Last resort: the payload is between the plist markers in some encodings.
  const text = raw.toString('utf8');
  const start = text.indexOf('<?xml');
  const end = text.lastIndexOf('</plist>');
  if (start !== -1 && end !== -1) xml = text.slice(start, end + 8);
}

check('profile contains a plist payload', !!xml && xml.includes('<plist'));

if (!xml) {
  console.log('\n0/1 checks passed');
  process.exit(1);
}

let payload;
try {
  payload = plist.parse(xml);
} catch (e) {
  check('payload parses as a plist', false, e.message);
  console.log('\nprofile is unreadable');
  process.exit(1);
}
check('payload parses as a plist', true);

// ------------------------------------------------------------ required keys
const required = ['AppIDName', 'ApplicationIdentifierPrefix', 'CreationDate', 'DeveloperCertificates',
  'Entitlements', 'ExpirationDate', 'Name', 'ProvisionedDevices', 'TeamIdentifier', 'UUID', 'Version'];
for (const key of required) {
  const present = payload[key] !== undefined;
  // ProvisionedDevices may legitimately be omitted for an enterprise profile;
  // for internal, device-limited use it must exist.
  check(`has ${key}`, present, key === 'ProvisionedDevices' ? 'missing (fine only for enterprise)' : undefined);
}

check('Platform includes iOS', (payload.Platform || []).includes('iOS'), JSON.stringify(payload.Platform));
check('Version is 1', payload.Version === 1, String(payload.Version));
check('UUID looks like a UUID', /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/.test(payload.UUID), payload.UUID);

// --------------------------------------------------------------- expiry
const now = new Date();
const expires = new Date(payload.ExpirationDate);
const daysLeft = Math.round((expires - now) / 86400000);
check('not expired', expires > now, `expires ${expires.toISOString().slice(0, 10)}`);
check('has more than a week left', daysLeft > 7, `${daysLeft} days`);

// ------------------------------------------------------------ certificates
const certs = payload.DeveloperCertificates || [];
check('contains at least one certificate', certs.length > 0, `${certs.length}`);
if (certs.length) {
  try {
    const der = certs[0];
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(der).toString('binary')));
    const cert = forge.pki.certificateFromAsn1(asn1);
    const cn = cert.subject.getField('CN');
    check('certificate parses', true);
    check('certificate is not a CA', cert.getExtension('basicConstraints')?.cA !== true);
    const certExpires = cert.validity.notAfter;
    check('certificate not expired', certExpires > now, certExpires.toISOString().slice(0, 10));
    check('certificate expires at or after the profile', certExpires >= expires - 86400000,
      `cert ${certExpires.toISOString().slice(0, 10)} vs profile ${expires.toISOString().slice(0, 10)}`);
    if (cn) console.log(`   CN: ${cn.value}`);
  } catch (e) {
    check('certificate parses', false, e.message);
  }
}

// ------------------------------------------------------------ entitlements
const ent = payload.Entitlements || {};
const appId = ent['application-identifier'];
check('entitlements carry application-identifier', !!appId, appId);

const teamId = payload.TeamIdentifier?.[0];
if (teamId && appId) {
  check('app id is prefixed with the team id', String(appId).startsWith(`${teamId}.`), `${appId} vs ${teamId}`);
}
check('entitlements carry the team identifier',
  ent['com.apple.developer.team-identifier'] === teamId,
  `${ent['com.apple.developer.team-identifier']} vs ${teamId}`);
check('keychain group matches the app id',
  (ent['keychain-access-groups'] || []).includes(appId),
  JSON.stringify(ent['keychain-access-groups']));
check('get-task-allow is a boolean',
  typeof ent['get-task-allow'] === 'boolean',
  String(ent['get-task-allow']));

// ------------------------------------------------- expected values, if given
if (expectTeam) {
  check('team matches the expected value', teamId === expectTeam, `${teamId} vs ${expectTeam}`);
}
if (expectAppId) {
  check('app id matches the expected value', appId === `${teamId}.${expectAppId}`, `${appId} vs ${teamId}.${expectAppId}`);
}
for (const udid of expectDevices) {
  check(`device ${udid} is provisioned`, (payload.ProvisionedDevices || []).includes(udid));
}

// ---------------------------------------------------------------- devices
const devices = payload.ProvisionedDevices || [];
check('provisions at least one device', devices.length > 0, `${devices.length}`);

// UDID formats in the wild:
//   legacy 40-hex (A4-A7), 8 hex - 16 hex (A12-era 25 chars total),
//   8 hex - 24 hex (newer). Do not hardcode a length; assert hex and shape.
for (const d of devices) {
  const ok = /^[0-9A-Fa-f]{40}$/.test(d) || /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16,24}$/.test(d);
  check(`device id format: ${d}`, ok, 'expected 40-hex or 8hex-16/24hex');
}

// ------------------------------------------------------------------ summary
console.log();
console.log(`app id:   ${appId}`);
console.log(`team:     ${teamId}`);
console.log(`name:     ${payload.Name}`);
console.log(`expires:  ${expires.toISOString().slice(0, 10)} (${daysLeft} days)`);
console.log(`devices:  ${devices.length}`);
console.log(`cms:      ${signed ? 'parsed as CMS SignedData' : 'plain payload (unsigned)'}`);

const failed = results.filter((r) => !r.ok);
console.log();
console.log(`${results.length - failed.length}/${results.length} profile checks passed`);
if (failed.length) process.exit(1);

// Walk an ASN.1 tree looking for the first OCTET STRING that holds a plist.
function findOctetString(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.value && typeof node.value === 'string' && node.value.includes('<plist')) return node.value;
  const kids = node.value;
  if (Array.isArray(kids)) {
    for (const child of kids) {
      const found = findOctetString(child);
      if (found) return found;
    }
  }
  return null;
}
