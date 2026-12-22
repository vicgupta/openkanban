// Node storage for OpenKanban:
//   - one central auth database (users, sessions, rate limits, meta)
//   - one separate SQLite file per user for their boards: <usersDir>/<userId>.sqlite
//
// Uses Node's built-in node:sqlite (Node 22.5+). Board operations live in board.mjs.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureBoardSchema } from './board.mjs';

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS session_by_user ON session(user_id);
CREATE INDEX IF NOT EXISTS session_by_expiry ON session(expires_at);

CREATE TABLE IF NOT EXISTS rate_limit (
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limit_by_key ON rate_limit(key, at);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_key (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS api_key_by_user ON api_key(user_id);
`;

export function openAuthDatabase(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(AUTH_SCHEMA);
  return db;
}

// Wrap a synchronous node:sqlite DatabaseSync in the small adapter board.mjs expects.
export function adaptSqlite(db) {
  return {
    all(sql, params = []) {
      return db.prepare(sql).all(...params);
    },
    get(sql, params = []) {
      return db.prepare(sql).get(...params) ?? null;
    },
    run(sql, params = []) {
      const result = db.prepare(sql).run(...params);
      return { changes: Number(result.changes || 0) };
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* ignore rollback failures */
        }
        throw err;
      }
    },
  };
}

export function userDbPath(usersDir, userId) {
  const id = String(userId || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('Invalid user id for a user database file.');
  return path.join(usersDir, `${id}.sqlite`);
}

const initializedFiles = new Set();

// Open (or create) the dedicated SQLite database file for one user.
// Returns { db, adapter, file }. Caller must close `db` when done.
export function openUserDatabase(usersDir, userId) {
  mkdirSync(usersDir, { recursive: true });
  const file = userDbPath(usersDir, userId);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  const adapter = adaptSqlite(db);
  if (!initializedFiles.has(file)) {
    ensureBoardSchema(adapter);
    initializedFiles.add(file);
  }
  return { db, adapter, file };
}
