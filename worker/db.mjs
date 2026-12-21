// D1 (SQLite) schema and workspace helpers for the Cloudflare Workers version.
// All functions take the Workers `env` so they can use the `DB` D1 binding.

export const DEFAULT_LANES = [
  { name: 'Backlog', status: 'backlog' },
  { name: 'To Do', status: 'todo' },
  { name: 'In Progress', status: 'doing' },
  { name: 'Done', status: 'done' },
];

export const PROJECT_COLORS = {
  indigo: '#3e63dd',
  blue: '#2563eb',
  teal: '#0d9488',
  green: '#16a34a',
  orange: '#ea580c',
  rose: '#e11d48',
  purple: '#7c3aed',
  amber: '#d97706',
  cyan: '#0891b2',
  slate: '#64748b',
};

export const LABEL_COLORS = {
  blue: '#2563eb',
  indigo: '#3e63dd',
  teal: '#0d9488',
  green: '#16a34a',
  orange: '#ea580c',
  amber: '#d97706',
  red: '#dc2626',
  rose: '#e11d48',
  pink: '#db2777',
  purple: '#7c3aed',
  gray: '#64748b',
  slate: '#64748b',
};

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS user (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
  )`,
  'CREATE INDEX IF NOT EXISTS session_by_user ON session(user_id)',
  'CREATE INDEX IF NOT EXISTS session_by_expiry ON session(expires_at)',
  `CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'folder',
    color TEXT NOT NULL DEFAULT 'indigo',
    theme_colors TEXT NOT NULL DEFAULT '',
    theme_mode TEXT NOT NULL DEFAULT 'auto',
    theme_intensity INTEGER NOT NULL DEFAULT 50,
    theme_grain INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS project_key_by_owner ON project(owner_id, key)',
  'CREATE INDEX IF NOT EXISTS project_by_owner ON project(owner_id, sort_order)',
  `CREATE TABLE IF NOT EXISTS lane (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('backlog', 'todo', 'doing', 'done')),
    sort_order INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS lane_by_project ON lane(project_id, sort_order)',
  `CREATE TABLE IF NOT EXISTS label (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'blue',
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS label_name_by_project ON label(project_id, name)',
  `CREATE TABLE IF NOT EXISTS module (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS module_name_by_project ON module(project_id, name)',
  `CREATE TABLE IF NOT EXISTS task (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    lane_id TEXT NOT NULL REFERENCES lane(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'none',
    due_date TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    completed_at INTEGER,
    archived_at INTEGER,
    module_id TEXT REFERENCES module(id) ON DELETE SET NULL,
    UNIQUE(project_id, number)
  )`,
  'CREATE INDEX IF NOT EXISTS task_by_project ON task(project_id, sort_order)',
  'CREATE INDEX IF NOT EXISTS task_by_lane ON task(lane_id, sort_order)',
  `CREATE TABLE IF NOT EXISTS task_label (
    task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES label(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
  )`,
  'CREATE INDEX IF NOT EXISTS task_label_by_label ON task_label(label_id)',
  `CREATE TABLE IF NOT EXISTS task_history (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL DEFAULT '',
    field TEXT NOT NULL,
    old_value TEXT NOT NULL DEFAULT '',
    new_value TEXT NOT NULL DEFAULT ''
  )`,
  'CREATE INDEX IF NOT EXISTS task_history_by_task ON task_history(task_id, seq)',
  `CREATE TABLE IF NOT EXISTS rate_limit (
    key TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS rate_limit_by_key ON rate_limit(key, at)',
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

let schemaReady = false;

export async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA_STATEMENTS.map((sql) => env.DB.prepare(sql)));
  schemaReady = true;
}

export function normalizeKey(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function uniqueKey(base, existing) {
  if (!existing.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, 4)}${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base.slice(0, 3)}${Math.floor(Math.random() * 900 + 100)}`;
}

export function projectKeyFromName(name, existing) {
  const words = String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  let base = '';
  if (words.length > 1) base = words.map((w) => w[0]).join('').slice(0, 4);
  else if (words.length === 1) base = words[0].slice(0, 4);
  if (base.length < 2) base = (words[0] || 'SPACE').slice(0, 4);
  if (!base) base = 'SPACE';
  return uniqueKey(base, existing);
}

async function existingKeys(env, userId) {
  const { results } = await env.DB.prepare('SELECT key FROM project WHERE owner_id = ?').bind(userId).all();
  return new Set(results.map((r) => r.key));
}

async function nextProjectSort(env, userId) {
  const row = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM project WHERE owner_id = ?').bind(userId).first();
  return (row?.m ?? -1) + 1;
}

export async function createProject(env, userId, { name, color = 'indigo', icon = 'folder' }) {
  const existing = await existingKeys(env, userId);
  const key = projectKeyFromName(name, existing);
  const colorName = Object.hasOwn(PROJECT_COLORS, color) ? color : 'indigo';
  const themeColors = PROJECT_COLORS[colorName];
  const projectId = crypto.randomUUID();
  const now = Date.now();
  const sort = await nextProjectSort(env, userId);
  const statements = [
    env.DB.prepare(`
      INSERT INTO project (id, owner_id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
      VALUES (?, ?, ?, ?, '', ?, ?, ?, 'auto', 50, 0, ?, ?)
    `).bind(projectId, userId, key, name, icon || 'folder', colorName, themeColors, sort, now),
    ...DEFAULT_LANES.map((lane, i) => env.DB.prepare('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)').bind(crypto.randomUUID(), projectId, lane.name, lane.status, i)),
  ];
  await env.DB.batch(statements);
  return { id: projectId, key, name, color: colorName, themeColors, icon: icon || 'folder', createdAt: now };
}

export async function createLabel(env, projectId, { name, color = 'blue' }) {
  const colorName = Object.hasOwn(LABEL_COLORS, color) ? color : 'blue';
  const row = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM label WHERE project_id = ?').bind(projectId).first();
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)')
    .bind(id, projectId, name, colorName, (row?.m ?? -1) + 1).run();
  return { id, name, color: colorName };
}

export async function createModule(env, projectId, { name, description = '' }) {
  const row = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM module WHERE project_id = ?').bind(projectId).first();
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)')
    .bind(id, projectId, name, description, (row?.m ?? -1) + 1).run();
  return { id, name, description };
}

export async function createStarterWorkspace(env, userId) {
  const project = await createProject(env, userId, { name: 'My Board', color: 'indigo' });
  const { results: lanes } = await env.DB.prepare('SELECT id, name, status FROM lane WHERE project_id = ? ORDER BY sort_order').bind(project.id).all();
  const laneByStatus = new Map(lanes.map((l) => [l.status, l]));
  const label = await createLabel(env, project.id, { name: 'Getting started', color: 'green' });
  const actor = 'OpenBoard Web';
  const now = Date.now();

  const starterTasks = [
    {
      title: "Plan this week's priorities",
      lane: 'todo',
      priority: 'high',
      label: true,
      notes: '**Goal:** Get the most important work onto the board first.\n\n- Drag cards between lanes on desktop\n- Or open a card and change its lane, priority, or labels\n- Press \u2318K (Ctrl K) to search everything',
    },
    {
      title: 'Add notes and keywords to a task',
      lane: 'todo',
      priority: 'medium',
      label: false,
      notes: 'Open any card to write Markdown notes, set a priority, module, and due date.\n\nEvery change is kept in **History** on the task panel.',
    },
    {
      title: 'Create a space for your next project',
      lane: 'backlog',
      priority: 'low',
      label: false,
      notes: 'Use **New space** in the sidebar to keep projects apart. Each space gets its own board, lanes, labels, modules, and accent color.',
    },
  ];

  const statements = [];
  starterTasks.forEach((t, index) => {
    const lane = laneByStatus.get(t.lane) || lanes[0];
    const id = crypto.randomUUID();
    const at = now + index;
    statements.push(env.DB.prepare(`
      INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `).bind(id, project.id, lane.id, index + 1, t.title, t.notes, t.priority, index, at));
    const addHistory = (offset, field, oldValue, newValue) => statements.push(
      env.DB.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)').bind(id, at + offset, actor, field, oldValue, newValue),
    );
    addHistory(0, 'created', '', lane.name);
    addHistory(1, 'notes', '', t.notes.slice(0, 200));
    addHistory(1, 'priority', 'No priority', t.priority.charAt(0).toUpperCase() + t.priority.slice(1));
    if (t.label) {
      statements.push(env.DB.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').bind(id, label.id));
      addHistory(1, 'labels', '', label.name);
    }
  });
  await env.DB.batch(statements);
  return project;
}

/* ------------------------------------------------------------------ */
/* Import OpenBoard projects from a seed / export                      */
/* ------------------------------------------------------------------ */

function shortText(value, max = 200) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export async function importProjects(env, userId, projects, { replace = false, actorFallback = 'import' } = {}) {
  const summary = [];
  const now = Date.now();

  for (const sp of projects || []) {
    const name = String(sp.name || 'Imported space').slice(0, 80);
    const existing = await existingKeys(env, userId);
    let key = normalizeKey(sp.key);
    if (!key) key = projectKeyFromName(name, existing);
    const existingRow = await env.DB.prepare('SELECT id FROM project WHERE owner_id = ? AND key = ?').bind(userId, key).first();
    const statements = [];
    if (existingRow) {
      if (replace) {
        const id = existingRow.id;
        statements.push(
          env.DB.prepare('DELETE FROM task_history WHERE task_id IN (SELECT id FROM task WHERE project_id = ?)').bind(id),
          env.DB.prepare('DELETE FROM task_label WHERE task_id IN (SELECT id FROM task WHERE project_id = ?)').bind(id),
          env.DB.prepare('DELETE FROM task WHERE project_id = ?').bind(id),
          env.DB.prepare('DELETE FROM module WHERE project_id = ?').bind(id),
          env.DB.prepare('DELETE FROM label WHERE project_id = ?').bind(id),
          env.DB.prepare('DELETE FROM lane WHERE project_id = ?').bind(id),
          env.DB.prepare('DELETE FROM project WHERE id = ?').bind(id),
        );
      } else {
        key = uniqueKey(key, existing);
      }
    }

    const projectId = crypto.randomUUID();
    const color = Object.hasOwn(PROJECT_COLORS, sp.color) ? sp.color : 'indigo';
    const themeColors = /^#[0-9a-fA-F]{6}$/.test(sp.themeColors || '') ? sp.themeColors : PROJECT_COLORS[color];
    const sort = await nextProjectSort(env, userId);
    statements.push(env.DB.prepare(`
      INSERT INTO project (id, owner_id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      projectId, userId, key, name, String(sp.notes || '').slice(0, 4000), String(sp.icon || 'folder').slice(0, 40),
      color, themeColors, ['auto', 'light', 'dark'].includes(sp.themeMode) ? sp.themeMode : 'auto',
      Number.isFinite(sp.themeIntensity) ? sp.themeIntensity : 50, Number.isFinite(sp.themeGrain) ? sp.themeGrain : 0,
      sort, now,
    ));

    // Lanes
    const laneSeed = Array.isArray(sp.lanes) && sp.lanes.length ? sp.lanes : DEFAULT_LANES;
    const laneByName = new Map();
    const laneByStatus = new Map();
    laneSeed.forEach((lane, i) => {
      const status = ['backlog', 'todo', 'doing', 'done'].includes(lane.status) ? lane.status : 'todo';
      const laneName = String(lane.name || status).slice(0, 60);
      const id = crypto.randomUUID();
      statements.push(env.DB.prepare('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)').bind(id, projectId, laneName, status, i));
      laneByName.set(laneName.toLowerCase(), { id, name: laneName, status });
      if (!laneByStatus.has(status)) laneByStatus.set(status, { id, name: laneName, status });
    });

    // Labels
    const labelByName = new Map();
    (Array.isArray(sp.labels) ? sp.labels : []).forEach((label, i) => {
      const labelName = String(label.name || '').trim().slice(0, 50);
      if (!labelName) return;
      const colorName = Object.hasOwn(LABEL_COLORS, label.color) ? label.color : (/^#[0-9a-fA-F]{6}$/.test(label.color || '') ? label.color : 'blue');
      const id = crypto.randomUUID();
      statements.push(env.DB.prepare('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)').bind(id, projectId, labelName, colorName, i));
      labelByName.set(labelName.toLowerCase(), { id, name: labelName });
    });

    // Modules
    const moduleByName = new Map();
    (Array.isArray(sp.modules) ? sp.modules : []).forEach((mod, i) => {
      const modName = String(mod.name || '').trim().slice(0, 80);
      if (!modName) return;
      const id = crypto.randomUUID();
      statements.push(env.DB.prepare('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)').bind(id, projectId, modName, String(mod.description || '').slice(0, 1000), i));
      moduleByName.set(modName.toLowerCase(), { id, name: modName });
    });

    // Tasks
    const rawTasks = Array.isArray(sp.tasks) ? sp.tasks : [];
    const usedNumbers = new Set();
    let nextNumber = rawTasks.reduce((max, t) => Math.max(max, Number.isInteger(t.number) ? t.number : 0), 0) + 1;
    const priorities = ['none', 'low', 'medium', 'high', 'urgent'];

    rawTasks.forEach((t, index) => {
      let number = Number.isInteger(t.number) && t.number > 0 ? t.number : nextNumber;
      if (usedNumbers.has(number)) number = nextNumber;
      usedNumbers.add(number);
      nextNumber = Math.max(nextNumber, number + 1);

      const status = ['backlog', 'todo', 'doing', 'done'].includes(t.status)
        ? t.status
        : laneByName.get(String(t.lane || '').toLowerCase())?.status || 'todo';
      const lane = (t.lane && laneByName.get(String(t.lane).toLowerCase()))
        || (t.laneStatus && laneByStatus.get(t.laneStatus))
        || laneByStatus.get(status)
        || laneByStatus.values().next().value;

      const title = String(t.title || 'Untitled task').slice(0, 200);
      const notes = String(t.notes || '').slice(0, 20000);
      const priority = priorities.includes(t.priority) ? t.priority : 'none';
      const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate || '') ? t.dueDate : null;
      const createdAt = Number.isFinite(t.createdAt) ? t.createdAt : now;
      const completedAt = Number.isFinite(t.completedAt) ? t.completedAt : (status === 'done' ? createdAt : null);
      const archivedAt = Number.isFinite(t.archivedAt) ? t.archivedAt : null;
      const taskId = crypto.randomUUID();
      const mod = t.module ? moduleByName.get(String(t.module).toLowerCase()) : null;

      statements.push(env.DB.prepare(`
        INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(taskId, projectId, lane.id, number, title, notes, priority, dueDate, index, createdAt, completedAt, archivedAt, mod ? mod.id : null));

      for (const labelName of Array.isArray(t.labels) ? t.labels : []) {
        const label = labelByName.get(String(labelName).toLowerCase());
        if (label) statements.push(env.DB.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)').bind(taskId, label.id));
      }

      const history = Array.isArray(t.history) ? t.history : [];
      if (!history.length) {
        statements.push(env.DB.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)').bind(taskId, createdAt, actorFallback, 'created', '', lane.name));
      } else {
        for (const h of history.slice(0, 200)) {
          statements.push(env.DB.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)').bind(
            taskId, Number.isFinite(h.at) ? h.at : createdAt, String(h.actor || actorFallback).slice(0, 40),
            String(h.field || 'change').slice(0, 30), shortText(h.oldValue, 300), shortText(h.newValue, 300),
          ));
        }
      }
    });

    await env.DB.batch(statements);
    summary.push({ id: projectId, key, name, tasks: rawTasks.length });
  }

  return summary;
}
