// SQLite schema and workspace helpers for the hosted OpenBoard Web app.
// Uses Node's built-in node:sqlite (Node 22.5+). One database file holds users,
// sessions, and every user's projects, tasks, labels, modules, and history.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

const SCHEMA = `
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

CREATE TABLE IF NOT EXISTS project (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS project_key_by_owner ON project(owner_id, key);
CREATE INDEX IF NOT EXISTS project_by_owner ON project(owner_id, sort_order);

CREATE TABLE IF NOT EXISTS lane (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('backlog', 'todo', 'doing', 'done')),
  sort_order INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lane_by_project ON lane(project_id, sort_order);

CREATE TABLE IF NOT EXISTS label (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'blue',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS label_name_by_project ON label(project_id, name);

CREATE TABLE IF NOT EXISTS module (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS module_name_by_project ON module(project_id, name);

CREATE TABLE IF NOT EXISTS task (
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
);
CREATE INDEX IF NOT EXISTS task_by_project ON task(project_id, sort_order);
CREATE INDEX IF NOT EXISTS task_by_lane ON task(lane_id, sort_order);

CREATE TABLE IF NOT EXISTS task_label (
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES label(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);
CREATE INDEX IF NOT EXISTS task_label_by_label ON task_label(label_id);

CREATE TABLE IF NOT EXISTS task_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  field TEXT NOT NULL,
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_history_by_task ON task_history(task_id, seq);
`;

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  }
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

export function uniqueProjectKey(db, userId, base) {
  const rows = db.prepare('SELECT key FROM project WHERE owner_id = ?').all(userId);
  const existing = new Set(rows.map((r) => r.key));
  const normalized = normalizeKey(base) || 'SPACE';
  return existing.has(normalized) ? uniqueKey(normalized, existing) : normalized;
}

function nextProjectSort(db, userId) {
  const row = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max FROM project WHERE owner_id = ?').get(userId);
  return (row?.max ?? -1) + 1;
}

export function createProject(db, userId, { name, color = 'indigo', icon = 'folder' }) {
  const colorName = Object.hasOwn(PROJECT_COLORS, color) ? color : 'indigo';
  const projectId = randomUUID();
  const key = projectKeyFromName(name, new Set(db.prepare('SELECT key FROM project WHERE owner_id = ?').all(userId).map((r) => r.key)));
  const now = Date.now();
  const project = {
    id: projectId,
    key,
    name,
    color: colorName,
    themeColors: PROJECT_COLORS[colorName],
    icon: icon || 'folder',
    createdAt: now,
  };
  transaction(db, () => {
    db.prepare(`
      INSERT INTO project (id, owner_id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
      VALUES (?, ?, ?, ?, '', ?, ?, ?, 'auto', 50, 0, ?, ?)
    `).run(projectId, userId, key, name, project.icon, colorName, project.themeColors, nextProjectSort(db, userId), now);
    DEFAULT_LANES.forEach((lane, i) => {
      db.prepare('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), projectId, lane.name, lane.status, i);
    });
  });
  return project;
}

export function createLabel(db, projectId, { name, color = 'blue' }) {
  const colorName = Object.hasOwn(LABEL_COLORS, color) ? color : 'blue';
  const id = randomUUID();
  const sort = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max FROM label WHERE project_id = ?').get(projectId)?.max ?? -1) + 1;
  db.prepare('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)')
    .run(id, projectId, name, colorName, sort);
  return { id, name, color: colorName };
}

export function createModule(db, projectId, { name, description = '' }) {
  const id = randomUUID();
  const sort = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS max FROM module WHERE project_id = ?').get(projectId)?.max ?? -1) + 1;
  db.prepare('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)')
    .run(id, projectId, name, description, sort);
  return { id, name, description };
}

/* ------------------------------------------------------------------ */
/* Starter workspace for a new account                                 */
/* ------------------------------------------------------------------ */

export function createStarterWorkspace(db, userId) {
  const project = createProject(db, userId, { name: 'My Board', color: 'indigo' });
  const lanes = db.prepare('SELECT id, name, status FROM lane WHERE project_id = ? ORDER BY sort_order').all(project.id);
  const laneByStatus = new Map(lanes.map((l) => [l.status, l]));
  const label = createLabel(db, project.id, { name: 'Getting started', color: 'green' });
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

  transaction(db, () => {
    starterTasks.forEach((t, index) => {
      const lane = laneByStatus.get(t.lane) || lanes[0];
      const id = randomUUID();
      const at = now + index;
      db.prepare(`
        INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(id, project.id, lane.id, index + 1, t.title, t.notes, t.priority, index, at);
      const addHistory = db.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)');
      addHistory.run(id, at, actor, 'created', '', lane.name);
      addHistory.run(id, at + 1, actor, 'notes', '', t.notes.slice(0, 200));
      addHistory.run(id, at + 1, actor, 'priority', 'No priority', t.priority.charAt(0).toUpperCase() + t.priority.slice(1));
      if (t.label) {
        db.prepare('INSERT INTO task_label (task_id, label_id) VALUES (?, ?)').run(id, label.id);
        addHistory.run(id, at + 1, actor, 'labels', '', label.name);
      }
    });
  });

  return project;
}

/* ------------------------------------------------------------------ */
/* Import projects from an OpenBoard export / seed                     */
/* ------------------------------------------------------------------ */

function shortText(value, max = 200) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function importProjects(db, userId, projects, { replace = false, actorFallback = 'import' } = {}) {
  const summary = [];
  const now = Date.now();

  transaction(db, () => {
    for (const sp of projects || []) {
      const name = String(sp.name || 'Imported space').slice(0, 80);
      let key = normalizeKey(sp.key);
      if (!key) key = projectKeyFromName(name, new Set(db.prepare('SELECT key FROM project WHERE owner_id = ?').all(userId).map((r) => r.key)));
      const existing = db.prepare('SELECT id FROM project WHERE owner_id = ? AND key = ?').get(userId, key);
      if (existing) {
        if (replace) db.prepare('DELETE FROM project WHERE id = ?').run(existing.id);
        else key = uniqueProjectKey(db, userId, key);
      }

      const projectId = randomUUID();
      const color = Object.hasOwn(PROJECT_COLORS, sp.color) ? sp.color : 'indigo';
      const themeColors = /^#[0-9a-fA-F]{6}$/.test(sp.themeColors || '') ? sp.themeColors : PROJECT_COLORS[color];
      db.prepare(`
        INSERT INTO project (id, owner_id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        projectId, userId, key, name, String(sp.notes || '').slice(0, 4000), String(sp.icon || 'folder').slice(0, 40),
        color, themeColors, ['auto', 'light', 'dark'].includes(sp.themeMode) ? sp.themeMode : 'auto',
        Number.isFinite(sp.themeIntensity) ? sp.themeIntensity : 50, Number.isFinite(sp.themeGrain) ? sp.themeGrain : 0,
        nextProjectSort(db, userId), now,
      );

      // Lanes
      const laneSeed = Array.isArray(sp.lanes) && sp.lanes.length ? sp.lanes : DEFAULT_LANES;
      const laneByName = new Map();
      const laneByStatus = new Map();
      laneSeed.forEach((lane, i) => {
        const status = ['backlog', 'todo', 'doing', 'done'].includes(lane.status) ? lane.status : 'todo';
        const laneName = String(lane.name || status).slice(0, 60);
        const id = randomUUID();
        db.prepare('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)')
          .run(id, projectId, laneName, status, i);
        laneByName.set(laneName.toLowerCase(), { id, name: laneName, status });
        if (!laneByStatus.has(status)) laneByStatus.set(status, { id, name: laneName, status });
      });

      // Labels
      const labelByName = new Map();
      (Array.isArray(sp.labels) ? sp.labels : []).forEach((label, i) => {
        const labelName = String(label.name || '').trim().slice(0, 50);
        if (!labelName) return;
        const colorName = Object.hasOwn(LABEL_COLORS, label.color) ? label.color : /^#[0-9a-fA-F]{6}$/.test(label.color || '') ? label.color : 'blue';
        // Imported hex label colors are allowed through as hex.
        const id = randomUUID();
        db.prepare('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)')
          .run(id, projectId, labelName, colorName, i);
        labelByName.set(labelName.toLowerCase(), { id, name: labelName });
      });

      // Modules
      const moduleByName = new Map();
      (Array.isArray(sp.modules) ? sp.modules : []).forEach((mod, i) => {
        const modName = String(mod.name || '').trim().slice(0, 80);
        if (!modName) return;
        const id = randomUUID();
        db.prepare('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)')
          .run(id, projectId, modName, String(mod.description || '').slice(0, 1000), i);
        moduleByName.set(modName.toLowerCase(), { id, name: modName });
      });

      // Tasks
      const rawTasks = Array.isArray(sp.tasks) ? sp.tasks : [];
      const usedNumbers = new Set();
      let nextNumber = rawTasks.reduce((max, t) => Math.max(max, Number.isInteger(t.number) ? t.number : 0), 0) + 1;
      const insertTask = db.prepare(`
        INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const addHistory = db.prepare('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)');
      const addTaskLabel = db.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)');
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
        const completedAt = Number.isFinite(t.completedAt) ? t.completedAt : status === 'done' ? createdAt : null;
        const archivedAt = Number.isFinite(t.archivedAt) ? t.archivedAt : null;
        const taskId = randomUUID();
        const mod = t.module ? moduleByName.get(String(t.module).toLowerCase()) : null;

        insertTask.run(taskId, projectId, lane.id, number, title, notes, priority, dueDate, index, createdAt, completedAt, archivedAt, mod ? mod.id : null);

        for (const labelName of Array.isArray(t.labels) ? t.labels : []) {
          const label = labelByName.get(String(labelName).toLowerCase());
          if (label) addTaskLabel.run(taskId, label.id);
        }

        const history = Array.isArray(t.history) ? t.history : [];
        if (!history.length) {
          addHistory.run(taskId, createdAt, actorFallback, 'created', '', lane.name);
        } else {
          for (const h of history.slice(0, 200)) {
            addHistory.run(
              taskId, Number.isFinite(h.at) ? h.at : createdAt, String(h.actor || actorFallback).slice(0, 40),
              String(h.field || 'change').slice(0, 30), shortText(h.oldValue, 300), shortText(h.newValue, 300),
            );
          }
        }
      });

      summary.push({ id: projectId, key, name, tasks: rawTasks.length });
    }
  });

  return summary;
}
