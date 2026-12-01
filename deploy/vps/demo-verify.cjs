// demo-verify.cjs - check the server state exactly as the user's phone will
// see it: pairing done, partner live state present, points accumulating.
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/var/lib/pairly/pairly.db");

console.log("pairs:", JSON.stringify(db.prepare("SELECT id,status FROM pairs").all()));
console.log("=== live_state (partner view) ===");
for (const r of db.prepare("SELECT * FROM live_state").all()) console.log("  ", JSON.stringify(r));
const pts = db.prepare("SELECT COUNT(*) c FROM location_points").get().c;
console.log("location_points total:", pts);
const latest = db.prepare("SELECT lat,lng,ts FROM location_points ORDER BY ts DESC LIMIT 3").all();
for (const r of latest) console.log("  latest:", JSON.stringify(r));
