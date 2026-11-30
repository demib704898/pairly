// Pairly - zero-dependency SQLite schema bootstrap.
'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA_VERSION = 3;

const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  avatar        TEXT,
  pass_hash     TEXT NOT NULL,   -- scrypt: salt$hash
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash    TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  device        TEXT
);

CREATE TABLE IF NOT EXISTS pairs (
  id            TEXT PRIMARY KEY,
  a_user        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b_user        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',  -- active | paused | unpaired
  paused_by     TEXT,
  UNIQUE(a_user, b_user)
);
CREATE INDEX IF NOT EXISTS idx_pairs_a ON pairs(a_user, status);
CREATE INDEX IF NOT EXISTS idx_pairs_b ON pairs(b_user, status);

CREATE TABLE IF NOT EXISTS invites (
  code          TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  used_at       INTEGER,
  used_by       TEXT
);

-- one row per user: what the partner is allowed to see
CREATE TABLE IF NOT EXISTS consents (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  share_location INTEGER NOT NULL DEFAULT 1,
  share_battery  INTEGER NOT NULL DEFAULT 1,
  share_network  INTEGER NOT NULL DEFAULT 1,
  share_screen   INTEGER NOT NULL DEFAULT 0,
  share_sleep    INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

-- latest known device state per user (single row, overwritten)
CREATE TABLE IF NOT EXISTS live_state (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat           REAL,
  lng           REAL,
  accuracy      REAL,
  speed         REAL,
  heading       REAL,
  battery       REAL,
  charging      INTEGER,
  net_type      TEXT,
  net_ssid      TEXT,
  app_state     TEXT,           -- foreground | background | offline
  screen_minutes INTEGER,
  unlocks       INTEGER,
  last_unlock_at INTEGER,
  device_model  TEXT,           -- e.g. "iPhone 14"
  device_os     TEXT,
  in_call       INTEGER,        -- 1 while a call is in progress
  call_started_at INTEGER,
  activity      TEXT,           -- still | walking | running | cycling | driving
  asleep        INTEGER,        -- inferred from long idle + darkness + no unlocks
  ts            INTEGER
);

CREATE TABLE IF NOT EXISTS location_points (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat           REAL NOT NULL,
  lng           REAL NOT NULL,
  accuracy      REAL,
  speed         REAL,
  battery       REAL,
  charging      INTEGER,
  net_type      TEXT,
  app_state     TEXT,
  ts            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pts_user_ts ON location_points(user_id, ts);

CREATE TABLE IF NOT EXISTS places (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat           REAL NOT NULL,
  lng           REAL NOT NULL,
  label         TEXT,
  enter_at      INTEGER NOT NULL,
  exit_at       INTEGER,
  seconds       INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, enter_at)
);
CREATE INDEX IF NOT EXISTS idx_places_user ON places(user_id, enter_at);

CREATE TABLE IF NOT EXISTS events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  text          TEXT NOT NULL,
  icon          TEXT,
  payload       TEXT,
  ts            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_user_ts ON events(user_id, ts);

CREATE TABLE IF NOT EXISTS geofences (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  watch_user    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label         TEXT NOT NULL,
  lat           REAL NOT NULL,
  lng           REAL NOT NULL,
  radius        REAL NOT NULL,
  notify_in     INTEGER NOT NULL DEFAULT 1,
  notify_out    INTEGER NOT NULL DEFAULT 1,
  inside        INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id            TEXT PRIMARY KEY,
  from_user     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat           REAL,
  lng           REAL,
  message       TEXT,
  created_at    INTEGER NOT NULL,
  ack_at        INTEGER
);

CREATE TABLE IF NOT EXISTS entitlements (
  pair_id       TEXT PRIMARY KEY REFERENCES pairs(id) ON DELETE CASCADE,
  plan          TEXT NOT NULL DEFAULT 'trial',  -- trial | monthly | quarterly | yearly | none
  started_at    INTEGER NOT NULL,
  expire_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS device_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day           TEXT NOT NULL,             -- YYYY-MM-DD (local)
  screen_minutes INTEGER NOT NULL DEFAULT 0,
  unlocks       INTEGER NOT NULL DEFAULT 0,
  top_apps      TEXT,
  net_log       TEXT,
  updated_at    INTEGER NOT NULL,
  UNIQUE(user_id, day)
);

CREATE TABLE IF NOT EXISTS meta (
  key           TEXT PRIMARY KEY,
  value         TEXT
);
`;

function open(dbFile) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec(DDL);
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('schema_version', String(SCHEMA_VERSION));
  return db;
}

module.exports = { open, SCHEMA_VERSION };
