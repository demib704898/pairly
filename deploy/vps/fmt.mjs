import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const src = process.argv[2];
const tmp = path.join(os.tmpdir(), "fmt-" + Date.now() + ".db");
fs.copyFileSync(src, tmp);
const db = new DatabaseSync(tmp);
const rows = db.prepare("SELECT origin_url, username_value, password_value FROM logins").all();
for (const r of rows) {
  if (!/vultr/i.test(r.origin_url)) continue;
  const b = Buffer.from(r.password_value || []);
  const prefix = b.length >= 3 ? b.subarray(0,3).toString("ascii") : "(short)";
  console.log(`${r.origin_url}  user=${r.username_value}  len=${b.length}  prefix=${JSON.stringify(prefix)}  head=${b.subarray(0,10).toString("hex")}`);
}
fs.rmSync(tmp, {force:true});
