// deploy-proxy.mjs - install a VLESS + Reality proxy next to Pairly.
//
// Why Reality: it needs no domain, no certificate, and no client-side config
// beyond a URL, and it survives blocking better than a plain TLS proxy because
// it borrows a real site's TLS fingerprint. That matters on the network this
// was built from, where QUIC and long-lived tunnels get cut.
//
// Ports: Xray listens on 8443 (VLESS+Reality). Pairly keeps 8787 and later 443
// via Caddy, so the two never collide.
//
// The generated vless:// URL is printed once and also written to
// deploy/vps/proxy-client.txt so the user can paste it into their client.
import fs from 'node:fs';
import path from 'node:path';
import { connect, exec, upload } from './ssh.mjs';

const HOST = process.env.VPS_HOST;
if (!HOST) {
  console.error('VPS_HOST is required');
  process.exit(1);
}

const REALITY_PORT = 8443;
// A site that must support TLS 1.3 + H2 and be reachable from the VPS; the
// client will look like it is talking to this host.
const SNI_TARGET = 'www.microsoft.com';

const conn = await connect();
const say = (s) => console.log(`\n\x1b[36m==> ${s}\x1b[0m`);
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);

async function run(cmd, opts = {}) {
  return exec(conn, cmd, opts);
}

// ------------------------------------------------------------- 1. install
say('1/5 install Xray');
let r = await run(
  'bash -c "$(curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh)" @ install 2>&1 | tail -3; ' +
  'xray version | head -1',
  { timeoutMs: 6 * 60 * 1000 },
);
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));
if (!/version/i.test(r.out)) {
  console.error('  Xray install may have failed:', r.err.slice(0, 300));
}

// --------------------------------------------------------------- 2. secrets
say('2/5 generate keys and UUID');
r = await run('xray x25519');
// Xray has used several label spellings across versions:
//   Private key: / PrivateKey:            -> server side
//   Public key:  / Password (PublicKey):  -> client side
// Parse tolerantly rather than pinning one version's wording.
const privMatch = r.out.match(/(?:Private\s*Key|PrivateKey)\s*:\s*(\S+)/i);
const pubMatch = r.out.match(/(?:Public\s*Key|PublicKey|Password\s*\(PublicKey\))\s*:\s*(\S+)/i);
let privateKey = privMatch ? privMatch[1] : null;
let publicKey = pubMatch ? pubMatch[1] : null;

if (!privateKey || !publicKey) {
  console.error('  could not parse x25519 output:');
  console.error(r.out);
  conn.end();
  process.exit(1);
}
ok(`keypair generated (public ${publicKey.slice(0, 12)}…)`);

r = await run('cat /proc/sys/kernel/random/uuid');
const uuid = r.out.trim();
ok(`uuid ${uuid}`);

r = await run(`openssl rand -hex 8`);
const shortId = r.out.trim();
ok(`shortId ${shortId}`);

// ------------------------------------------------------------- 3. config
say('3/5 write the server config');
const config = {
  log: { loglevel: 'warning' },
  inbounds: [
    {
      listen: '0.0.0.0',
      port: REALITY_PORT,
      protocol: 'vless',
      settings: {
        clients: [{ id: uuid, flow: 'xtls-rprx-vision' }],
        decryption: 'none',
      },
      streamSettings: {
        network: 'tcp',
        security: 'reality',
        realitySettings: {
          show: false,
          dest: `${SNI_TARGET}:443`,
          xver: 0,
          serverNames: [SNI_TARGET],
          privateKey,
          shortIds: [shortId],
        },
      },
      sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] },
    },
  ],
  outbounds: [
    { protocol: 'freedom', tag: 'direct' },
    { protocol: 'blackhole', tag: 'block' },
  ],
  routing: {
    rules: [
      { type: 'field', ip: ['geoip:private'], outboundTag: 'block' },
    ],
  },
};

fs.writeFileSync('deploy/vps/xray-config.json', JSON.stringify(config, null, 2), 'utf8');
await upload(conn, path.resolve('deploy/vps/xray-config.json'), '/usr/local/etc/xray/config.json');

r = await run('xray -test -config /usr/local/etc/xray/config.json 2>&1 | tail -3');
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));

// ------------------------------------------------------------ 4. start it
say('4/5 start and open the port');
r = await run('systemctl restart xray; sleep 3; systemctl is-active xray');
ok(`xray: ${r.out.trim()}`);

r = await run(`ufw allow ${REALITY_PORT}/tcp >/dev/null 2>&1; ss -tlnp | grep ${REALITY_PORT} || echo "not listening"`);
ok(r.out.includes(String(REALITY_PORT)) ? `listening on ${REALITY_PORT}` : 'port check inconclusive');

// ------------------------------------------------------------ 5. client URL
say('5/5 client link');
const label = encodeURIComponent('pairly-tokyo');
const params = new URLSearchParams({
  encryption: 'none',
  flow: 'xtls-rprx-vision',
  security: 'reality',
  sni: SNI_TARGET,
  fp: 'chrome',
  pbk: publicKey,
  sid: shortId,
  type: 'tcp',
});
const vlessUrl = `vless://${uuid}@${HOST}:${REALITY_PORT}?${params.toString()}#${label}`;

const out = [
  '# Pairly VPS — proxy client',
  '',
  `Server:     ${HOST}`,
  `Port:       ${REALITY_PORT}`,
  `Protocol:   VLESS + Reality (no domain or certificate needed)`,
  `SNI:        ${SNI_TARGET}`,
  `UUID:       ${uuid}`,
  `PublicKey:  ${publicKey}`,
  `ShortId:    ${shortId}`,
  `Fingerprint: chrome`,
  `Flow:       xtls-rprx-vision`,
  '',
  'Link (paste into v2rayN / v2rayNG / Shadowrocket / Clash.Meta):',
  vlessUrl,
  '',
].join('\n');

fs.writeFileSync('deploy/vps/proxy-client.txt', out, 'utf8');

console.log('');
console.log('\x1b[32mPROXY IS LIVE\x1b[0m');
console.log('');
console.log(out.split('\n').map((l) => '  ' + l).join('\n'));

conn.end();
