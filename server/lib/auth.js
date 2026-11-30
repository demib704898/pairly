// auth: scrypt passwords, random opaque tokens stored hashed.
'use strict';
const crypto = require('node:crypto');

const SCRYPT = { N: 2 ** 14, r: 8, p: 1, keylen: 32 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.includes('$')) return false;
  const [saltB64, keyB64] = stored.split('$');
  let salt, expected;
  try {
    salt = Buffer.from(saltB64, 'base64url');
    expected = Buffer.from(keyB64, 'base64url');
  } catch { return false; }
  let actual;
  try {
    actual = crypto.scryptSync(password, salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  } catch { return false; }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function id(prefix = '') {
  return prefix + crypto.randomBytes(9).toString('base64url');
}

// 6-char invite code without ambiguous glyphs
function inviteCode() {
  const alphabet = '23456789ACDEFGHJKMNPQRTUVWXY';
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

module.exports = { hashPassword, verifyPassword, newToken, tokenHash, id, inviteCode };
