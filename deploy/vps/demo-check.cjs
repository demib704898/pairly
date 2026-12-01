const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/var/lib/pairly/pairly.db");

console.log("=== users ===");
for (const u of db.prepare("SELECT id,email,display_name FROM users").all()) console.log("  ", JSON.stringify(u));
console.log("pairs:", JSON.stringify(db.prepare("SELECT * FROM pairs").all()));
console.log("=== live_state ===");
try {
  for (const r of db.prepare("SELECT * FROM live_state").all()) console.log("  ", JSON.stringify(r));
} catch (e) { console.log("  err:", e.message); }
console.log("=== recent location_points ===");
try {
  for (const r of db.prepare("SELECT user_id,lat,lng,ts FROM location_points ORDER BY ts DESC LIMIT 5").all()) console.log("  ", JSON.stringify(r));
} catch (e) { console.log("  err:", e.message); }
console.log("=== invites ===");
for (const r of db.prepare("SELECT code,used_at,used_by FROM invites").all()) console.log("  ", JSON.stringify(r));
