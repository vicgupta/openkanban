#!/usr/bin/env node
// OpenKanban — Node server with email/password accounts and one SQLite file per user.
// Runtime dependencies: none (Node 22.5+ built-ins: http, node:sqlite, crypto).
// Tailwind CSS is compiled ahead of time into public/styles.css.
//
// Storage layout:
//   data/app.sqlite            central auth database (users, sessions, rate limits, meta)
//   data/users/<userId>.sqlite one dedicated SQLite file per user for their boards

import http from 'node:http';
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, stat, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openAuthDatabase, adaptSqlite, openUserDatabase, userDbPath } from './db.mjs';
import {
  BoardError, readBoard, createProject, createLabel, createGroup, createTask, updateTask,
  archiveTask, deleteTask, createStarterWorkspace, importProjects, createLane, updateLane,
  deleteLane, processDueReminders, updateTasksGroup,
  archiveProject, deleteProject, updateProject, updateLabel, deleteLabel, updateGroup, deleteGroup,
} from './board.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SEED_DIR = path.join(__dirname, 'seed');

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'app.sqlite');
const USERS_DIR = process.env.USERS_DIR || path.join(path.dirname(DB_PATH), 'users');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Who gets the Kanesy seed when the first account is created: 'kanesy' (default) or 'starter'.
const SEED_FIRST_USER = process.env.SEED_FIRST_USER === 'starter' ? 'starter' : 'kanesy';
const COOKIE_NAME = 'ok_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 128 * 1024;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ------------------------------------------------------------------ */
/* Central auth database + seed                                       */
/* ------------------------------------------------------------------ */

const db = openAuthDatabase(DB_PATH);
const auth = adaptSqlite(db);

let kanesySeed = null;
try {
  kanesySeed = JSON.parse(await readFile(path.join(SEED_DIR, 'kanesy.json'), 'utf8'));
} catch {
  kanesySeed = null;
}

function withUserDb(userId, fn) {
  const { db: userDb, adapter } = openUserDatabase(USERS_DIR, userId);
  try {
    return fn(adapter);
  } catch (err) {
    if (err instanceof BoardError) throw new HttpError(err.status, err.message);
    throw err;
  } finally {
    userDb.close();
  }
}

/* ------------------------------------------------------------------ */
/* Password hashing                                                   */
/* ------------------------------------------------------------------ */

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(password, salt, expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Used to keep login timing similar when an email does not exist.
const DUMMY_HASH = await hashPassword(randomBytes(24).toString('hex'));

/* ------------------------------------------------------------------ */
/* Sessions + cookies                                                 */
/* ------------------------------------------------------------------ */

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

function isSecureRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  if (process.env.COOKIE_SECURE === '1') return true;
  return TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function sessionCookie(token, maxAgeSeconds, secure) {
  const parts = [`${COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function startSession(userId, req, res) {
  const token = randomBytes(32).toString('base64url');
  const id = hashToken(token);
  const now = Date.now();
  auth.run('DELETE FROM session WHERE expires_at <= ?', [now]);
  auth.run('INSERT INTO session (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)', [
    id, userId, now, now + SESSION_TTL_MS, String(req.headers['user-agent'] || '').slice(0, 200),
  ]);
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), isSecureRequest(req)));
}

function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', sessionCookie('', 0, isSecureRequest(req)));
}

function getAuth(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[COOKIE_NAME];
  if (!token || token.length > 200) return null;
  const row = auth.get(`
    SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.name, u.created_at
    FROM session s JOIN user u ON u.id = s.user_id WHERE s.id = ?
  `, [hashToken(token)]);
  if (!row || row.expires_at <= Date.now()) return null;
  return {
    sessionId: row.session_id,
    user: { id: row.id, email: row.email, name: row.name || '', createdAt: row.created_at },
  };
}

function requireUser(req) {
  if (!req.auth) throw new HttpError(401, 'Please sign in to continue.');
  return req.auth.user;
}

function requireSession(req) {
  const user = requireUser(req);
  if (req.auth && req.auth.authType === 'api_key') {
    throw new HttpError(403, 'API key management requires a signed-in session.');
  }
  return user;
}

/* ------------------------------------------------------------------ */
/* API keys (stored hashed; sent as Authorization: Bearer or X-API-Key) */
/* ------------------------------------------------------------------ */

function extractApiKey(req) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) throw new HttpError(401, 'Invalid Authorization header. Use: Authorization: Bearer <key>.');
    return match[1].trim();
  }
  return String(req.headers['x-api-key'] || '').trim() || null;
}

function getApiKeyAuth(key) {
  if (!key || key.length > 200) throw new HttpError(401, 'Invalid or revoked API key.');
  const row = auth.get(`
    SELECT k.id AS key_id, k.last_used_at, u.id, u.email, u.name, u.created_at
    FROM api_key k JOIN user u ON u.id = k.user_id WHERE k.key_hash = ?
  `, [hashToken(key)]);
  if (!row) throw new HttpError(401, 'Invalid or revoked API key.');
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 5 * 60 * 1000) {
    auth.run('UPDATE api_key SET last_used_at = ? WHERE id = ?', [now, row.key_id]);
  }
  return {
    authType: 'api_key',
    keyId: row.key_id,
    sessionId: null,
    user: { id: row.id, email: row.email, name: row.name || '', createdAt: row.created_at },
  };
}

function authenticate(req) {
  const key = extractApiKey(req);
  if (key) return getApiKeyAuth(key);
  const sessionAuth = getAuth(req);
  if (sessionAuth) sessionAuth.authType = 'session';
  return sessionAuth;
}

function cleanKeyName(value) {
  if (value === undefined || value === null) return 'API key';
  if (typeof value !== 'string') throw new HttpError(400, 'Key name must be text.');
  const trimmed = value.trim();
  if (trimmed.length > 60) throw new HttpError(400, 'Key name must be 60 characters or fewer.');
  const name = trimmed.replace(/\s+/g, ' ');
  return name || 'API key';
}

function handleListKeys(req, res) {
  const user = requireSession(req);
  const rows = auth.all('SELECT id, name, prefix, created_at, last_used_at FROM api_key WHERE user_id = ? ORDER BY created_at DESC', [user.id]);
  sendJson(res, 200, {
    keys: rows.map((k) => ({
      id: k.id, name: k.name, prefix: k.prefix, createdAt: k.created_at, lastUsedAt: k.last_used_at || null,
    })),
  });
}

async function handleCreateKey(req, res) {
  const user = requireSession(req);
  const body = await readJsonBody(req);
  const name = cleanKeyName(body.name);
  const count = auth.get('SELECT COUNT(*) AS c FROM api_key WHERE user_id = ?', [user.id])?.c || 0;
  if (count >= 20) throw new HttpError(400, 'You can have up to 20 API keys. Revoke one before creating another.');
  const secret = `ok_${randomBytes(32).toString('base64url')}`;
  const id = randomUUID();
  const now = Date.now();
  const prefix = secret.slice(0, 10);
  auth.run('INSERT INTO api_key (id, user_id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    id, user.id, name, prefix, hashToken(secret), now,
  ]);
  sendJson(res, 201, { key: { id, name, prefix, createdAt: now, lastUsedAt: null }, secret });
}

function handleDeleteKey(req, res) {
  const user = requireSession(req);
  const result = auth.run('DELETE FROM api_key WHERE id = ? AND user_id = ?', [String(req.params.id), user.id]);
  if (!result.changes) throw new HttpError(404, 'API key not found.');
  sendJson(res, 200, { ok: true });
}

function actorName(user) {
  return (user.name || user.email || 'web').slice(0, 60);
}

/* ------------------------------------------------------------------ */
/* Rate limiting (in-memory)                                          */
/* ------------------------------------------------------------------ */

const buckets = new Map();

function clientIp(req) {
  if (TRUST_PROXY) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.', { retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) });
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size > 50000) buckets.clear();
}, 5 * 60 * 1000).unref();

/* ------------------------------------------------------------------ */
/* Request helpers                                                    */
/* ------------------------------------------------------------------ */

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let finished = false;
    req.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finished = true;
        reject(new HttpError(413, 'Request is too large.'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (finished) return;
      finished = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'Request body must be a JSON object.'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', (err) => {
      if (!finished) {
        finished = true;
        reject(err);
      }
    });
  });
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'Invalid request origin.');
  }
  const allowed = new Set([req.headers.host]);
  for (const extra of String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      allowed.add(new URL(extra).host);
    } catch {
      allowed.add(extra);
    }
  }
  if (!allowed.has(originHost)) throw new HttpError(403, 'Cross-origin request blocked.');
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/* ------------------------------------------------------------------ */
/* Auth validation + handlers                                         */
/* ------------------------------------------------------------------ */

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function validateEmail(email) {
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
}

function cleanAccountName(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Name must be text.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length > 80) throw new HttpError(400, 'Name must be 80 characters or fewer.');
  return name;
}

function createWorkspaceForUser(userId, firstUser) {
  withUserDb(userId, (userDb) => {
    if (firstUser && SEED_FIRST_USER === 'kanesy' && kanesySeed && Array.isArray(kanesySeed.projects) && kanesySeed.projects.length) {
      try {
        importProjects(userDb, kanesySeed.projects, { actorFallback: 'OpenBoard import' });
        return;
      } catch (err) {
        console.error('Seed import failed, creating starter workspace instead:', err);
      }
    }
    createStarterWorkspace(userDb);
  });
}

async function handleSignup(req, res) {
  const body = await readJsonBody(req);
  rateLimit(`signup:${clientIp(req)}`, 20, 60 * 60 * 1000);

  const email = normalizeEmail(body.email);
  validateEmail(email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (password.length > 200) throw new HttpError(400, 'Password must be 200 characters or fewer.');
  const name = cleanAccountName(body.name);

  if (auth.get('SELECT id FROM user WHERE email = ?', [email])) {
    throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
  }

  const passwordHash = await hashPassword(password);
  const userId = randomUUID();
  const now = Date.now();

  let firstUser = false;
  try {
    firstUser = auth.transaction(() => {
      if (auth.get('SELECT id FROM user WHERE email = ?', [email])) {
        throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
      }
      auth.run('INSERT INTO user (id, email, name, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)', [userId, email, name, passwordHash, now, now]);
      const claim = auth.run("INSERT INTO meta (key, value) VALUES ('first_user', ?) ON CONFLICT(key) DO NOTHING", [userId]);
      return claim.changes === 1;
    });
  } catch (err) {
    if (/UNIQUE constraint failed: user\.email/i.test(String(err && err.message ? err.message : err))) {
      throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
    }
    throw err;
  }

  // Each user gets their own SQLite file: data/users/<userId>.sqlite
  createWorkspaceForUser(userId, firstUser);

  startSession(userId, req, res);
  sendJson(res, 201, { user: { id: userId, email, name, createdAt: now } });
}

async function handleLogin(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const ip = clientIp(req);

  rateLimit(`login-ip:${ip}`, 40, 15 * 60 * 1000);
  if (email) rateLimit(`login-email:${ip}:${email}`, 10, 15 * 60 * 1000);

  if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
  if (email.length > 254 || password.length > 200) throw new HttpError(401, 'Incorrect email or password.');

  const user = auth.get('SELECT * FROM user WHERE email = ?', [email]);
  const ok = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password.');

  buckets.delete(`login-email:${ip}:${email}`);
  const now = Date.now();
  auth.run('UPDATE user SET last_login_at = ? WHERE id = ?', [now, user.id]);
  startSession(user.id, req, res);
  sendJson(res, 200, { user: { id: user.id, email: user.email, name: user.name || '', createdAt: user.created_at } });
}

function handleLogout(req, res) {
  if (req.auth && req.auth.sessionId) {
    auth.run('DELETE FROM session WHERE id = ?', [req.auth.sessionId]);
  }
  clearSessionCookie(req, res);
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------------------------ */
/* Board handlers (each request opens the signed-in user's own file)  */
/* ------------------------------------------------------------------ */

async function handleCreateProject(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const project = withUserDb(user.id, (userDb) => createProject(userDb, body));
  sendJson(res, 201, { project });
}

async function handleUpdateProject(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => updateProject(userDb, req.params.id, body)));
}

function handleArchiveProject(req, res, archived) {
  const user = requireUser(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => archiveProject(userDb, req.params.id, archived)));
}

function handleDeleteProject(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => deleteProject(userDb, req.params.id)));
}

async function handleCreateLabel(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const label = withUserDb(user.id, (userDb) => createLabel(userDb, req.params.id, body));
  sendJson(res, 201, { label });
}

async function handleUpdateLabel(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => updateLabel(userDb, req.params.id, body)));
}

function handleDeleteLabel(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => deleteLabel(userDb, req.params.id, actorName(user))));
}

async function handleCreateGroup(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const groupRow = withUserDb(user.id, (userDb) => createGroup(userDb, req.params.id, body));
  sendJson(res, 201, { group: groupRow });
}

async function handleUpdateGroup(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => updateGroup(userDb, req.params.id, body)));
}

function handleDeleteGroup(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, withUserDb(user.id, (userDb) => deleteGroup(userDb, req.params.id, actorName(user))));
}

async function handleCreateLane(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const result = withUserDb(user.id, (userDb) => createLane(userDb, req.params.id, body));
  sendJson(res, 201, result);
}

async function handleUpdateLane(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const result = withUserDb(user.id, (userDb) => updateLane(userDb, req.params.id, body));
  sendJson(res, 200, result);
}

async function handleDeleteLane(req, res) {
  const user = requireUser(req);
  let body = {};
  try {
    body = await readJsonBody(req);
  } catch {
    body = {};
  }
  const result = withUserDb(user.id, (userDb) => deleteLane(userDb, req.params.id, body, actorName(user)));
  sendJson(res, 200, result);
}

async function handleCreateTask(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const result = withUserDb(user.id, (userDb) => createTask(userDb, req.params.id, body, actorName(user)));
  sendJson(res, 201, result);
}

async function handleBulkUpdateTasks(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const result = withUserDb(user.id, (userDb) => updateTasksGroup(userDb, req.params.id, body, actorName(user)));
  sendJson(res, 200, result);
}

async function handleUpdateTask(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const result = withUserDb(user.id, (userDb) => updateTask(userDb, req.params.id, body, actorName(user)));
  sendJson(res, 200, result);
}

function handleArchiveTask(req, res, archived) {
  const user = requireUser(req);
  const result = withUserDb(user.id, (userDb) => archiveTask(userDb, req.params.id, archived, actorName(user)));
  sendJson(res, 200, result);
}

function handleDeleteTask(req, res) {
  const user = requireUser(req);
  const result = withUserDb(user.id, (userDb) => deleteTask(userDb, req.params.id));
  sendJson(res, 200, result);
}

/* ------------------------------------------------------------------ */
/* Static files                                                       */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(req, res, pathname) {
  let rel = pathname;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'Bad path.');
  }
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden.');
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('Not a file');
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': body.length,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
}

/* ------------------------------------------------------------------ */
/* Security headers                                                   */
/* ------------------------------------------------------------------ */

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
].join('; ');

/* ------------------------------------------------------------------ */
/* Router                                                             */
/* ------------------------------------------------------------------ */

const TASK_ROUTE = /^\/api\/tasks\/([^/]+)(?:\/(archive|restore))?$/;
const PROJECT_CHILD_ROUTE = /^\/api\/projects\/([^/]+)\/(tasks|labels|groups|modules|lanes)$/;
const PROJECT_ROUTE = /^\/api\/projects\/([^/]+)(?:\/(archive|restore))?$/;
const API_KEY_ROUTE = /^\/api\/keys\/([^/]+)$/;
const LABEL_ROUTE = /^\/api\/labels\/([^/]+)$/;
const GROUP_ROUTE = /^\/api\/groups\/([^/]+)$/;
const LANE_ROUTE = /^\/api\/lanes\/([^/]+)$/;

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method !== 'GET' && method !== 'HEAD') checkOrigin(req);

  if (pathname === '/api/health' && method === 'GET') {
    sendJson(res, 200, { ok: true, time: Date.now() });
    return;
  }
  if (pathname === '/api/auth/me' && method === 'GET') {
    sendJson(res, 200, { user: req.auth ? req.auth.user : null });
    return;
  }
  if (pathname === '/api/auth/signup' && method === 'POST') {
    await handleSignup(req, res);
    return;
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    await handleLogin(req, res);
    return;
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    handleLogout(req, res);
    return;
  }
  if (pathname === '/api/keys' && method === 'GET') {
    handleListKeys(req, res);
    return;
  }
  if (pathname === '/api/keys' && method === 'POST') {
    await handleCreateKey(req, res);
    return;
  }
  let keyMatch = pathname.match(API_KEY_ROUTE);
  if (keyMatch && method === 'DELETE') {
    req.params = { id: keyMatch[1] };
    handleDeleteKey(req, res);
    return;
  }
  if (pathname === '/api/board' && method === 'GET') {
    const user = requireUser(req);
    sendJson(res, 200, withUserDb(user.id, (userDb) => readBoard(userDb)));
    return;
  }
  if (pathname === '/api/projects' && method === 'POST') {
    await handleCreateProject(req, res);
    return;
  }

  let match = pathname.match(PROJECT_CHILD_ROUTE);
  if (match) {
    req.params = { id: match[1] };
    if (match[2] === 'tasks' && method === 'POST') {
      await handleCreateTask(req, res);
      return;
    }
    if (match[2] === 'tasks' && method === 'PATCH') {
      await handleBulkUpdateTasks(req, res);
      return;
    }
    if (match[2] === 'labels' && method === 'POST') {
      await handleCreateLabel(req, res);
      return;
    }
    if ((match[2] === 'groups' || match[2] === 'modules') && method === 'POST') {
      await handleCreateGroup(req, res);
      return;
    }
    if (match[2] === 'lanes' && method === 'POST') {
      await handleCreateLane(req, res);
      return;
    }
  }

  const projectMatch = pathname.match(PROJECT_ROUTE);
  if (projectMatch) {
    req.params = { id: projectMatch[1] };
    if (!projectMatch[2] && method === 'PATCH') {
      await handleUpdateProject(req, res);
      return;
    }
    if (!projectMatch[2] && method === 'DELETE') {
      handleDeleteProject(req, res);
      return;
    }
    if (projectMatch[2] && method === 'POST') {
      handleArchiveProject(req, res, projectMatch[2] === 'archive');
      return;
    }
  }

  const labelMatch = pathname.match(LABEL_ROUTE);
  if (labelMatch) {
    req.params = { id: labelMatch[1] };
    if (method === 'PATCH') {
      await handleUpdateLabel(req, res);
      return;
    }
    if (method === 'DELETE') {
      handleDeleteLabel(req, res);
      return;
    }
  }

  const groupMatch = pathname.match(GROUP_ROUTE);
  if (groupMatch) {
    req.params = { id: groupMatch[1] };
    if (method === 'PATCH') {
      await handleUpdateGroup(req, res);
      return;
    }
    if (method === 'DELETE') {
      handleDeleteGroup(req, res);
      return;
    }
  }

  const laneMatch = pathname.match(LANE_ROUTE);
  if (laneMatch) {
    req.params = { id: laneMatch[1] };
    if (method === 'PATCH') {
      await handleUpdateLane(req, res);
      return;
    }
    if (method === 'DELETE') {
      await handleDeleteLane(req, res);
      return;
    }
  }

  match = pathname.match(TASK_ROUTE);
  if (match) {
    req.params = { id: match[1] };
    if (!match[2] && method === 'PATCH') {
      await handleUpdateTask(req, res);
      return;
    }
    if (!match[2] && method === 'DELETE') {
      handleDeleteTask(req, res);
      return;
    }
    if (match[2] === 'archive' && method === 'POST') {
      handleArchiveTask(req, res, true);
      return;
    }
    if (match[2] === 'restore' && method === 'POST') {
      handleArchiveTask(req, res, false);
      return;
    }
  }

  throw new HttpError(404, 'Not found.');
}

const server = http.createServer(async (req, res) => {
  const secure = isSecureRequest(req);
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      req.auth = authenticate(req);
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'Method not allowed.');
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(302, { Location: '/favicon.svg' });
      res.end();
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof HttpError) {
      const headers = {};
      if (err.extra && err.extra.retryAfter) headers['Retry-After'] = String(err.extra.retryAfter);
      if (url.pathname.startsWith('/api/')) {
        sendJson(res, err.status, { error: err.message }, headers);
      } else {
        const text = err.status === 404 ? 'Not found.' : err.message;
        res.writeHead(err.status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
        res.end(text);
      }
      return;
    }
    console.error('Unhandled error:', err);
    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 500, { error: 'Something went wrong on the server. Please try again.' });
    } else {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try another: PORT=${PORT + 1} node server.mjs`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

/* ------------------------------------------------------------------ */
/* Due-date reminder job (runs in-process every minute)               */
/* ------------------------------------------------------------------ */

const APP_BASE_URL = process.env.APP_BASE_URL || `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`;
const REMINDER_INTERVAL_MS = Math.max(1000, Number(process.env.REMINDER_INTERVAL_MS || 60000));
let reminderTimer = null;
let reminderJobRunning = false;

async function sendReminderEmail(message) {
  if (process.env.MAIL_OUTBOX_FILE) {
    await appendFile(process.env.MAIL_OUTBOX_FILE, `${JSON.stringify({ ...message, at: Date.now() })}\n`);
    return { ok: true, provider: 'outbox' };
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[reminder] no mail transport configured; skipped email to ${message.to}: ${message.subject}`);
    return { skipped: true };
  }
  const from = process.env.REMINDER_FROM || 'OpenKanban <onboarding@resend.dev>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
  });
  if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
  return { ok: true, provider: 'resend' };
}

async function runReminderJob(now = Date.now()) {
  if (reminderJobRunning) return;
  reminderJobRunning = true;
  try {
    const users = auth.all('SELECT id, email FROM user', []);
    let totals = { checked: 0, sent: 0, skipped: 0, failed: 0 };
    for (const user of users) {
      const file = userDbPath(USERS_DIR, user.id);
      if (!existsSync(file)) continue;
      const { db: userDb, adapter } = openUserDatabase(USERS_DIR, user.id);
      try {
        const result = await processDueReminders(adapter, { now, to: user.email, sendEmail: sendReminderEmail, appUrl: APP_BASE_URL, log: console });
        totals.checked += result.checked;
        totals.sent += result.sent;
        totals.skipped += result.skipped;
        totals.failed += result.failed;
      } finally {
        userDb.close();
      }
    }
    if (totals.sent > 0 || totals.failed > 0) {
      console.log(`[reminder] checked ${totals.checked}, sent ${totals.sent}, skipped ${totals.skipped}, failed ${totals.failed}`);
    }
    return totals;
  } finally {
    reminderJobRunning = false;
  }
}

function startReminderScheduler() {
  if (process.env.REMINDERS === '0') return;
  reminderTimer = setInterval(() => {
    runReminderJob().catch((err) => console.error('[reminder] job error:', err));
  }, REMINDER_INTERVAL_MS);
  reminderTimer.unref?.();
  setTimeout(() => {
    runReminderJob().catch((err) => console.error('[reminder] job error:', err));
  }, 1500).unref?.();
}

server.listen(PORT, HOST, () => {
  console.log(`OpenKanban listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Auth database: ${DB_PATH}`);
  console.log(`Per-user databases: ${USERS_DIR}`);
  console.log(`Bind address: ${HOST} | Trust proxy: ${TRUST_PROXY ? 'yes' : 'no'} | First-account seed: ${SEED_FIRST_USER}`);
  if (process.env.REMINDERS !== '0') {
    console.log(`Reminders: every ${Math.round(REMINDER_INTERVAL_MS / 1000)}s${process.env.RESEND_API_KEY ? ' via Resend' : process.env.MAIL_OUTBOX_FILE ? ' via outbox file' : ' (no mail transport configured)'}`);
  }
  startReminderScheduler();
});

function shutdown() {
  if (reminderTimer) clearInterval(reminderTimer);
  server.close(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
