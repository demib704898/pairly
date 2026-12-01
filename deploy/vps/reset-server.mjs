// reset-server.mjs - remove the automated-test accounts from the deployed
// server, leaving a clean database for the real users.
//
// Only accounts matching the test name patterns are touched. If the server has
// real registrations, they survive.
//
// Usage: node deploy/vps/reset-server.mjs
import fs from 'node:fs';
import path from 'node:path';
import { connect, exec, upload } from './ssh.mjs';

const HOST = process.env.VPS_HOST;
if (!HOST) {
  console.error('VPS_HOST required');
  process.exit(1);
}

const conn = await connect();
const run = (cmd) => exec(conn, cmd);

const script = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/var/lib/pairly/pairly.db");
const users = db.prepare("SELECT id, email FROM users").all();
const rx = /^(alice|bob|pair-check|pair-partner|fresh|dbg|inv)-\\d+@|^\\d+-/i;
const doomed = users.filter((u) => rx.test(u.email));
const keep = users.filter((u) => !rx.test(u.email));
console.log("before: " + users.length + " users");
let removed = 0;
const del = db.prepare("DELETE FROM users WHERE id = ?");
for (const u of doomed) { del.run(u.id); removed++; }
const orphans = db.prepare("DELETE FROM pairs WHERE a_user NOT IN (SELECT id FROM users) OR b_user NOT IN (SELECT id FROM users)").run();
console.log("removed: " + removed + ", orphaned pairs: " + orphans.changes);
console.log("after: " + db.prepare("SELECT COUNT(*) c FROM users").get().c + " users");
for (const u of keep) console.log("  kept: " + u.email);
`;

fs.writeFileSync('deploy/vps/reset-inline.cjs', script, 'utf8');
await upload(conn, path.resolve('deploy/vps/reset-inline.cjs'), '/tmp/reset-inline.cjs');

let r = await run('node /tmp/reset-inline.cjs; rm -f /tmp/reset-inline.cjs');
console.log(r.out.trim());
if (r.err.trim()) console.error(r.err.trim().slice(0, 300));

// Restart so every session/token is invalidated alongside the data.
r = await run('systemctl restart pairly; sleep 3; curl -s http://127.0.0.1:8787/healthz');
console.log('');
console.log('server after restart:', r.out.trim());

conn.end();
