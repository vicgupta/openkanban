// OpenBoard Web — Cloudflare Workers entry point.
// Same API + auth as server.mjs, using D1 for storage and Web Crypto for passwords.
// Static files are served from the `ASSETS` binding (public/), API lives under /api/*.

import seedFile from '../seed/kanesy.json';
import {
  ensureSchema, createStarterWorkspace, createProject, createLabel, createModule,
  importProjects, LABEL_COLORS, PROJECT_COLORS,
} from './db.mjs';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'ob_session';
const MAX_BODY_BYTES = 128 * 1024;
const PBKDF2_ITERATIONS = 100000;
// Precomputed PBKDF2 hash of a random throwaway string, used to keep login timing
// similar when an email address does not exist. Not a real credential.
const DUMMY_HASH = 'pbkdf2$100000$6ZnGzE3vcdu00wHAyxpNjg==$iM8SjJBOxo52BFyB7vR0h1R48UZ7KB6KW+nYU90nXB0=';

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
const PRIORITY_LABELS = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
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
/* Sessions + rate limiting (D1)                                      */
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
    sessionId: row.session_id,
    user: { id: row.id, email: row.email, name: row.name || '', createdAt: row.created_at },
  };
}

function requireUser(request) {
  if (!request.auth) throw new HttpError(401, 'Please sign in to continue.');
  return request.auth.user;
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
/* Validation helpers                                                 */
/* ------------------------------------------------------------------ */

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function validateEmail(email) {
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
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
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'Due date must be a date like 2026-12-31.');
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new HttpError(400, 'Due date is not a real calendar date.');
  return value;
}

function shortText(value, max = 240) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

async function getOwnedProject(env, userId, projectId) {
  const project = await env.DB.prepare('SELECT * FROM project WHERE id = ? AND owner_id = ?').bind(String(projectId), userId).first();
  if (!project) throw new HttpError(404, 'Space not found.');
  return project;
}

async function getOwnedTask(env, userId, taskId) {
  const task = await env.DB.prepare(`
    SELECT t.*, p.key AS project_key, p.owner_id FROM task t JOIN project p ON p.id = t.project_id
    WHERE t.id = ? AND p.owner_id = ?
  `).bind(String(taskId), userId).first();
  if (!task) throw new HttpError(404, 'Task not found.');
  return task;
}

async function resolveLane(env, projectId, laneId, { allowDefault = false } = {}) {
  if (laneId === undefined || laneId === null || laneId === '') {
    if (!allowDefault) throw new HttpError(400, 'Choose a lane.');
    const lane = await env.DB.prepare("SELECT * FROM lane WHERE project_id = ? ORDER BY CASE status WHEN 'todo' THEN 0 ELSE 1 END, sort_order LIMIT 1").bind(projectId).first();
    if (!lane) throw new HttpError(400, 'This space has no lanes.');
    return lane;
  }
  const lane = await env.DB.prepare('SELECT * FROM lane WHERE id = ? AND project_id = ?').bind(String(laneId), projectId).first();
  if (!lane) throw new HttpError(400, 'That lane does not exist in this space.');
  return lane;
}

async function resolveModule(env, projectId, moduleId) {
  if (moduleId === undefined || moduleId === null || moduleId === '') return null;
  const mod = await env.DB.prepare('SELECT * FROM module WHERE id = ? AND project_id = ?').bind(String(moduleId), projectId).first();
  if (!mod) throw new HttpError(400, 'That module does not exist in this space.');
  return mod;
}

async function resolveLabels(env, projectId, labelIds) {
  if (labelIds === undefined || labelIds === null) return [];
  if (!Array.isArray(labelIds)) throw new HttpError(400, 'Labels must be a list.');
  const ids = [...new Set(labelIds.map(String))];
  if (ids.length > 30) throw new HttpError(400, 'Too many labels on one task.');
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(`SELECT * FROM label WHERE project_id = ? AND id IN (${placeholders}) ORDER BY sort_order`).bind(projectId, ...ids).all();
  if (results.length !== ids.length) throw new HttpError(400, 'One or more labels do not exist in this space.');
  return results;
}

function historyStatement(env, taskId, actor, at, field, oldValue, newValue) {
  return env.DB.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(taskId, at, actor, field, String(oldValue ?? ''), String(newValue ?? ''));
}

/* ------------------------------------------------------------------ */
/* Board reader (scoped to one user)                                  */
/* ------------------------------------------------------------------ */

async function readBoard(env, userId) {
  const { results: projects } = await env.DB.prepare(`
    SELECT id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at
    FROM project WHERE owner_id = ? ORDER BY sort_order, created_at
  `).bind(userId).all();

  const out = [];
  for (const p of projects) {
    const [lanesRes, labelsRes, modulesRes, tasksRes, taskLabelsRes, historyRes] = await env.DB.batch([
      env.DB.prepare('SELECT id, name, status, sort_order FROM lane WHERE project_id = ? ORDER BY sort_order').bind(p.id),
      env.DB.prepare('SELECT id, name, color, sort_order FROM label WHERE project_id = ? ORDER BY sort_order').bind(p.id),
      env.DB.prepare('SELECT id, name, description, sort_order FROM module WHERE project_id = ? ORDER BY sort_order').bind(p.id),
      env.DB.prepare('SELECT id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id FROM task WHERE project_id = ? ORDER BY sort_order, number').bind(p.id),
      env.DB.prepare('SELECT tl.task_id, tl.label_id FROM task_label tl JOIN task t ON t.id = tl.task_id WHERE t.project_id = ?').bind(p.id),
      env.DB.prepare('SELECT h.seq, h.task_id, h.at, h.actor, h.field, h.old_value, h.new_value FROM task_history h JOIN task t ON t.id = h.task_id WHERE t.project_id = ? ORDER BY h.seq').bind(p.id),
    ]);

    const lanes = lanesRes.results || [];
    const labels = labelsRes.results || [];
    const modules = modulesRes.results || [];
    const tasks = tasksRes.results || [];
    const labelById = new Map(labels.map((l) => [l.id, l]));
    const moduleById = new Map(modules.map((m) => [m.id, m]));
    const laneById = new Map(lanes.map((l) => [l.id, l]));
    const labelsByTask = new Map();
    for (const row of taskLabelsRes.results || []) {
      if (!labelsByTask.has(row.task_id)) labelsByTask.set(row.task_id, []);
      labelsByTask.get(row.task_id).push(row.label_id);
    }
    const historyByTask = new Map();
    for (const row of historyRes.results || []) {
      if (!historyByTask.has(row.task_id)) historyByTask.set(row.task_id, []);
      historyByTask.get(row.task_id).push({
        seq: row.seq, at: row.at, field: row.field,
        oldValue: row.old_value || '', newValue: row.new_value || '', actor: row.actor || '',
      });
    }

    out.push({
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
        const lane = laneById.get(t.lane_id) || null;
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
    });
  }
  return { generatedAt: Date.now(), projects: out };
}

/* ------------------------------------------------------------------ */
/* Auth handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleSignup(request, env, url) {
  const body = await readJsonBody(request);
  await rateLimit(env, `signup:${clientIp(request)}`, 20, 60 * 60 * 1000);

  const email = normalizeEmail(body.email);
  validateEmail(email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (password.length > 200) throw new HttpError(400, 'Password must be 200 characters or fewer.');
  const name = cleanName(body.name, { required: false, max: 80, label: 'Name' });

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

  if (firstUser && seedPreference === 'kanesy' && seedFile && Array.isArray(seedFile.projects) && seedFile.projects.length) {
    try {
      await importProjects(env, userId, seedFile.projects, { actorFallback: 'OpenBoard import' });
    } catch (err) {
      console.error('Seed import failed, creating starter workspace instead:', err);
      await createStarterWorkspace(env, userId);
    }
  } else {
    await createStarterWorkspace(env, userId);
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
/* Project + task handlers                                            */
/* ------------------------------------------------------------------ */

async function handleCreateProject(request, env) {
  const user = requireUser(request);
  const body = await readJsonBody(request);
  const name = cleanName(body.name, { required: true, max: 80, label: 'Space name' });
  const color = Object.hasOwn(PROJECT_COLORS, body.color) ? body.color : 'indigo';
  const project = await createProject(env, user.id, { name, color });
  return json({ project }, 201);
}

async function handleCreateLabel(request, env, projectId) {
  const user = requireUser(request);
  const project = await getOwnedProject(env, user.id, projectId);
  const body = await readJsonBody(request);
  const name = cleanName(body.name, { required: true, max: 40, label: 'Label name' });
  const color = Object.hasOwn(LABEL_COLORS, body.color) ? body.color : 'blue';
  const dup = await env.DB.prepare('SELECT id FROM label WHERE project_id = ? AND lower(name) = lower(?)').bind(project.id, name).first();
  if (dup) throw new HttpError(409, 'A label with that name already exists in this space.');
  const label = await createLabel(env, project.id, { name, color });
  return json({ label }, 201);
}

async function handleCreateModule(request, env, projectId) {
  const user = requireUser(request);
  const project = await getOwnedProject(env, user.id, projectId);
  const body = await readJsonBody(request);
  const name = cleanName(body.name, { required: true, max: 80, label: 'Module name' });
  const description = cleanName(body.description, { required: false, max: 500, label: 'Description' });
  const dup = await env.DB.prepare('SELECT id FROM module WHERE project_id = ? AND lower(name) = lower(?)').bind(project.id, name).first();
  if (dup) throw new HttpError(409, 'A module with that name already exists in this space.');
  const mod = await createModule(env, project.id, { name, description });
  return json({ module: mod }, 201);
}

async function handleCreateTask(request, env, projectId) {
  const user = requireUser(request);
  const project = await getOwnedProject(env, user.id, projectId);
  const body = await readJsonBody(request);

  const title = cleanTitle(body.title);
  const notes = cleanNotes(body.notes ?? '');
  const priority = body.priority === undefined || body.priority === null ? 'none' : cleanPriority(body.priority);
  const lane = await resolveLane(env, project.id, body.laneId, { allowDefault: true });
  const dueDate = cleanDueDate(body.dueDate ?? null);
  const moduleRow = await resolveModule(env, project.id, body.moduleId ?? null);
  const labelRows = await resolveLabels(env, project.id, body.labelIds ?? []);

  const taskId = crypto.randomUUID();
  const now = Date.now();
  const actor = actorName(user);
  const completedAt = lane.status === 'done' ? now : null;

  const statements = [
    env.DB.prepare(`
      INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, module_id)
      SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, COALESCE(MAX(sort_order), -1) + 1, ?, ?, ?
      FROM task WHERE project_id = ?
    `).bind(taskId, project.id, lane.id, title, notes, priority, dueDate, now, completedAt, moduleRow ? moduleRow.id : null, project.id),
    ...labelRows.map((label) => env.DB.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').bind(taskId, label.id)),
    historyStatement(env, taskId, actor, now, 'created', '', lane.name),
  ];
  if (notes.trim()) statements.push(historyStatement(env, taskId, actor, now + 1, 'notes', '', shortText(notes)));
  if (priority !== 'none') statements.push(historyStatement(env, taskId, actor, now + 1, 'priority', 'No priority', PRIORITY_LABELS[priority]));
  if (moduleRow) statements.push(historyStatement(env, taskId, actor, now + 1, 'module', '', moduleRow.name));
  if (labelRows.length) statements.push(historyStatement(env, taskId, actor, now + 1, 'labels', '', labelRows.map((l) => l.name).join(', ')));

  await env.DB.batch(statements);
  const created = await env.DB.prepare('SELECT number FROM task WHERE id = ?').bind(taskId).first();
  return json({ task: { id: taskId, displayId: `${project.key}-${created ? created.number : '?'}` } }, 201);
}

async function handleUpdateTask(request, env, taskId) {
  const user = requireUser(request);
  const task = await getOwnedTask(env, user.id, taskId);
  const project = await getOwnedProject(env, user.id, task.project_id);
  const body = await readJsonBody(request);
  const now = Date.now();
  const actor = actorName(user);

  const oldLane = await env.DB.prepare('SELECT * FROM lane WHERE id = ?').bind(task.lane_id).first();
  const oldModule = task.module_id ? await env.DB.prepare('SELECT * FROM module WHERE id = ?').bind(task.module_id).first() : null;
  const { results: oldLabels } = await env.DB.prepare(`
    SELECT l.id, l.name FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = ? ORDER BY l.sort_order
  `).bind(task.id).all();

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
    const lane = await resolveLane(env, project.id, body.laneId);
    if (lane.id !== task.lane_id) {
      updates.lane_id = lane.id;
      if (lane.status === 'done' && !task.completed_at) updates.completed_at = now;
      if (lane.status !== 'done' && task.completed_at) updates.completed_at = null;
      history.push(['status', oldLane ? oldLane.name : '', lane.name]);
    }
  }
  if (Object.hasOwn(body, 'moduleId')) {
    const mod = await resolveModule(env, project.id, body.moduleId);
    const newId = mod ? mod.id : null;
    if (newId !== (task.module_id || null)) {
      updates.module_id = newId;
      history.push(['module', oldModule ? oldModule.name : '', mod ? mod.name : '']);
    }
  }
  if (Object.hasOwn(body, 'labelIds')) {
    const labels = await resolveLabels(env, project.id, body.labelIds);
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

  if (!history.length) return json({ ok: true, changed: false });

  const sets = [];
  const params = [];
  if (Object.hasOwn(updates, 'title')) { sets.push('title = ?'); params.push(updates.title); }
  if (Object.hasOwn(updates, 'notes')) { sets.push('notes = ?'); params.push(updates.notes); }
  if (Object.hasOwn(updates, 'priority')) { sets.push('priority = ?'); params.push(updates.priority); }
  if (Object.hasOwn(updates, 'lane_id')) { sets.push('lane_id = ?'); params.push(updates.lane_id); }
  if (Object.hasOwn(updates, 'module_id')) { sets.push('module_id = ?'); params.push(updates.module_id); }
  if (Object.hasOwn(updates, 'dueDate')) { sets.push('due_date = ?'); params.push(updates.dueDate ?? null); }
  if (Object.hasOwn(updates, 'completed_at')) { sets.push('completed_at = ?'); params.push(updates.completed_at ?? null); }

  const statements = [];
  if (sets.length) {
    statements.push(env.DB.prepare(`UPDATE task SET ${sets.join(', ')} WHERE id = ?`).bind(...params, task.id));
  }
  if (Object.hasOwn(updates, 'labelIds')) {
    statements.push(env.DB.prepare('DELETE FROM task_label WHERE task_id = ?').bind(task.id));
    for (const labelId of updates.labelIds) {
      statements.push(env.DB.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').bind(task.id, labelId));
    }
  }
  history.forEach(([field, oldValue, newValue], i) => {
    statements.push(historyStatement(env, task.id, actor, now + i, field, oldValue, newValue));
  });

  await env.DB.batch(statements);
  return json({ ok: true, changed: true });
}

async function handleArchiveTask(request, env, taskId, archived) {
  const user = requireUser(request);
  const task = await getOwnedTask(env, user.id, taskId);
  if (archived && task.archived_at) return json({ ok: true, changed: false });
  if (!archived && !task.archived_at) return json({ ok: true, changed: false });
  const lane = await env.DB.prepare('SELECT name FROM lane WHERE id = ?').bind(task.lane_id).first();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('UPDATE task SET archived_at = ? WHERE id = ?').bind(archived ? now : null, task.id),
    historyStatement(env, task.id, actorName(user), now, archived ? 'archived' : 'restored', '', lane ? lane.name : ''),
  ]);
  return json({ ok: true, changed: true });
}

async function handleDeleteTask(request, env, taskId) {
  const user = requireUser(request);
  const task = await getOwnedTask(env, user.id, taskId);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM task_history WHERE task_id = ?').bind(task.id),
    env.DB.prepare('DELETE FROM task_label WHERE task_id = ?').bind(task.id),
    env.DB.prepare('DELETE FROM task WHERE id = ?').bind(task.id),
  ]);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ */
/* Router                                                             */
/* ------------------------------------------------------------------ */

const TASK_ROUTE = /^\/api\/tasks\/([^/]+)(?:\/(archive|restore))?$/;
const PROJECT_CHILD_ROUTE = /^\/api\/projects\/([^/]+)\/(tasks|labels|modules)$/;

async function handleApi(request, env, url) {
  await ensureSchema(env);
  const pathname = url.pathname;
  const method = request.method;

  if (method !== 'GET' && method !== 'HEAD') checkOrigin(request, url, env);
  request.auth = await getAuth(request, env);

  if (pathname === '/api/health' && method === 'GET') return json({ ok: true, time: Date.now() });
  if (pathname === '/api/auth/me' && method === 'GET') return json({ user: request.auth ? request.auth.user : null });
  if (pathname === '/api/auth/signup' && method === 'POST') return handleSignup(request, env, url);
  if (pathname === '/api/auth/login' && method === 'POST') return handleLogin(request, env, url);
  if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(request, env, url);

  if (pathname === '/api/board' && method === 'GET') {
    const user = requireUser(request);
    return json(await readBoard(env, user.id));
  }
  if (pathname === '/api/projects' && method === 'POST') return handleCreateProject(request, env);

  let match = pathname.match(PROJECT_CHILD_ROUTE);
  if (match) {
    if (match[2] === 'tasks' && method === 'POST') return handleCreateTask(request, env, match[1]);
    if (match[2] === 'labels' && method === 'POST') return handleCreateLabel(request, env, match[1]);
    if (match[2] === 'modules' && method === 'POST') return handleCreateModule(request, env, match[1]);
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

export default {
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
