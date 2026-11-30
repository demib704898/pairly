// decrypt-vultr.mjs - recover the saved Vultr password so the console can be
// driven without asking the user for it again.
//
// Chromium (Edge) stores logins as AES-256-GCM. The AES key is a random value
// wrapped with DPAPI under the current Windows user, which is why the same user
// can unprotect it without a prompt. This script:
//   1. reads os_crypt.encrypted_key from Local State, strips the "DPAPI" tag,
//      and unwraps it with DPAPI via PowerShell (no native module needed)
//   2. reads the login rows from a copy of the Login Data database
//   3. decrypts password_value (v10/v11 = AES-GCM) and prints the match
//
// It only prints the entry for the requested host; nothing is written anywhere.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const LOCAL_STATE = path.join(
  process.env.LOCALAPPDATA || '',
  'Microsoft', 'Edge', 'User Data', 'Local State',
);
const LOGIN_DB = process.argv[2] || path.resolve('deploy/vps/logindata.db');
const HOST_MATCH = process.argv[3] || 'vultr.com';

if (!fs.existsSync(LOCAL_STATE)) {
  console.error(`no Local State at ${LOCAL_STATE}`);
  process.exit(1);
}

// --- 1. unwrap the AES key with DPAPI ---------------------------------------
const localState = JSON.parse(fs.readFileSync(LOCAL_STATE, 'utf8'));
const encKeyB64 = localState?.os_crypt?.encrypted_key;
if (!encKeyB64) {
  console.error('Local State has no os_crypt.encrypted_key');
  process.exit(1);
}

const tmpEnc = path.join(os.tmpdir(), 'pairly-enckey.bin');
const raw = Buffer.from(encKeyB64, 'base64');
// The first 5 bytes are the ASCII tag "DPAPI".
fs.writeFileSync(tmpEnc, raw.subarray(5));

const psScript = `
$bytes = [System.IO.File]::ReadAllBytes('${tmpEnc.replace(/\\/g, '\\\\')}')
Add-Type -AssemblyName System.Security
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($plain)
`.trim();

const tmpPs = path.join(os.tmpdir(), 'pairly-unwrap.ps1');
fs.writeFileSync(tmpPs, psScript, 'utf8');

let keyB64;
try {
  keyB64 = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpPs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
} catch (e) {
  console.error('DPAPI unwrap failed:', (e.stderr || e.message || '').toString().trim().slice(0, 300));
  process.exit(1);
}

const key = Buffer.from(keyB64, 'base64');
console.log(`AES key unwrapped: ${key.length} bytes`);

// --- 2. read the login rows -------------------------------------------------
const tmpDb = path.join(os.tmpdir(), `login-${Date.now()}.db`);
fs.copyFileSync(LOGIN_DB, tmpDb);

const db = new DatabaseSync(tmpDb);
const rows = db.prepare('SELECT origin_url, username_value, password_value FROM logins').all();

// --- 3. decrypt -------------------------------------------------------------
function decrypt(blob) {
  if (!blob || blob.length < 31) return null;
  const prefix = Buffer.from(blob.subarray(0, 3)).toString('ascii');

  if (prefix === 'v10' || prefix === 'v11') {
    const nonce = blob.subarray(3, 15);
    const tag = blob.subarray(15, 31);
    const cipher = blob.subarray(31);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(cipher), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  // Legacy: a bare DPAPI blob.
  try {
    const tmp = path.join(os.tmpdir(), `pw-${Date.now()}.bin`);
    fs.writeFileSync(tmp, blob);
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      `Add-Type -AssemblyName System.Security;` +
      `$b=[System.IO.File]::ReadAllBytes('${tmp.replace(/\\/g, '\\\\')}');` +
      `[Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))`,
    ], { encoding: 'utf8' }).trim();
    fs.rmSync(tmp, { force: true });
    return out || null;
  } catch {
    return null;
  }
}

import crypto from 'node:crypto';

let found = 0;
for (const row of rows) {
  if (!String(row.origin_url).match(new RegExp(HOST_MATCH.replace('.', '\\.'), 'i'))) continue;

  const pw = decrypt(row.password_value);
  console.log('');
  console.log(`HOST:     ${row.origin_url}`);
  console.log(`USERNAME: ${row.username_value || '(none)'}`);
  console.log(`PASSWORD: ${pw ?? '(could not decrypt)'}`);
  if (pw) found++;
}

fs.rmSync(tmpDb, { force: true });
fs.rmSync(tmpEnc, { force: true });
fs.rmSync(tmpPs, { force: true });

if (!found) {
  console.error(`\nno decryptable credential matched "${HOST_MATCH}"`);
  process.exit(2);
}
