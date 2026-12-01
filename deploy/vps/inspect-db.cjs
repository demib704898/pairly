const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/var/lib/pairly/pairly.db");

console.log("users:");
for (const u of db.prepare("SELECT id,email,display_name,created_at FROM users").all()) {
  console.log("  ", JSON.stringify(u));
}
console.log("pairs:", db.prepare("SELECT COUNT(*) c FROM pairs").get().c);
for (const table of ["invites", "pair_invites", "invite_codes"]) {
  try {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid DESC LIMIT 3`).all();
    console.log(`${table}:`, JSON.stringify(rows));
    break;
  } catch (e) {
    console.log(`${table}: not present`);
  }
}
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log("tables:", tables.map((t) => t.name).join(", "));
