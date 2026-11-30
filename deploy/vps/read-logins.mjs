// read-logins.mjs - list the hosts that have saved credentials in the browser.
//
// Used only to find out whether a Vultr session exists before doing anything
// invasive (like closing the user's browser). It never prints passwords.
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.argv[2];
if (!dbPath) {
  console.error('usage: node read-logins.mjs <Login Data db>');
  process.exit(1);
}

try {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare('SELECT origin_url, username_value FROM logins').all();
  console.log(`saved logins: ${rows.length}`);

  const hosts = new Map();
  for (const r of rows) {
    let host = '';
    try { host = new URL(r.origin_url).hostname; } catch { host = r.origin_url; }
    if (!hosts.has(host)) hosts.set(host, []);
    hosts.get(host).push(r.username_value || '(no username)');
  }

  for (const [host, users] of hosts) {
    const flag = /vultr/i.test(host) ? '  <-- VULTR' : '';
    console.log(`  ${host}: ${users.length} entr${users.length === 1 ? 'y' : 'ies'}${flag}`);
    if (/vultr/i.test(host)) {
      for (const u of users) console.log(`      username: ${u}`);
    }
  }
} catch (e) {
  console.error('cannot read the login database:', e.message);
  process.exit(1);
}
