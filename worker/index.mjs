// OpenKanban — Cloudflare Workers entry point.
//
// Storage model:
//   - Central D1 database (binding DB): accounts, sessions, rate limits, first-user claim.
//   - One SQLite-backed Durable Object per user (binding USER_BOARD, class UserBoard):
//     each user's projects, lanes, labels, modules, tasks, and history live in that
//     object's own embedded SQLite database. The shared board engine is ../board.mjs.
//
// Static files are served from the ASSETS binding (public/); API lives under /api/*.

import { DurableObject } from 'cloudflare:workers';
import seedFile from '../seed/kanesy.json';
import { ensureSchema } from './db.mjs';
import {
  BoardError, ensureBoardSchema, readBoard, createProject, createLabel, createGroup,
  createTask, updateTask, archiveTask, deleteTask, createStarterWorkspace, importProjects,
  createLane, updateLane, deleteLane, processDueReminders, updateTasksGroup,
  archiveProject, deleteProject, updateProject, updateLabel, deleteLabel, updateGroup, deleteGroup,
} from '../board.mjs';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'ok_session';
const MAX_BODY_BYTES = 128 * 1024;
const PBKDF2_ITERATIONS = 100000;
// Precomputed PBKDF2 hash of a random throwaway string, used to keep login timing
// similar when an email address does not exist. Not a real credential.
const DUMMY_HASH = 'pbkdf2$100000$6ZnGzE3vcdu00wHAyxpNjg==$iM8SjJBOxo52BFyB7vR0h1R48UZ7KB6KW+nYU90nXB0=';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

const enc = new TextEncoder();

class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ------------------------------------------------------------------ */
/* Web Crypto helpers                                                 */
/* ------------------------------------------------------------------ */

function toBase64(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(String(text || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function toBase64Url(bytes) {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function toHex(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function randomToken(bytesCount = 32) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytesCount)));
}

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function pbkdf2(password, salt, iterations, byteLength) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, byteLength * 8);
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS, 32);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

function timingSafeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, iterations, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'pbkdf2') return false;
    const count = Number(iterations);
    if (!Number.isFinite(count) || count < 1 || count > PBKDF2_ITERATIONS) return false;
    const salt = fromBase64(saltB64);
    const expected = fromBase64(hashB64);
    const actual = await pbkdf2(password, salt, count, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Responses + request helpers                                        */
/* ------------------------------------------------------------------ */

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function hardenAssetResponse(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function readJsonBody(request) {
  const text = await request.text();
  if (enc.encode(text).length > MAX_BODY_BYTES) throw new HttpError(413, 'Request is too large.');
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return parsed;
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

function checkOrigin(request, url, env) {
  const origin = request.headers.get('origin');
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, 'Invalid request origin.');
  }
  const allowed = new Set([url.host]);
  for (const extra of String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    try {
      allowed.add(new URL(extra).host);
    } catch {
      allowed.add(extra);
    }
  }
  if (!allowed.has(originHost)) throw new HttpError(403, 'Cross-origin request blocked.');
}

function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

/* ------------------------------------------------------------------ */
/* Sessions + rate limiting (central D1)                              */
/* ------------------------------------------------------------------ */

function sessionCookie(token, maxAgeSeconds, url) {
  const parts = [`${COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

async function startSession(env, userId, request, url) {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM session WHERE expires_at <= ?').bind(now),
    env.DB.prepare('INSERT INTO session (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .bind(id, userId, now, now + SESSION_TTL_MS, String(request.headers.get('user-agent') || '').slice(0, 200)),
  ]);
  return sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), url);
}

function clearSessionCookie(url) {
  return sessionCookie('', 0, url);
}

async function getAuth(request, env) {
  const token = parseCookies(request.headers.get('cookie') || '')[COOKIE_NAME];
  if (!token || token.length > 200) return null;
  const id = await sha256Hex(token);
  const row = await env.DB.prepare(`
    SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.name, u.created_at
    FROM session s JOIN user u ON u.id = s.user_id WHERE s.id = ?
  `).bind(id).first();
  if (!row || row.expires_at <= Date.now()) return null;
  return {
    authType: 'session',
    sessionId: row.session_id,
    user: { id: row.id, email: row.email, name: row.name || '', createdAt: row.created_at },
  };
}

function requireUser(request) {
  if (!request.auth) throw new HttpError(401, 'Please sign in to continue.');
  return request.auth.user;
}

function requireSession(request) {
  const user = requireUser(request);
  if (request.auth && request.auth.authType === 'api_key') {
    throw new HttpError(403, 'API key management requires a signed-in session.');
  }
  return user;
}

/* ------------------------------------------------------------------ */
/* API keys (stored hashed in D1; Authorization: Bearer or X-API-Key) */
/* ------------------------------------------------------------------ */

function extractApiKey(request) {
  const authHeader = String(request.headers.get('authorization') || '').trim();
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) throw new HttpError(401, 'Invalid Authorization header. Use: Authorization: Bearer <key>.');
    return match[1].trim();
  }
  return String(request.headers.get('x-api-key') || '').trim() || null;
}

async function getApiKeyAuth(env, key) {
  if (!key || key.length > 200) throw new HttpError(401, 'Invalid or revoked API key.');
  const row = await env.DB.prepare(`
    SELECT k.id AS key_id, k.last_used_at, u.id, u.email, u.name, u.created_at
    FROM api_key k JOIN user u ON u.id = k.user_id WHERE k.key_hash = ?
  `).bind(await sha256Hex(key)).first();
  if (!row) throw new HttpError(401, 'Invalid or revoked API key.');
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 5 * 60 * 1000) {
    await env.DB.prepare('UPDATE api_key SET last_used_at = ? WHERE id = ?').bind(now, row.key_id).run();
  }
  return {
    authType: 'api_key',
    keyId: row.key_id,
    sessionId: null,
    user: { id: row.id, email: row.email, name: row.name || '', createdAt: row.created_at },
  };
}

function cleanKeyName(value) {
  if (value === undefined || value === null) return 'API key';
  if (typeof value !== 'string') throw new HttpError(400, 'Key name must be text.');
  const trimmed = value.trim();
  if (trimmed.length > 60) throw new HttpError(400, 'Key name must be 60 characters or fewer.');
  return trimmed.replace(/\s+/g, ' ') || 'API key';
}

async function handleListKeys(request, env) {
  const user = requireSession(request);
  const { results } = await env.DB.prepare('SELECT id, name, prefix, created_at, last_used_at FROM api_key WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all();
  return json({
    keys: results.map((k) => ({
      id: k.id, name: k.name, prefix: k.prefix, createdAt: k.created_at, lastUsedAt: k.last_used_at || null,
    })),
  });
}

async function handleCreateKey(request, env) {
  const user = requireSession(request);
  const body = await readJsonBody(request);
  const name = cleanKeyName(body.name);
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM api_key WHERE user_id = ?').bind(user.id).first();
  if ((countRow?.c || 0) >= 20) throw new HttpError(400, 'You can have up to 20 API keys. Revoke one before creating another.');
  const secret = `ok_${randomToken(32)}`;
  const id = crypto.randomUUID();
  const now = Date.now();
  const prefix = secret.slice(0, 10);
  await env.DB.prepare('INSERT INTO api_key (id, user_id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, user.id, name, prefix, await sha256Hex(secret), now).run();
  return json({ key: { id, name, prefix, createdAt: now, lastUsedAt: null }, secret }, 201);
}

async function handleDeleteKey(request, env, keyId) {
  const user = requireSession(request);
  const result = await env.DB.prepare('DELETE FROM api_key WHERE id = ? AND user_id = ?').bind(String(keyId), user.id).run();
  if (!result.meta || Number(result.meta.changes) === 0) throw new HttpError(404, 'API key not found.');
  return json({ ok: true });
}

function actorName(user) {
  return (user.name || user.email || 'web').slice(0, 60);
}

async function rateLimit(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM rate_limit WHERE key = ? AND at > ?').bind(key, now - windowMs).first();
  if ((row?.c || 0) >= limit) {
    throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.', { retryAfter: Math.ceil(windowMs / 1000) });
  }
  const statements = [env.DB.prepare('INSERT INTO rate_limit (key, at) VALUES (?, ?)').bind(key, now)];
  if (Math.random() < 0.05) {
    statements.push(env.DB.prepare('DELETE FROM rate_limit WHERE at <= ?').bind(now - 24 * 60 * 60 * 1000));
  }
  await env.DB.batch(statements);
}

/* ------------------------------------------------------------------ */
/* Per-user Durable Object                                            */
/* ------------------------------------------------------------------ */

// Adapter so the shared engine (board.mjs) can run on Durable Object SQLite storage.
function sqlAdapter(ctx) {
  const sql = ctx.storage.sql;
  return {
    all(query, params = []) {
      return sql.exec(query, ...params).toArray();
    },
    get(query, params = []) {
      const rows = sql.exec(query, ...params).toArray();
      return rows.length ? rows[0] : null;
    },
    run(query, params = []) {
      const cursor = sql.exec(query, ...params);
      return { changes: Number(cursor.rowsWritten || 0) };
    },
    transaction(fn) {
      return ctx.storage.transactionSync(fn);
    },
  };
}

/**
 * One Durable Object instance per user (idFromName(userId)).
 * Its embedded SQLite database holds only that user's projects and tasks —
 * a separate database per user, never shared with another account.
 */
export class UserBoardV3 extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.db = sqlAdapter(ctx);
    ensureBoardSchema(this.db);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const op = url.pathname.replace(/^\/+/, '');
    try {
      const text = request.method === 'POST' ? await request.text() : '';
      const body = text ? JSON.parse(text) : {};
      if (op === 'reminders') {
        // Run due-date reminders for this user's own database (called by the Worker cron trigger).
        const result = await processDueReminders(this.db, {
          now: Number(body.now) || Date.now(),
          to: body.email || '',
          sendEmail: (message) => sendReminderEmail(this.env, message),
          appUrl: this.env.APP_BASE_URL || 'https://openkanban.vicgupta.workers.dev',
          log: console,
        });
        return Response.json(result);
      }
      const result = this.dispatch(op, body);
      return Response.json(result);
    } catch (err) {
      if (err instanceof BoardError) return Response.json({ error: err.message }, { status: err.status });
      console.error('UserBoardV3 error:', err && err.stack ? err.stack : err);
      return Response.json({ error: 'Something went wrong on the server. Please try again.' }, { status: 500 });
    }
  }

  dispatch(op, b) {
    switch (op) {
      case 'seed': {
        if (Array.isArray(b.projects) && b.projects.length) {
          try {
            importProjects(this.db, b.projects, { actorFallback: 'OpenBoard import' });
            return { ok: true, mode: 'seed' };
          } catch (err) {
            console.error('Seed import failed, creating starter workspace instead:', err);
          }
        }
        createStarterWorkspace(this.db);
        return { ok: true, mode: 'starter' };
      }
      case 'read':
        return readBoard(this.db);
      case 'create-project':
        return { project: createProject(this.db, b) };
      case 'update-project':
        return updateProject(this.db, b.projectId, b);
      case 'archive-project':
        return archiveProject(this.db, b.projectId, Boolean(b.archived));
      case 'delete-project':
        return deleteProject(this.db, b.projectId);
      case 'create-label':
        return { label: createLabel(this.db, b.projectId, b) };
      case 'update-label':
        return updateLabel(this.db, b.labelId, b);
      case 'update-group':
        return updateGroup(this.db, b.groupId, b);
      case 'delete-group':
        return deleteGroup(this.db, b.groupId, b.actor || 'web');
      case 'delete-label':
        return deleteLabel(this.db, b.labelId, b.actor || 'web');
      case 'create-group':
        return { group: createGroup(this.db, b.projectId, b) };
      case 'create-task':
        return createTask(this.db, b.projectId, b, b.actor || 'web');
      case 'update-task':
        return updateTask(this.db, b.taskId, b, b.actor || 'web');
      case 'bulk-update-tasks':
        return updateTasksGroup(this.db, b.projectId, b, b.actor || 'web');
      case 'archive-task':
        return archiveTask(this.db, b.taskId, Boolean(b.archived), b.actor || 'web');
      case 'delete-task':
        return deleteTask(this.db, b.taskId);
      case 'create-lane':
        return createLane(this.db, b.projectId, b);
      case 'update-lane':
        return updateLane(this.db, b.laneId, b);
      case 'delete-lane':
        return deleteLane(this.db, b.laneId, b, b.actor || 'web');
      default:
        throw new BoardError(404, 'Unknown board operation.');
    }
  }
}

async function sendReminderEmail(env, message) {
  if (env.RESEND_API_KEY) {
    const from = env.REMINDER_FROM || 'OpenKanban <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
    });
    if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
    return { ok: true, provider: 'resend' };
  }
  if (env.EMAIL && typeof env.EMAIL.send === 'function') {
    await env.EMAIL.send({
      from: env.REMINDER_FROM || 'OpenKanban <reminders@openkanban.local>',
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    return { ok: true, provider: 'email-binding' };
  }
  console.log(`[reminder] no mail transport configured; skipped email to ${message.to}: ${message.subject}`);
  return { skipped: true };
}

async function callUserBoard(env, userId, op, payload = {}) {
  const stub = env.USER_BOARD.get(env.USER_BOARD.idFromName(userId));
  const res = await stub.fetch(`https://board.internal/${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, (data && data.error) || 'Request failed.');
  return data;
}

/* ------------------------------------------------------------------ */
/* Account validation + auth handlers                                 */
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

async function handleSignup(request, env, url) {
  const body = await readJsonBody(request);
  await rateLimit(env, `signup:${clientIp(request)}`, 20, 60 * 60 * 1000);

  const email = normalizeEmail(body.email);
  validateEmail(email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (password.length > 200) throw new HttpError(400, 'Password must be 200 characters or fewer.');
  const name = cleanAccountName(body.name);

  const existing = await env.DB.prepare('SELECT id FROM user WHERE email = ?').bind(email).first();
  if (existing) throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');

  const passwordHash = await hashPassword(password);
  const userId = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare('INSERT INTO user (id, email, name, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(userId, email, name, passwordHash, now, now).run();
  } catch (err) {
    if (/unique/i.test(String(err && err.message ? err.message : err))) {
      throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
    }
    throw err;
  }

  // Atomically claim "first account" so only one account can receive the Kanesy seed.
  const claim = await env.DB.prepare("INSERT INTO meta (key, value) VALUES ('first_user', ?) ON CONFLICT(key) DO NOTHING").bind(userId).run();
  const firstUser = claim.meta && Number(claim.meta.changes) === 1;
  const seedPreference = env.SEED_FIRST_USER === 'starter' ? 'starter' : 'kanesy';

  // Create this user's own SQLite-backed Durable Object (fresh SQLite DB per user).
  if (firstUser && seedPreference === 'kanesy' && seedFile && Array.isArray(seedFile.projects) && seedFile.projects.length) {
    try {
      await callUserBoard(env, userId, 'seed', { projects: seedFile.projects });
    } catch (err) {
      console.error('Kanesy seed failed, using starter workspace:', err);
      await callUserBoard(env, userId, 'seed', {});
    }
  } else {
    await callUserBoard(env, userId, 'seed', {});
  }

  const cookie = await startSession(env, userId, request, url);
  return json({ user: { id: userId, email, name, createdAt: now } }, 201, { 'Set-Cookie': cookie });
}

async function handleLogin(request, env, url) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const ip = clientIp(request);

  await rateLimit(env, `login-ip:${ip}`, 40, 15 * 60 * 1000);
  if (email) await rateLimit(env, `login-email:${ip}:${email}`, 10, 15 * 60 * 1000);

  if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
  if (email.length > 254 || password.length > 200) throw new HttpError(401, 'Incorrect email or password.');

  const user = await env.DB.prepare('SELECT * FROM user WHERE email = ?').bind(email).first();
  const ok = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password.');

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM rate_limit WHERE key = ?').bind(`login-email:${ip}:${email}`),
    env.DB.prepare('UPDATE user SET last_login_at = ? WHERE id = ?').bind(now, user.id),
  ]);
  const cookie = await startSession(env, user.id, request, url);
  return json({ user: { id: user.id, email: user.email, name: user.name || '', createdAt: user.created_at } }, 200, { 'Set-Cookie': cookie });
}

async function handleLogout(request, env, url) {
  if (request.auth && request.auth.sessionId) {
    await env.DB.prepare('DELETE FROM session WHERE id = ?').bind(request.auth.sessionId).run();
  }
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(url) });
}

/* ------------------------------------------------------------------ */
/* Board routes (delegated to the signed-in user's Durable Object)    */
/* ------------------------------------------------------------------ */

async function handleCreateProject(request, env) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'create-project', body);
  return json(result, 201);
}

async function handleUpdateProject(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  return json(await callUserBoard(env, user.id, 'update-project', { ...body, projectId }), 200);
}

async function handleArchiveProject(request, env, projectId, archived) {
  const user = requireUser(request);
  return json(await callUserBoard(env, user.id, 'archive-project', { projectId, archived }), 200);
}

async function handleDeleteProject(request, env, projectId) {
  const user = requireUser(request);
  return json(await callUserBoard(env, user.id, 'delete-project', { projectId }), 200);
}

async function handleCreateLabel(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'create-label', { ...body, projectId });
  return json(result, 201);
}

async function handleUpdateLabel(request, env, labelId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  return json(await callUserBoard(env, user.id, 'update-label', { ...body, labelId }), 200);
}

async function handleDeleteLabel(request, env, labelId) {
  const user = requireUser(request);
  return json(await callUserBoard(env, user.id, 'delete-label', { labelId, actor: actorName(user) }), 200);
}

async function handleCreateGroup(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'create-group', { ...body, projectId });
  return json(result, 201);
}

async function handleUpdateGroup(request, env, groupId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  return json(await callUserBoard(env, user.id, 'update-group', { ...body, groupId }), 200);
}

async function handleDeleteGroup(request, env, groupId) {
  const user = requireUser(request);
  return json(await callUserBoard(env, user.id, 'delete-group', { groupId, actor: actorName(user) }), 200);
}

async function handleCreateLane(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'create-lane', { ...body, projectId });
  return json(result, 201);
}

async function handleUpdateLane(request, env, laneId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'update-lane', { ...body, laneId });
  return json(result, 200);
}

async function handleDeleteLane(request, env, laneId) {
  const user = requireUser(request);
  let body = {};
  try {
    body = await readJsonBody(request);
  } catch {
    body = {};
  }
  const result = await callUserBoard(env, user.id, 'delete-lane', { ...body, laneId, actor: actorName(user) });
  return json(result, 200);
}

async function handleCreateTask(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'create-task', { ...body, projectId, actor: actorName(user) });
  return json(result, 201);
}

async function handleBulkUpdateTasks(request, env, projectId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'bulk-update-tasks', { ...body, projectId, actor: actorName(user) });
  return json(result, 200);
}

async function handleUpdateTask(request, env, taskId) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const result = await callUserBoard(env, user.id, 'update-task', { ...body, taskId, actor: actorName(user) });
  return json(result, 200);
}

async function handleArchiveTask(request, env, taskId, archived) {
  const user = requireUser(request);
  const result = await callUserBoard(env, user.id, 'archive-task', { taskId, archived, actor: actorName(user) });
  return json(result, 200);
}

async function handleDeleteTask(request, env, taskId) {
  const user = requireUser(request);
  const result = await callUserBoard(env, user.id, 'delete-task', { taskId });
  return json(result, 200);
}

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

async function handleApi(request, env, url) {
  await ensureSchema(env);
  const pathname = url.pathname;
  const method = request.method;

  if (method !== 'GET' && method !== 'HEAD') checkOrigin(request, url, env);
  const apiKey = extractApiKey(request);
  request.auth = apiKey ? await getApiKeyAuth(env, apiKey) : await getAuth(request, env);

  if (pathname === '/api/health' && method === 'GET') return json({ ok: true, time: Date.now() });
  if (pathname === '/api/auth/me' && method === 'GET') return json({ user: request.auth ? request.auth.user : null });
  if (pathname === '/api/auth/signup' && method === 'POST') return handleSignup(request, env, url);
  if (pathname === '/api/auth/login' && method === 'POST') return handleLogin(request, env, url);
  if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(request, env, url);
  if (pathname === '/api/keys' && method === 'GET') return handleListKeys(request, env);
  if (pathname === '/api/keys' && method === 'POST') return handleCreateKey(request, env);
  const keyMatch = pathname.match(API_KEY_ROUTE);
  if (keyMatch && method === 'DELETE') return handleDeleteKey(request, env, keyMatch[1]);

  if (pathname === '/api/board' && method === 'GET') {
    const user = requireUser(request);
    const board = await callUserBoard(env, user.id, 'read');
    return json({ generatedAt: board.generatedAt, projects: board.projects || [] });
  }
  if (pathname === '/api/projects' && method === 'POST') return handleCreateProject(request, env);

  let match = pathname.match(PROJECT_CHILD_ROUTE);
  if (match) {
    if (match[2] === 'tasks' && method === 'POST') return handleCreateTask(request, env, match[1]);
    if (match[2] === 'tasks' && method === 'PATCH') return handleBulkUpdateTasks(request, env, match[1]);
    if (match[2] === 'labels' && method === 'POST') return handleCreateLabel(request, env, match[1]);
    if ((match[2] === 'groups' || match[2] === 'modules') && method === 'POST') return handleCreateGroup(request, env, match[1]);
    if (match[2] === 'lanes' && method === 'POST') return handleCreateLane(request, env, match[1]);
  }

  const projectMatch = pathname.match(PROJECT_ROUTE);
  if (projectMatch) {
    if (!projectMatch[2] && method === 'PATCH') return handleUpdateProject(request, env, projectMatch[1]);
    if (!projectMatch[2] && method === 'DELETE') return handleDeleteProject(request, env, projectMatch[1]);
    if (projectMatch[2] && method === 'POST') return handleArchiveProject(request, env, projectMatch[1], projectMatch[2] === 'archive');
  }

  const labelMatch = pathname.match(LABEL_ROUTE);
  if (labelMatch) {
    if (method === 'PATCH') return handleUpdateLabel(request, env, labelMatch[1]);
    if (method === 'DELETE') return handleDeleteLabel(request, env, labelMatch[1]);
  }

  const groupMatch = pathname.match(GROUP_ROUTE);
  if (groupMatch) {
    if (method === 'PATCH') return handleUpdateGroup(request, env, groupMatch[1]);
    if (method === 'DELETE') return handleDeleteGroup(request, env, groupMatch[1]);
  }

  const laneMatch = pathname.match(LANE_ROUTE);
  if (laneMatch) {
    if (method === 'PATCH') return handleUpdateLane(request, env, laneMatch[1]);
    if (method === 'DELETE') return handleDeleteLane(request, env, laneMatch[1]);
  }

  match = pathname.match(TASK_ROUTE);
  if (match) {
    if (!match[2] && method === 'PATCH') return handleUpdateTask(request, env, match[1]);
    if (!match[2] && method === 'DELETE') return handleDeleteTask(request, env, match[1]);
    if (match[2] === 'archive' && method === 'POST') return handleArchiveTask(request, env, match[1], true);
    if (match[2] === 'restore' && method === 'POST') return handleArchiveTask(request, env, match[1], false);
  }

  throw new HttpError(404, 'Not found.');
}

async function runReminderCron(env) {
  const { results } = await env.DB.prepare('SELECT id, email FROM user').all();
  const totals = { checked: 0, sent: 0, skipped: 0, failed: 0 };
  for (const user of results || []) {
    try {
      const result = await callUserBoard(env, user.id, 'reminders', { email: user.email });
      totals.checked += result.checked || 0;
      totals.sent += result.sent || 0;
      totals.skipped += result.skipped || 0;
      totals.failed += result.failed || 0;
    } catch (err) {
      console.error('Reminder cron failed for user', user.id, err && err.message ? err.message : err);
    }
  }
  return totals;
}

export default {
  async scheduled(controller, env, ctx) {
    try {
      const totals = await runReminderCron(env);
      if (totals.sent > 0 || totals.failed > 0 || totals.skipped > 0) {
        console.log(`[reminder] cron checked ${totals.checked}, sent ${totals.sent}, skipped ${totals.skipped}, failed ${totals.failed}`);
      }
    } catch (err) {
      console.error('Reminder cron error:', err && err.stack ? err.stack : err);
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'Method not allowed.' }, 405);
      }
      if (url.pathname === '/favicon.ico') {
        return Response.redirect(new URL('/favicon.svg', url).toString(), 302);
      }
      const asset = await env.ASSETS.fetch(request);
      return hardenAssetResponse(asset);
    } catch (err) {
      if (err instanceof HttpError) {
        const headers = {};
        if (err.extra && err.extra.retryAfter) headers['Retry-After'] = String(err.extra.retryAfter);
        return json({ error: err.message }, err.status, headers);
      }
      console.error('Unhandled error:', err && err.stack ? err.stack : err);
      return json({ error: 'Something went wrong on the server. Please try again.' }, 500);
    }
  },
};
