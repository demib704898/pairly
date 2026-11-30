// reset-demo.mjs - remove the throwaway accounts left by test runs.
//
// Testing created dozens of pair-check-*/dbg-*/fresh-* accounts. They share the
// database with the real ones, so clear them without touching a real user.
//
// Usage:
//   node scripts/reset-demo.mjs --list              show what would be deleted
//   node scripts/reset-demo.mjs --yes               delete test accounts
//   node scripts/reset-demo.mjs --yes --keep-real   keep demo-a/demo-b, delete rest
//   node scripts/reset-demo.mjs --yes --all         delete everything (fresh start)
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';

const dbPath = path.resolve(process.env.PAIRLY_DB || 'server/data/pairly.db');
if (!fs.existsSync(dbPath)) {
  console.error(`no database at ${dbPath}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const listOnly = args.includes('--list') || !args.includes('--yes');
const wipeAll = args.includes('--all');
const keepDemo = args.includes('--keep-real');

// Patterns produced by the automated checks; none of these are real users.
const TEST_PATTERNS = [
  /^pair-check-\d+@/i,
  /^pair-partner-\d+@/i,
  /^fresh-\d+@/i,
  /^dbg-\d+@/i,
  /^inv-\d+@/i,
];

const DEMO = ['demo-a@pairly.local', 'demo-b@pairly.local'];

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON');

const users = db.prepare('SELECT id, email, display_name FROM users ORDER BY created_at').all();

// Only ever delete things we can prove are test artefacts. A user's real account
// must never be collateral damage, so the match is a whitelist of patterns.
const isTest = (email) => TEST_PATTERNS.some((rx) => rx.test(email));

const doomed = users.filter((u) => {
  if (wipeAll) return true;           // explicit opt-in only
  if (DEMO.includes(u.email)) return false; // the seeded pair is always spared
  return isTest(u.email);
});

const keep = users.filter((u) => !doomed.includes(u));

console.log(`database: ${dbPath}`);
console.log(`users: ${users.length} total, ${keep.length} to keep, ${doomed.length} to delete`);
console.log();

if (keep.length) {
  console.log('keeping:');
  for (const u of keep) console.log(`  ${u.email}  (${u.display_name})`);
  console.log();
}

if (doomed.length) {
  console.log('deleting:');
  for (const u of doomed) console.log(`  ${u.email}  (${u.display_name})`);
  console.log();
}

if (listOnly) {
  console.log('dry run — re-run with --yes to delete');
  process.exit(0);
}

let removed = 0;
db.exec('BEGIN');
try {
  const del = db.prepare('DELETE FROM users WHERE id = ?');
  for (const u of doomed) {
    del.run(u.id); // sessions/pairs/points/events cascade
    removed++;
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  console.error('failed:', e.message);
  process.exit(1);
}

// Pairs whose users are gone should not linger as 'active'.
const orphans = db.prepare(`DELETE FROM pairs WHERE a_user NOT IN (SELECT id FROM users)
                              OR b_user NOT IN (SELECT id FROM users)`).run();

console.log(`deleted ${removed} user(s), ${orphans.changes} orphaned pair(s)`);
console.log(`remaining users: ${db.prepare('SELECT COUNT(*) c FROM users').get().c}`);
