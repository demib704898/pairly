// make-selfsigned.mjs - create a throwaway certificate + key for testing the
// profile/ipa pipeline. NOT for real signing: Apple will not accept a self-signed
// leaf. Use it to verify the tooling works before a real certificate exists.
//
// Usage: node make-selfsigned.mjs --cn "iPhone Distribution: You (ABCDE12345)" --out certs
import fs from 'node:fs';
import path from 'node:path';
import forge from 'node-forge';

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1] ?? fallback;
};

const cn = arg('cn', 'Pairly Test Signing');
const outDir = arg('out', 'certs');
const days = Number(arg('days', '365'));

fs.mkdirSync(outDir, { recursive: true });

const keys = forge.pki.rsa.generateKeyPair(2048);
const cert = forge.pki.createCertificate();
cert.publicKey = keys.publicKey;
cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(8));
cert.validity.notBefore = new Date(Date.now() - 86400000);
cert.validity.notAfter = new Date(Date.now() + days * 86400000);

const attrs = [
  { name: 'commonName', value: cn },
  { name: 'organizationName', value: 'Pairly Internal' },
  { name: 'countryName', value: 'CN' },
];
cert.setSubject(attrs);
cert.setIssuer(attrs);

cert.setExtensions([
  { name: 'basicConstraints', cA: false },
  { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
  { name: 'extKeyUsage', codeSigning: true },
]);

cert.sign(keys.privateKey, forge.md.sha256.create());

const certPath = path.join(outDir, 'test-cert.pem');
const keyPath = path.join(outDir, 'test-key.pem');
fs.writeFileSync(certPath, forge.pki.certificateToPem(cert));
fs.writeFileSync(keyPath, forge.pki.privateKeyToPem(keys.privateKey));

console.log(`certificate -> ${certPath}`);
console.log(`private key -> ${keyPath}`);
console.log(`CN: ${cn}`);
console.log(`expires: ${cert.validity.notAfter.toISOString().slice(0, 10)}`);
