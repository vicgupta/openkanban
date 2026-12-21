#!/usr/bin/env node
// OpenBoard Web — hosted multi-user board with email/password accounts.
// Runtime dependencies: none (Node 22.5+ built-ins: http, node:sqlite, crypto).
// Tailwind CSS is compiled ahead of time into public/styles.css.

import http from 'node:http';
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  openDatabase, transaction, createStarterWorkspace, createProject, createLabel, createModule,
  importProjects, LABEL_COLORS, PROJECT_COLORS,
} from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SEED_DIR = path.join(__dirname, 'seed');

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'app.sqlite');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Who gets the Kanesy seed when the first account is created: 'kanesy' (default) or 'starter'.
const SEED_FIRST_USER = process.env.SEED_FIRST_USER === 'starter' ? 'starter' : 'kanesy';
const COOKIE_NAME = 'ob_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 128 * 1024;

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
const PRIORITY_LABELS = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ------------------------------------------------------------------ */
/* Database + seed                                                    */
/* ------------------------------------------------------------------ */

const db = openDatabase(DB_PATH);

let kanesySeed = null;
try {
  kanesySeed = JSON.parse(await readFile(path.join(SEED_DIR, 'kanesy.json'), 'utf8'));
} catch {
  kanesySeed = null;
}

/* ------------------------------------------------------------------ */
/* Password hashing                                                   */
/* ------------------------------------------------------------------ */

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scryptOptions(overrides = {}) {
  return { ...SCRYPT, ...overrides };
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, scryptOptions());
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(password, salt, expected.length, scryptOptions({ N: Number(N), r: Number(r), p: Number(p) }));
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
    const rawValue = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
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
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function startSession(userId, req, res) {
  const token = randomBytes(32).toString('base64url');
  const id = hashToken(token);
  const now = Date.now();
  db.prepare('DELETE FROM session WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO session (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(id, userId, now, now + SESSION_TTL_MS, String(req.headers['user-agent'] || '').slice(0, 200));
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), isSecureRequest(req)));
}

function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', sessionCookie('', 0, isSecureRequest(req)));
}

function getAuth(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[COOKIE_NAME];
  if (!token || token.length > 200) return null;
  const row = db.prepare(`
    SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.name, u.created_at
    FROM session s JOIN user u ON u.id = s.user_id WHERE s.id = ?
  `).get(hashToken(token));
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
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.', { retryAfter });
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
/* Validation helpers                                                 */
/* ------------------------------------------------------------------ */

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function validateEmail(email) {
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new HttpError(400, 'Enter a valid email address.');
  }
}

function cleanName(value, { required = false, max = 80, label = 'Name' } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, `${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text.`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (required && !name) throw new HttpError(400, `${label} is required.`);
  if (name.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer.`);
  return name;
}

function cleanTitle(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Title is required.');
  const title = value.trim().replace(/[ \t]+/g, ' ');
  if (!title) throw new HttpError(400, 'Title is required.');
  if (title.length > 200) throw new HttpError(400, 'Title must be 200 characters or fewer.');
  return title;
}

function cleanNotes(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Notes must be text.');
  if (value.length > 20000) throw new HttpError(400, 'Notes must be 20,000 characters or fewer.');
  return value.replace(/\r\n?/g, '\n');
}

function cleanPriority(value) {
  if (!PRIORITIES.includes(value)) throw new HttpError(400, 'Choose a valid priority.');
  return value;
}

function cleanDueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'Due date must be a date like 2026-12-31.');
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'Due date is not a real calendar date.');
  }
  return value;
}

function shortText(value, max = 240) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function getOwnedProject(userId, projectId) {
  const project = db.prepare('SELECT * FROM project WHERE id = ? AND owner_id = ?').get(String(projectId), userId);
  if (!project) throw new HttpError(404, 'Space not found.');
  return project;
}

function getOwnedTask(userId, taskId) {
  const task = db.prepare(`
    SELECT t.*, p.key AS project_key, p.owner_id FROM task t JOIN project p ON p.id = t.project_id
    WHERE t.id = ? AND p.owner_id = ?
  `).get(String(taskId), userId);
  if (!task) throw new HttpError(404, 'Task not found.');
  return task;
}

function resolveLane(projectId, laneId, { allowDefault = false } = {}) {
  if (laneId === undefined || laneId === null || laneId === '') {
    if (!allowDefault) throw new HttpError(400, 'Choose a lane.');
    return db.prepare("SELECT * FROM lane WHERE project_id = ? ORDER BY CASE status WHEN 'todo' THEN 0 ELSE 1 END, sort_order LIMIT 1").get(projectId);
  }
  const lane = db.prepare('SELECT * FROM lane WHERE id = ? AND project_id = ?').get(String(laneId), projectId);
  if (!lane) throw new HttpError(400, 'That lane does not exist in this space.');
  return lane;
}

function resolveModule(projectId, moduleId) {
  if (moduleId === undefined || moduleId === null || moduleId === '') return null;
  const mod = db.prepare('SELECT * FROM module WHERE id = ? AND project_id = ?').get(String(moduleId), projectId);
  if (!mod) throw new HttpError(400, 'That module does not exist in this space.');
  return mod;
}

function resolveLabels(projectId, labelIds) {
  if (labelIds === undefined || labelIds === null) return [];
  if (!Array.isArray(labelIds)) throw new HttpError(400, 'Labels must be a list.');
  const ids = [...new Set(labelIds.map(String))];
  if (ids.length > 30) throw new HttpError(400, 'Too many labels on one task.');
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM label WHERE project_id = ? AND id IN (${placeholders}) ORDER BY sort_order`).all(projectId, ...ids);
  if (rows.length !== ids.length) throw new HttpError(400, 'One or more labels do not exist in this space.');
  return rows;
}

function addHistory(taskId, actor, at, field, oldValue, newValue) {
  db.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)')
    .run(taskId, at, actor, field, String(oldValue ?? ''), String(newValue ?? ''));
}

/* ------------------------------------------------------------------ */
/* Board reader (scoped to one user)                                  */
/* ------------------------------------------------------------------ */

function readBoard(userId) {
  const projects = db.prepare(`
    SELECT id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at
    FROM project WHERE owner_id = ? ORDER BY sort_order, created_at
  `).all(userId);

  const result = projects.map((p) => {
    const lanes = db.prepare('SELECT id, name, status, sort_order FROM lane WHERE project_id = ? ORDER BY sort_order').all(p.id);
    const labels = db.prepare('SELECT id, name, color, sort_order FROM label WHERE project_id = ? ORDER BY sort_order').all(p.id);
    const modules = db.prepare('SELECT id, name, description, sort_order FROM module WHERE project_id = ? ORDER BY sort_order').all(p.id);
    const tasks = db.prepare(`
      SELECT id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id
      FROM task WHERE project_id = ? ORDER BY sort_order, number
    `).all(p.id);
    const taskLabelRows = db.prepare(`
      SELECT tl.task_id, tl.label_id FROM task_label tl JOIN task t ON t.id = tl.task_id WHERE t.project_id = ?
    `).all(p.id);
    const historyRows = db.prepare(`
      SELECT h.seq, h.task_id, h.at, h.actor, h.field, h.old_value, h.new_value
      FROM task_history h JOIN task t ON t.id = h.task_id WHERE t.project_id = ? ORDER BY h.seq
    `).all(p.id);

    const labelById = new Map(labels.map((l) => [l.id, l]));
    const moduleById = new Map(modules.map((m) => [m.id, m]));
    const labelsByTask = new Map();
    for (const row of taskLabelRows) {
      if (!labelsByTask.has(row.task_id)) labelsByTask.set(row.task_id, []);
      labelsByTask.get(row.task_id).push(row.label_id);
    }
    const historyByTask = new Map();
    for (const row of historyRows) {
      if (!historyByTask.has(row.task_id)) historyByTask.set(row.task_id, []);
      historyByTask.get(row.task_id).push({
        seq: row.seq, at: row.at, field: row.field,
        oldValue: row.old_value || '', newValue: row.new_value || '', actor: row.actor || '',
      });
    }

    return {
      id: p.id,
      key: p.key,
      name: p.name,
      notes: p.notes || '',
      icon: p.icon || '',
      color: p.color || 'indigo',
      themeColors: p.theme_colors || '',
      themeMode: p.theme_mode || 'auto',
      themeIntensity: p.theme_intensity,
      themeGrain: p.theme_grain,
      createdAt: p.created_at,
      lanes: lanes.map((l) => ({ id: l.id, name: l.name, status: l.status })),
      labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
      modules: modules.map((m) => ({ id: m.id, name: m.name, description: m.description || '' })),
      tasks: tasks.map((t) => {
        const mod = t.module_id ? moduleById.get(t.module_id) : null;
        const lane = lanes.find((l) => l.id === t.lane_id) || null;
        return {
          id: t.id,
          number: t.number,
          displayId: `${p.key}-${t.number}`,
          laneId: t.lane_id,
          status: lane ? lane.status : 'todo',
          title: t.title,
          notes: t.notes || '',
          priority: t.priority || 'none',
          dueDate: t.due_date || null,
          createdAt: t.created_at,
          completedAt: t.completed_at || null,
          archivedAt: t.archived_at || null,
          moduleId: t.module_id || null,
          moduleName: mod ? mod.name : null,
          labels: (labelsByTask.get(t.id) || []).map((id) => labelById.get(id)).filter(Boolean).map((l) => ({ id: l.id, name: l.name, color: l.color })),
          history: historyByTask.get(t.id) || [],
        };
      }),
    };
  });

  return { generatedAt: Date.now(), projects: result };
}

/* ------------------------------------------------------------------ */
/* Auth handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleSignup(req, res) {
  const body = await readJsonBody(req);
  rateLimit(`signup:${clientIp(req)}`, 20, 60 * 60 * 1000);

  const email = normalizeEmail(body.email);
  validateEmail(email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (password.length > 200) throw new HttpError(400, 'Password must be 200 characters or fewer.');
  const name = cleanName(body.name, { required: false, max: 80, label: 'Name' });

  if (db.prepare('SELECT id FROM user WHERE email = ?').get(email)) {
    throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
  }

  const passwordHash = await hashPassword(password);
  const userId = randomUUID();
  const now = Date.now();

  // Re-check inside the transaction to avoid duplicate accounts from concurrent requests.
  const firstUser = transaction(db, () => {
    if (db.prepare('SELECT id FROM user WHERE email = ?').get(email)) {
      throw new HttpError(409, 'An account with this email already exists. Try signing in instead.');
    }
    const existingCount = db.prepare('SELECT COUNT(*) AS c FROM user').get().c;
    db.prepare('INSERT INTO user (id, email, name, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, email, name, passwordHash, now, now);
    return existingCount === 0;
  });

  if (firstUser && SEED_FIRST_USER === 'kanesy' && kanesySeed && Array.isArray(kanesySeed.projects) && kanesySeed.projects.length) {
    importProjects(db, userId, kanesySeed.projects, { actorFallback: 'OpenBoard import' });
  } else {
    createStarterWorkspace(db, userId);
  }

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

  const user = db.prepare('SELECT * FROM user WHERE email = ?').get(email);
  const ok = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password.');

  buckets.delete(`login-email:${ip}:${email}`);
  const now = Date.now();
  db.prepare('UPDATE user SET last_login_at = ? WHERE id = ?').run(now, user.id);
  startSession(user.id, req, res);
  sendJson(res, 200, { user: { id: user.id, email: user.email, name: user.name || '', createdAt: user.created_at } });
}

function handleLogout(req, res) {
  if (req.auth && req.auth.sessionId) {
    db.prepare('DELETE FROM session WHERE id = ?').run(req.auth.sessionId);
  }
  clearSessionCookie(req, res);
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------------------------ */
/* Project + task handlers                                            */
/* ------------------------------------------------------------------ */

async function handleCreateProject(req, res) {
  const user = requireUser(req);
  const body = await readJsonBody(req);
  const name = cleanName(body.name, { required: true, max: 80, label: 'Space name' });
  const color = Object.hasOwn(PROJECT_COLORS, body.color) ? body.color : 'indigo';
  const project = createProject(db, user.id, { name, color });
  sendJson(res, 201, { project });
}

async function handleCreateLabel(req, res) {
  const user = requireUser(req);
  const project = getOwnedProject(user.id, req.params.id);
  const body = await readJsonBody(req);
  const name = cleanName(body.name, { required: true, max: 40, label: 'Label name' });
  const color = Object.hasOwn(LABEL_COLORS, body.color) ? body.color : 'blue';
  if (db.prepare('SELECT id FROM label WHERE project_id = ? AND lower(name) = lower(?)').get(project.id, name)) {
    throw new HttpError(409, 'A label with that name already exists in this space.');
  }
  sendJson(res, 201, { label: createLabel(db, project.id, { name, color }) });
}

async function handleCreateModule(req, res) {
  const user = requireUser(req);
  const project = getOwnedProject(user.id, req.params.id);
  const body = await readJsonBody(req);
  const name = cleanName(body.name, { required: true, max: 80, label: 'Module name' });
  const description = cleanName(body.description, { required: false, max: 500, label: 'Description' });
  if (db.prepare('SELECT id FROM module WHERE project_id = ? AND lower(name) = lower(?)').get(project.id, name)) {
    throw new HttpError(409, 'A module with that name already exists in this space.');
  }
  sendJson(res, 201, { module: createModule(db, project.id, { name, description }) });
}

async function handleCreateTask(req, res) {
  const user = requireUser(req);
  const project = getOwnedProject(user.id, req.params.id);
  const body = await readJsonBody(req);

  const title = cleanTitle(body.title);
  const notes = cleanNotes(body.notes ?? '');
  const priority = body.priority === undefined || body.priority === null ? 'none' : cleanPriority(body.priority);
  const lane = resolveLane(project.id, body.laneId, { allowDefault: true });
  const dueDate = cleanDueDate(body.dueDate ?? null);
  const moduleRow = resolveModule(project.id, body.moduleId ?? null);
  const labelRows = resolveLabels(project.id, body.labelIds ?? []);

  const taskId = randomUUID();
  const now = Date.now();
  const actor = actorName(user);
  let number = 0;

  transaction(db, () => {
    number = (db.prepare('SELECT COALESCE(MAX(number), 0) AS m FROM task WHERE project_id = ?').get(project.id).m) + 1;
    const sort = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM task WHERE project_id = ?').get(project.id).m) + 1;
    db.prepare(`
      INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, module_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(taskId, project.id, lane.id, number, title, notes, priority, dueDate, sort, now, lane.status === 'done' ? now : null, moduleRow ? moduleRow.id : null);
    for (const label of labelRows) {
      db.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').run(taskId, label.id);
    }
    addHistory(taskId, actor, now, 'created', '', lane.name);
    if (notes.trim()) addHistory(taskId, actor, now + 1, 'notes', '', shortText(notes));
    if (priority !== 'none') addHistory(taskId, actor, now + 1, 'priority', 'No priority', PRIORITY_LABELS[priority]);
    if (moduleRow) addHistory(taskId, actor, now + 1, 'module', '', moduleRow.name);
    if (labelRows.length) addHistory(taskId, actor, now + 1, 'labels', '', labelRows.map((l) => l.name).join(', '));
  });

  sendJson(res, 201, { task: { id: taskId, displayId: `${project.key}-${number}` } });
}

async function handleUpdateTask(req, res) {
  const user = requireUser(req);
  const task = getOwnedTask(user.id, req.params.id);
  const project = getOwnedProject(user.id, task.project_id);
  const body = await readJsonBody(req);
  const now = Date.now();
  const actor = actorName(user);

  const oldLane = db.prepare('SELECT * FROM lane WHERE id = ?').get(task.lane_id);
  const oldModule = task.module_id ? db.prepare('SELECT * FROM module WHERE id = ?').get(task.module_id) : null;
  const oldLabels = db.prepare(`
    SELECT l.id, l.name FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = ? ORDER BY l.sort_order
  `).all(task.id);

  const updates = {};
  const history = [];

  if (Object.hasOwn(body, 'title')) {
    const title = cleanTitle(body.title);
    if (title !== task.title) {
      updates.title = title;
      history.push(['title', shortText(task.title), shortText(title)]);
    }
  }
  if (Object.hasOwn(body, 'notes')) {
    const notes = cleanNotes(body.notes);
    if (notes !== (task.notes || '')) {
      updates.notes = notes;
      history.push(['notes', shortText(task.notes), shortText(notes)]);
    }
  }
  if (Object.hasOwn(body, 'priority')) {
    const priority = cleanPriority(body.priority);
    if (priority !== task.priority) {
      updates.priority = priority;
      history.push(['priority', PRIORITY_LABELS[task.priority] || 'No priority', PRIORITY_LABELS[priority]]);
    }
  }
  if (Object.hasOwn(body, 'laneId')) {
    const lane = resolveLane(project.id, body.laneId);
    if (lane.id !== task.lane_id) {
      updates.lane_id = lane.id;
      if (lane.status === 'done' && !task.completed_at) updates.completed_at = now;
      if (lane.status !== 'done' && task.completed_at) updates.completed_at = null;
      history.push(['status', oldLane ? oldLane.name : '', lane.name]);
    }
  }
  if (Object.hasOwn(body, 'moduleId')) {
    const mod = resolveModule(project.id, body.moduleId);
    const newId = mod ? mod.id : null;
    if (newId !== (task.module_id || null)) {
      updates.module_id = newId;
      history.push(['module', oldModule ? oldModule.name : '', mod ? mod.name : '']);
    }
  }
  if (Object.hasOwn(body, 'labelIds')) {
    const labels = resolveLabels(project.id, body.labelIds);
    const oldKey = oldLabels.map((l) => l.id).sort().join(',');
    const newKey = labels.map((l) => l.id).sort().join(',');
    if (oldKey !== newKey) {
      updates.labelIds = labels.map((l) => l.id);
      history.push(['labels', oldLabels.map((l) => l.name).join(', '), labels.map((l) => l.name).join(', ')]);
    }
  }
  if (Object.hasOwn(body, 'dueDate')) {
    const dueDate = cleanDueDate(body.dueDate);
    if (dueDate !== (task.due_date || null)) {
      updates.dueDate = dueDate;
      history.push(['due', task.due_date || '', dueDate || '']);
    }
  }

  if (!history.length) {
    sendJson(res, 200, { ok: true, changed: false });
    return;
  }

  transaction(db, () => {
    const sets = [];
    const params = [];
    if (Object.hasOwn(updates, 'title')) { sets.push('title = ?'); params.push(updates.title); }
    if (Object.hasOwn(updates, 'notes')) { sets.push('notes = ?'); params.push(updates.notes); }
    if (Object.hasOwn(updates, 'priority')) { sets.push('priority = ?'); params.push(updates.priority); }
    if (Object.hasOwn(updates, 'lane_id')) { sets.push('lane_id = ?'); params.push(updates.lane_id); }
    if (Object.hasOwn(updates, 'module_id')) { sets.push('module_id = ?'); params.push(updates.module_id); }
    if (Object.hasOwn(updates, 'dueDate')) { sets.push('due_date = ?'); params.push(updates.dueDate ?? null); }
    if (Object.hasOwn(updates, 'completed_at')) { sets.push('completed_at = ?'); params.push(updates.completed_at ?? null); }
    if (sets.length) {
      db.prepare(`UPDATE task SET ${sets.join(', ')} WHERE id = ?`).run(...params, task.id);
    }
    if (Object.hasOwn(updates, 'labelIds')) {
      db.prepare('DELETE FROM task_label WHERE task_id = ?').run(task.id);
      for (const labelId of updates.labelIds) {
        db.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').run(task.id, labelId);
      }
    }
    let i = 0;
    for (const [field, oldValue, newValue] of history) {
      addHistory(task.id, actor, now + i, field, oldValue, newValue);
      i += 1;
    }
  });

  sendJson(res, 200, { ok: true, changed: true });
}

function handleArchiveTask(req, res, archived) {
  const user = requireUser(req);
  const task = getOwnedTask(user.id, req.params.id);
  const now = Date.now();
  if (archived && task.archived_at) {
    sendJson(res, 200, { ok: true, changed: false });
    return;
  }
  if (!archived && !task.archived_at) {
    sendJson(res, 200, { ok: true, changed: false });
    return;
  }
  const lane = db.prepare('SELECT name FROM lane WHERE id = ?').get(task.lane_id);
  transaction(db, () => {
    db.prepare('UPDATE task SET archived_at = ? WHERE id = ?').run(archived ? now : null, task.id);
    addHistory(task.id, actorName(user), now, archived ? 'archived' : 'restored', '', lane ? lane.name : '');
  });
  sendJson(res, 200, { ok: true, changed: true });
}

function handleDeleteTask(req, res) {
  const user = requireUser(req);
  const task = getOwnedTask(user.id, req.params.id);
  db.prepare('DELETE FROM task WHERE id = ?').run(task.id);
  sendJson(res, 200, { ok: true });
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
const PROJECT_CHILD_ROUTE = /^\/api\/projects\/([^/]+)\/(tasks|labels|modules)$/;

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
  if (pathname === '/api/board' && method === 'GET') {
    const user = requireUser(req);
    sendJson(res, 200, readBoard(user.id));
    return;
  }
  if (pathname === '/api/projects' && method === 'POST') {
    await handleCreateProject(req, res);
    return;
  }

  let match = pathname.match(PROJECT_CHILD_ROUTE);
  if (match) {
    if (match[2] === 'tasks' && method === 'POST') {
      req.params = { id: match[1] };
      await handleCreateTask(req, res);
      return;
    }
    if (match[2] === 'labels' && method === 'POST') {
      req.params = { id: match[1] };
      await handleCreateLabel(req, res);
      return;
    }
    if (match[2] === 'modules' && method === 'POST') {
      req.params = { id: match[1] };
      await handleCreateModule(req, res);
      return;
    }
  }

  match = pathname.match(TASK_ROUTE);
  if (match) {
    req.params = { id: match[1], action: match[2] || null };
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
      req.auth = getAuth(req);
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

server.listen(PORT, HOST, () => {
  console.log(`OpenBoard Web listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Database: ${DB_PATH}`);
  console.log(`Bind address: ${HOST} | Trust proxy: ${TRUST_PROXY ? 'yes' : 'no'} | First-account seed: ${SEED_FIRST_USER}`);
});

function shutdown() {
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
