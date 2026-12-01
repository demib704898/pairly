// demo-partner.mjs - simulate the partner's phone end to end:
// register in Shanghai, join with the real invite code, push a moving
// location trail, and keep updating live_state so the user's phone shows
// a live partner marker.
//
// Usage: node deploy/vps/demo-partner.mjs <serverUrl> <inviteCode> [durationSec]
const BASE = (process.argv[2] || 'http://202.182.117.125:8787').replace(/\/+$/, '');
const CODE = process.argv[3] || '8MGP7X';
const DURATION = Number(process.argv[4] || 600); // 10 minutes of motion

const J = async (method, path, body, token) => {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json };
};

const ts = Date.now();
const email = `xiaoyu-${ts}@pairly-demo.local`;
const PASSWORD = 'demo-partner-2026';

// 1. register
const reg = await J('POST', '/api/auth/register', {
  email, password: PASSWORD, display_name: '小雨',
});
if (reg.status !== 201) {
  console.error('register failed:', reg.status, JSON.stringify(reg.json));
  process.exit(1);
}
const token = reg.json.token;
console.log(`registered 小雨 (${email})`);

// 2. join with the user's real invite code
const join = await J('POST', '/api/pair/join', { code: CODE }, token);
console.log('join:', join.status, join.json?.partner ? `paired with ${join.json.partner.display_name}` : JSON.stringify(join.json));
if (join.status !== 201 && join.status !== 200) process.exit(1);

// 3. push a moving trail around Shanghai: start near People's Square,
//    drift east along Nanjing Road so the marker visibly moves.
const CENTER = { lat: 31.2323, lng: 121.4691 }; // People's Square, Shanghai
const STEPS = 40;

let step = 0;
async function pushOnce() {
  // a slow walk: ~150 m per step east-north-east, looping gently
  const t = step / STEPS;
  const lat = CENTER.lat + 0.0009 * Math.sin(t * Math.PI * 2);
  const lng = CENTER.lng + 0.0022 * t;
  step = (step + 1) % STEPS;
  const now = Date.now();

  const push = await J('POST', '/api/locations', {
    state: {
      lat, lng, accuracy: 12,
      battery: 76, charging: false,
      net_type: 'wifi', net_ssid: 'XiaoYu-Home',
      app_state: 'background', ts: now,
      device_model: 'iPhone 15', device_os: 'iOS 26.5',
      asleep: false,
    },
    points: [{ lat, lng, accuracy: 12, ts: now }],
  }, token);
  return push.status;
}

const first = await pushOnce();
console.log('first location push:', first);
if (first !== 202 && first !== 200) process.exit(1);

// 4. keep the trail moving for the demo duration
const startedAt = Date.now();
const timer = setInterval(async () => {
  if ((Date.now() - startedAt) / 1000 > DURATION) {
    clearInterval(timer);
    console.log('demo trail finished');
    return;
  }
  const s = await pushOnce();
  process.stdout.write(`  push ${s} @ ${new Date().toLocaleTimeString('zh-CN')}\r`);
}, 5000);
console.log(`streaming a walking trail in Shanghai for ${DURATION}s (every 5s) — Ctrl+C to stop`);
