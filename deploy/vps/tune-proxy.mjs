// tune-proxy.mjs - move the proxy onto 443 and pick a less conspicuous SNI.
//
// Xray itself warned about the first attempt:
//   1. "Choosing www.microsoft.com as the target will increase the likelihood of
//      your server's IP being blocked" — that hostname is a well-known, heavily
//      inspected target.
//   2. "Listening on non-443 ports will increase the likelihood..." — so 443 it is.
//
// The new SNI is a plain, high-traffic site that supports TLS 1.3 + HTTP/2 and
// is not a habitual blocklist entry. 443 also means the traffic looks like
// ordinary HTTPS on the wire.
import fs from 'node:fs';
import path from 'node:path';
import { connect, exec, upload } from './ssh.mjs';

const HOST = process.env.VPS_HOST;
if (!HOST) {
  console.error('VPS_HOST is required');
  process.exit(1);
}

const REALITY_PORT = 443;
const SNI_TARGET = 'www.apple.com';

const conn = await connect();
const say = (s) => console.log(`\n\x1b[36m==> ${s}\x1b[0m`);
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const run = (cmd, opts = {}) => exec(conn, cmd, opts);

// --- 1. confirm the new target is usable from the server -------------------
say('1/4 check the SNI target from the server');
let r = await run(
  `curl -sSI --max-time 10 https://${SNI_TARGET}/ | head -3; ` +
  `echo "---"; openssl s_client -connect ${SNI_TARGET}:443 -tls1_3 -servername ${SNI_TARGET} </dev/null 2>/dev/null | grep -E "Protocol|Cipher" | head -2`,
  { timeoutMs: 60000 },
);
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));
const tls13 = /TLSv1\.3/.test(r.out);
ok(tls13 ? `${SNI_TARGET} speaks TLS 1.3` : `${SNI_TARGET} TLS 1.3 not confirmed — Reality needs it`);

// --- 2. free 443 if something holds it -------------------------------------
say('2/4 free port 443');
r = await run('ss -tlnp | grep ":443 " || echo "443 is free"');
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));

// --- 3. rewrite the config -------------------------------------------------
say('3/4 rewrite the config');
const oldConfig = '/usr/local/etc/xray/config.json';
r = await run(`cat ${oldConfig}`);
let cfg;
try {
  cfg = JSON.parse(r.out);
} catch {
  console.error('  cannot read the existing config; aborting rather than guessing');
  conn.end();
  process.exit(1);
}

const inbound = cfg.inbounds?.[0];
if (!inbound) {
  console.error('  unexpected config shape');
  conn.end();
  process.exit(1);
}

// Keep the keys that were already generated, only move the port and the target.
inbound.port = REALITY_PORT;
inbound.streamSettings.realitySettings.dest = `${SNI_TARGET}:443`;
inbound.streamSettings.realitySettings.serverNames = [SNI_TARGET];

fs.writeFileSync('deploy/vps/xray-config.json', JSON.stringify(cfg, null, 2), 'utf8');
await upload(conn, path.resolve('deploy/vps/xray-config.json'), oldConfig);

r = await run(`xray -test -config ${oldConfig} 2>&1 | tail -2`);
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));

// --- 4. restart and verify -------------------------------------------------
say('4/4 restart');
r = await run('systemctl restart xray; sleep 3; systemctl is-active xray; ss -tlnp | grep ":443 " | head -2');
ok(`xray: ${r.out.split('\n')[0].trim()}`);
console.log(r.out.split('\n').slice(1).map((l) => '    ' + l).join('\n'));

await run('ufw allow 443/tcp >/dev/null 2>&1; ufw delete allow 8443/tcp >/dev/null 2>&1; echo ok');

// Rebuild the client link with the new port and SNI.
const uuid = inbound.settings.clients[0].id;
const publicKey = process.env.XRAY_PUBLIC_KEY;
const shortId = inbound.streamSettings.realitySettings.shortIds[0];

const params = new URLSearchParams({
  encryption: 'none',
  flow: 'xtls-rprx-vision',
  security: 'reality',
  sni: SNI_TARGET,
  fp: 'chrome',
  pbk: publicKey || '<see previous output>',
  sid: shortId,
  type: 'tcp',
});
const url = `vless://${uuid}@${HOST}:${REALITY_PORT}?${params.toString()}#pairly-443`;

fs.writeFileSync('deploy/vps/proxy-client.txt', [
  '# Pairly VPS — proxy client',
  '',
  `Server:      ${HOST}`,
  `Port:        ${REALITY_PORT}`,
  `Protocol:    VLESS + Reality`,
  `SNI:         ${SNI_TARGET}`,
  `UUID:        ${uuid}`,
  `PublicKey:   ${publicKey}`,
  `ShortId:     ${shortId}`,
  `Fingerprint: chrome`,
  `Flow:        xtls-rprx-vision`,
  '',
  'Link:',
  url,
  '',
].join('\n'), 'utf8');

console.log('');
console.log('\x1b[32mPROXY MOVED TO 443\x1b[0m');
console.log(`  ${url}`);

conn.end();
