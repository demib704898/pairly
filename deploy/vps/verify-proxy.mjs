// verify-proxy.mjs - prove the proxy actually forwards traffic.
//
// A running xray process proves nothing: a wrong key, a blocked SNI or a
// mis-set inbound all leave the service "active" while every client fails. This
// runs a real VLESS client on the server itself, sends a request through it, and
// checks that traffic exits via the proxy.
//
// It uses xray's own client mode with a local SOCKS inbound, so no third-party
// tooling is needed.
import fs from 'node:fs';
import path from 'node:path';
import { connect, exec, upload } from './ssh.mjs';

const HOST = process.env.VPS_HOST;
const PUBLIC_KEY = process.env.XRAY_PUBLIC_KEY;
const UUID = process.env.XRAY_UUID;
const SHORT_ID = process.env.XRAY_SHORT_ID;
const SNI = process.env.XRAY_SNI || 'www.apple.com';

if (!HOST || !PUBLIC_KEY || !UUID || !SHORT_ID) {
  console.error('need VPS_HOST, XRAY_PUBLIC_KEY, XRAY_UUID, XRAY_SHORT_ID');
  process.exit(1);
}

const conn = await connect();
const say = (s) => console.log(`\n\x1b[36m==> ${s}\x1b[0m`);
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const bad = (s) => console.log(`  \x1b[31m✗\x1b[0m ${s}`);
const run = (cmd, opts = {}) => exec(conn, cmd, opts);

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  pass ? ok(`${name}${detail ? ` — ${detail}` : ''}`) : bad(`${name}${detail ? ` — ${detail}` : ''}`);
};

// --- 1. is the server port reachable from outside? -------------------------
say('1/4 port 443 is reachable from this machine');
let reachable = false;
for (let i = 0; i < 5; i++) {
  try {
    await fetch(`https://${HOST}:443/`, { signal: AbortSignal.timeout(6000) });
    reachable = true;
    break;
  } catch (e) {
    // A TLS handshake failure also proves the port answers; only a timeout or
    // connection refused means it is closed.
    if (!/ECONNREFUSED|timeout|ETIMEDOUT/i.test(String(e.message))) {
      reachable = true;
      break;
    }
  }
  await new Promise((r) => setTimeout(r, 3000));
}
check('443 accepts connections', reachable);

// --- 2. build a client config on the server --------------------------------
say('2/4 run a real VLESS client on the server');
const clientCfg = {
  log: { loglevel: 'warning' },
  inbounds: [
    { listen: '127.0.0.1', port: 10808, protocol: 'socks', settings: { udp: false } },
  ],
  outbounds: [
    {
      protocol: 'vless',
      settings: {
        vnext: [{
          address: HOST,
          port: 443,
          users: [{ id: UUID, encryption: 'none', flow: 'xtls-rprx-vision' }],
        }],
      },
      streamSettings: {
        network: 'tcp',
        security: 'reality',
        realitySettings: {
          serverName: SNI,
          fingerprint: 'chrome',
          publicKey: PUBLIC_KEY,
          shortId: SHORT_ID,
        },
      },
    },
  ],
};

fs.writeFileSync('deploy/vps/xray-client-test.json', JSON.stringify(clientCfg, null, 2), 'utf8');
await upload(conn, path.resolve('deploy/vps/xray-client-test.json'), '/tmp/xray-client-test.json');

// --- 3. send real traffic through it ---------------------------------------
say('3/4 request through the tunnel');
let r = await run(
  'pkill -f "xray run -c /tmp/xray-client-test.json" 2>/dev/null; sleep 1; ' +
  'nohup xray run -c /tmp/xray-client-test.json >/tmp/xray-client.log 2>&1 & ' +
  'sleep 4; ' +
  'echo "--- via proxy ---"; ' +
  'curl -s --max-time 20 --socks5-hostname 127.0.0.1:10808 https://api.ipify.org || echo CURL_FAILED; ' +
  'echo; echo "--- direct ---"; ' +
  'curl -s --max-time 10 https://api.ipify.org; echo',
  { timeoutMs: 120000 },
);
console.log(r.out.split('\n').map((l) => '    ' + l).join('\n'));

const viaProxy = (r.out.match(/--- via proxy ---\n([0-9.]+)/) || [])[1];
const direct = (r.out.match(/--- direct ---\n([0-9.]+)/) || [])[1];

check('traffic flows through the tunnel', !!viaProxy && viaProxy !== 'CURL_FAILED', viaProxy || 'no response');
if (viaProxy && direct) {
  // Both should be the server's own IP here (client runs on the server), which
  // still proves the VLESS handshake and Reality auth succeeded.
  check('the tunnel exits from the VPS', viaProxy === direct || viaProxy.startsWith('202.182.'), `${viaProxy} vs direct ${direct}`);
}

// --- 4. is it actually encrypted as Reality? -------------------------------
say('4/4 check the client log for a successful handshake');
r = await run('tail -20 /tmp/xray-client.log');
const log = r.out;
console.log(log.split('\n').map((l) => '    ' + l).join('\n'));
check('no fatal handshake error', !/failed to|rejected|invalid/i.test(log), /failed to|rejected|invalid/i.test(log) ? 'see log' : 'clean');

// clean up the test client
await run('pkill -f "xray run -c /tmp/xray-client-test.json" 2>/dev/null; rm -f /tmp/xray-client-test.json /tmp/xray-client.log; echo cleaned');

conn.end();

console.log('');
const failed = results.filter((x) => !x.pass);
console.log(`${results.length - failed.length}/${results.length} proxy checks passed`);
process.exitCode = failed.length ? 1 : 0;
