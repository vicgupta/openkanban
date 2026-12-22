// Shared board engine for OpenKanban.
// Feature note: what the UI calls a "Group" is stored in SQLite tables/columns named
// `module` / `module_id` for backward compatibility with existing databases and Durable Objects.
// Runs synchronously on top of a tiny adapter so the same code powers:
//   - Node: one SQLite file per user (via node:sqlite)
//   - Cloudflare Workers: one SQLite-backed Durable Object per user
//
// Adapter interface:
//   db.all(sql, params?) -> row[]
//   db.get(sql, params?) -> row | null
//   db.run(sql, params?) -> { changes }
//   db.transaction(fn)   -> fn() wrapped in a transaction

export class BoardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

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

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
export const PRIORITY_LABELS = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

// Schema for ONE user's SQLite database.
export const BOARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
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
  'CREATE INDEX IF NOT EXISTS project_by_sort ON project(sort_order)',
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
];

export function ensureBoardSchema(db) {
  for (const sql of BOARD_SCHEMA) db.run(sql, []);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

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

function cleanName(value, { required = false, max = 80, label = 'Name' } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new BoardError(400, `${label} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new BoardError(400, `${label} must be text.`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (required && !name) throw new BoardError(400, `${label} is required.`);
  if (name.length > max) throw new BoardError(400, `${label} must be ${max} characters or fewer.`);
  return name;
}

function cleanTitle(value) {
  if (typeof value !== 'string') throw new BoardError(400, 'Title is required.');
  const title = value.trim().replace(/[ \t]+/g, ' ');
  if (!title) throw new BoardError(400, 'Title is required.');
  if (title.length > 200) throw new BoardError(400, 'Title must be 200 characters or fewer.');
  return title;
}

function cleanNotes(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new BoardError(400, 'Notes must be text.');
  if (value.length > 20000) throw new BoardError(400, 'Notes must be 20,000 characters or fewer.');
  return value.replace(/\r\n?/g, '\n');
}

function cleanPriority(value) {
  if (!PRIORITIES.includes(value)) throw new BoardError(400, 'Choose a valid priority.');
  return value;
}

function cleanDueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BoardError(400, 'Due date must be a date like 2026-12-31.');
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new BoardError(400, 'Due date is not a real calendar date.');
  return value;
}

function shortText(value, max = 240) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function addHistory(db, taskId, actor, at, field, oldValue, newValue) {
  db.run('INSERT INTO task_history (task_id, at, actor, field, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)', [
    taskId, at, actor, field, String(oldValue ?? ''), String(newValue ?? ''),
  ]);
}

function existingKeys(db) {
  return new Set(db.all('SELECT key FROM project', []).map((r) => r.key));
}

function nextProjectSort(db) {
  return (db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM project', [])?.m ?? -1) + 1;
}

function getProjectRow(db, projectId) {
  const project = db.get('SELECT * FROM project WHERE id = ?', [String(projectId)]);
  if (!project) throw new BoardError(404, 'Space not found.');
  return project;
}

function getTaskRow(db, taskId) {
  const task = db.get('SELECT * FROM task WHERE id = ?', [String(taskId)]);
  if (!task) throw new BoardError(404, 'Task not found.');
  return task;
}

function resolveLane(db, projectId, laneId, { allowDefault = false } = {}) {
  if (laneId === undefined || laneId === null || laneId === '') {
    if (!allowDefault) throw new BoardError(400, 'Choose a lane.');
    const lane = db.get("SELECT * FROM lane WHERE project_id = ? ORDER BY CASE status WHEN 'todo' THEN 0 ELSE 1 END, sort_order LIMIT 1", [projectId]);
    if (!lane) throw new BoardError(400, 'This space has no lanes.');
    return lane;
  }
  const lane = db.get('SELECT * FROM lane WHERE id = ? AND project_id = ?', [String(laneId), projectId]);
  if (!lane) throw new BoardError(400, 'That lane does not exist in this space.');
  return lane;
}

function resolveGroup(db, projectId, groupId) {
  if (groupId === undefined || groupId === null || groupId === '') return null;
  const mod = db.get('SELECT * FROM module WHERE id = ? AND project_id = ?', [String(groupId), projectId]);
  if (!mod) throw new BoardError(400, 'That group does not exist in this space.');
  return mod;
}

function resolveLabels(db, projectId, labelIds) {
  if (labelIds === undefined || labelIds === null) return [];
  if (!Array.isArray(labelIds)) throw new BoardError(400, 'Labels must be a list.');
  const ids = [...new Set(labelIds.map(String))];
  if (ids.length > 30) throw new BoardError(400, 'Too many labels on one task.');
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.all(`SELECT * FROM label WHERE project_id = ? AND id IN (${placeholders}) ORDER BY sort_order`, [projectId, ...ids]);
  if (rows.length !== ids.length) throw new BoardError(400, 'One or more labels do not exist in this space.');
  return rows;
}

/* ------------------------------------------------------------------ */
/* Reader                                                             */
/* ------------------------------------------------------------------ */

export function readBoard(db) {
  const projects = db.all('SELECT * FROM project ORDER BY sort_order, created_at', []);

  const out = projects.map((p) => {
    const lanes = db.all('SELECT id, name, status, sort_order FROM lane WHERE project_id = ? ORDER BY sort_order', [p.id]);
    const labels = db.all('SELECT id, name, color, sort_order FROM label WHERE project_id = ? ORDER BY sort_order', [p.id]);
    const groups = db.all('SELECT id, name, description, sort_order FROM module WHERE project_id = ? ORDER BY sort_order', [p.id]);
    const tasks = db.all('SELECT id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id FROM task WHERE project_id = ? ORDER BY sort_order, number', [p.id]);
    const taskLabelRows = db.all('SELECT tl.task_id, tl.label_id FROM task_label tl JOIN task t ON t.id = tl.task_id WHERE t.project_id = ?', [p.id]);
    const historyRows = db.all('SELECT h.seq, h.task_id, h.at, h.actor, h.field, h.old_value, h.new_value FROM task_history h JOIN task t ON t.id = h.task_id WHERE t.project_id = ? ORDER BY h.seq', [p.id]);

    const labelById = new Map(labels.map((l) => [l.id, l]));
    const groupById = new Map(groups.map((m) => [m.id, m]));
    const laneById = new Map(lanes.map((l) => [l.id, l]));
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
      groups: groups.map((m) => ({ id: m.id, name: m.name, description: m.description || '' })),
      // Legacy alias kept so clients with a cached pre-rename JS bundle keep working.
      modules: groups.map((m) => ({ id: m.id, name: m.name, description: m.description || '' })),
      tasks: tasks.map((t) => {
        const group = t.module_id ? groupById.get(t.module_id) : null;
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
          groupId: t.module_id || null,
          groupName: group ? group.name : null,
          // Legacy aliases for clients cached before the Module → Group rename.
          moduleId: t.module_id || null,
          moduleName: group ? group.name : null,
          labels: (labelsByTask.get(t.id) || []).map((id) => labelById.get(id)).filter(Boolean).map((l) => ({ id: l.id, name: l.name, color: l.color })),
          history: historyByTask.get(t.id) || [],
        };
      }),
    };
  });

  return { generatedAt: Date.now(), projects: out };
}

/* ------------------------------------------------------------------ */
/* Projects, labels, modules                                          */
/* ------------------------------------------------------------------ */

function insertProject(db, { name, color = 'indigo', icon = 'folder' }) {
  const key = projectKeyFromName(name, existingKeys(db));
  const colorName = Object.hasOwn(PROJECT_COLORS, color) ? color : 'indigo';
  const themeColors = PROJECT_COLORS[colorName];
  const projectId = crypto.randomUUID();
  const now = Date.now();
  const sort = nextProjectSort(db);
  db.run(`
    INSERT INTO project (id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
    VALUES (?, ?, ?, '', ?, ?, ?, 'auto', 50, 0, ?, ?)
  `, [projectId, key, name, icon || 'folder', colorName, themeColors, sort, now]);
  for (let i = 0; i < DEFAULT_LANES.length; i += 1) {
    const lane = DEFAULT_LANES[i];
    db.run('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)', [crypto.randomUUID(), projectId, lane.name, lane.status, i]);
  }
  return { id: projectId, key, name, color: colorName, themeColors, icon: icon || 'folder', createdAt: now };
}

export function createProject(db, input) {
  const name = cleanName(input.name, { required: true, max: 80, label: 'Space name' });
  const color = Object.hasOwn(PROJECT_COLORS, input.color) ? input.color : 'indigo';
  return db.transaction(() => insertProject(db, { name, color, icon: input.icon }));
}

function insertLabel(db, projectId, { name, color = 'blue' }) {
  const colorName = Object.hasOwn(LABEL_COLORS, color) ? color : 'blue';
  const sort = (db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM label WHERE project_id = ?', [projectId])?.m ?? -1) + 1;
  const id = crypto.randomUUID();
  db.run('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)', [id, projectId, name, colorName, sort]);
  return { id, name, color: colorName };
}

export function createLabel(db, projectId, input) {
  const project = getProjectRow(db, projectId);
  const name = cleanName(input.name, { required: true, max: 40, label: 'Label name' });
  const color = Object.hasOwn(LABEL_COLORS, input.color) ? input.color : 'blue';
  return db.transaction(() => {
    const dup = db.get('SELECT id FROM label WHERE project_id = ? AND lower(name) = lower(?)', [project.id, name]);
    if (dup) throw new BoardError(409, 'A label with that name already exists in this space.');
    return insertLabel(db, project.id, { name, color });
  });
}

function insertGroup(db, projectId, { name, description = '' }) {
  const sort = (db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM module WHERE project_id = ?', [projectId])?.m ?? -1) + 1;
  const id = crypto.randomUUID();
  db.run('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)', [id, projectId, name, description, sort]);
  return { id, name, description };
}

export function createGroup(db, projectId, input) {
  const project = getProjectRow(db, projectId);
  const name = cleanName(input.name, { required: true, max: 80, label: 'Group name' });
  const description = cleanName(input.description, { required: false, max: 500, label: 'Description' });
  return db.transaction(() => {
    const dup = db.get('SELECT id FROM module WHERE project_id = ? AND lower(name) = lower(?)', [project.id, name]);
    if (dup) throw new BoardError(409, 'A group with that name already exists in this space.');
    return insertGroup(db, project.id, { name, description });
  });
}

/* ------------------------------------------------------------------ */
/* Tasks                                                              */
/* ------------------------------------------------------------------ */

export function createTask(db, projectId, body, actor = 'web') {
  const project = getProjectRow(db, projectId);
  const title = cleanTitle(body.title);
  const notes = cleanNotes(body.notes ?? '');
  const priority = body.priority === undefined || body.priority === null ? 'none' : cleanPriority(body.priority);
  const dueDate = cleanDueDate(body.dueDate ?? null);

  return db.transaction(() => {
    const lane = resolveLane(db, project.id, body.laneId, { allowDefault: true });
    const groupInput = Object.hasOwn(body, 'groupId') ? body.groupId : body.moduleId;
    const groupRow = resolveGroup(db, project.id, groupInput ?? null);
    const labelRows = resolveLabels(db, project.id, body.labelIds ?? []);
    const number = (db.get('SELECT COALESCE(MAX(number), 0) AS m FROM task WHERE project_id = ?', [project.id])?.m ?? 0) + 1;
    const sort = (db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM task WHERE project_id = ?', [project.id])?.m ?? -1) + 1;
    const taskId = crypto.randomUUID();
    const now = Date.now();
    db.run(`
      INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, module_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [taskId, project.id, lane.id, number, title, notes, priority, dueDate, sort, now, lane.status === 'done' ? now : null, groupRow ? groupRow.id : null]);
    for (const label of labelRows) {
      db.run('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)', [taskId, label.id]);
    }
    addHistory(db, taskId, actor, now, 'created', '', lane.name);
    if (notes.trim()) addHistory(db, taskId, actor, now + 1, 'notes', '', shortText(notes));
    if (priority !== 'none') addHistory(db, taskId, actor, now + 1, 'priority', 'No priority', PRIORITY_LABELS[priority]);
    if (groupRow) addHistory(db, taskId, actor, now + 1, 'group', '', groupRow.name);
    if (labelRows.length) addHistory(db, taskId, actor, now + 1, 'labels', '', labelRows.map((l) => l.name).join(', '));
    return { task: { id: taskId, displayId: `${project.key}-${number}`, number } };
  });
}

export function updateTask(db, taskId, body, actor = 'web') {
  const task = getTaskRow(db, taskId);
  const project = getProjectRow(db, task.project_id);

  return db.transaction(() => {
    const oldLane = db.get('SELECT * FROM lane WHERE id = ?', [task.lane_id]);
    const oldGroup = task.module_id ? db.get('SELECT * FROM module WHERE id = ?', [task.module_id]) : null;
    const oldLabels = db.all('SELECT l.id, l.name FROM task_label tl JOIN label l ON l.id = tl.label_id WHERE tl.task_id = ? ORDER BY l.sort_order', [task.id]);

    const updates = {};
    const history = [];
    const now = Date.now();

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
      const lane = resolveLane(db, project.id, body.laneId);
      if (lane.id !== task.lane_id) {
        updates.lane_id = lane.id;
        if (lane.status === 'done' && !task.completed_at) updates.completed_at = now;
        if (lane.status !== 'done' && task.completed_at) updates.completed_at = null;
        history.push(['status', oldLane ? oldLane.name : '', lane.name]);
      }
    }
    if (Object.hasOwn(body, 'groupId') || Object.hasOwn(body, 'moduleId')) {
      const groupValue = Object.hasOwn(body, 'groupId') ? body.groupId : body.moduleId;
      const group = resolveGroup(db, project.id, groupValue);
      const newId = group ? group.id : null;
      if (newId !== (task.module_id || null)) {
        updates.module_id = newId;
        history.push(['group', oldGroup ? oldGroup.name : '', group ? group.name : '']);
      }
    }
    if (Object.hasOwn(body, 'labelIds')) {
      const labels = resolveLabels(db, project.id, body.labelIds);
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

    if (!history.length) return { ok: true, changed: false };

    const sets = [];
    const params = [];
    if (Object.hasOwn(updates, 'title')) { sets.push('title = ?'); params.push(updates.title); }
    if (Object.hasOwn(updates, 'notes')) { sets.push('notes = ?'); params.push(updates.notes); }
    if (Object.hasOwn(updates, 'priority')) { sets.push('priority = ?'); params.push(updates.priority); }
    if (Object.hasOwn(updates, 'lane_id')) { sets.push('lane_id = ?'); params.push(updates.lane_id); }
    if (Object.hasOwn(updates, 'module_id')) { sets.push('module_id = ?'); params.push(updates.module_id); }
    if (Object.hasOwn(updates, 'dueDate')) { sets.push('due_date = ?'); params.push(updates.dueDate ?? null); }
    if (Object.hasOwn(updates, 'completed_at')) { sets.push('completed_at = ?'); params.push(updates.completed_at ?? null); }
    if (sets.length) db.run(`UPDATE task SET ${sets.join(', ')} WHERE id = ?`, [...params, task.id]);

    if (Object.hasOwn(updates, 'labelIds')) {
      db.run('DELETE FROM task_label WHERE task_id = ?', [task.id]);
      for (const labelId of updates.labelIds) {
        db.run('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)', [task.id, labelId]);
      }
    }
    history.forEach(([field, oldValue, newValue], i) => {
      addHistory(db, task.id, actor, now + i, field, oldValue, newValue);
    });
    return { ok: true, changed: true };
  });
}

export function archiveTask(db, taskId, archived, actor = 'web') {
  const task = getTaskRow(db, taskId);
  if (archived && task.archived_at) return { ok: true, changed: false };
  if (!archived && !task.archived_at) return { ok: true, changed: false };
  return db.transaction(() => {
    const lane = db.get('SELECT name FROM lane WHERE id = ?', [task.lane_id]);
    const now = Date.now();
    db.run('UPDATE task SET archived_at = ? WHERE id = ?', [archived ? now : null, task.id]);
    addHistory(db, task.id, actor, now, archived ? 'archived' : 'restored', '', lane ? lane.name : '');
    return { ok: true, changed: true };
  });
}

export function deleteTask(db, taskId) {
  const task = getTaskRow(db, taskId);
  return db.transaction(() => {
    db.run('DELETE FROM task_history WHERE task_id = ?', [task.id]);
    db.run('DELETE FROM task_label WHERE task_id = ?', [task.id]);
    db.run('DELETE FROM task WHERE id = ?', [task.id]);
    return { ok: true };
  });
}

/* ------------------------------------------------------------------ */
/* Starter workspace + OpenBoard import                               */
/* ------------------------------------------------------------------ */

export function createStarterWorkspace(db) {
  return db.transaction(() => {
    const project = insertProject(db, { name: 'My Board', color: 'indigo', icon: 'folder' });
    const lanes = db.all('SELECT id, name, status FROM lane WHERE project_id = ? ORDER BY sort_order', [project.id]);
    const laneByStatus = new Map(lanes.map((l) => [l.status, l]));
    const label = insertLabel(db, project.id, { name: 'Getting started', color: 'green' });
    const actor = 'OpenKanban';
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
        notes: 'Open any card to write Markdown notes, set a priority, group, and due date.\n\nEvery change is kept in **History** on the task panel.',
      },
      {
        title: 'Create a space for your next project',
        lane: 'backlog',
        priority: 'low',
        label: false,
        notes: 'Use **New space** in the sidebar to keep projects apart. Each space gets its own board, lanes, labels, groups, and accent color.',
      },
    ];

    starterTasks.forEach((t, index) => {
      const lane = laneByStatus.get(t.lane) || lanes[0];
      const id = crypto.randomUUID();
      const at = now + index;
      db.run('INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)', [
        id, project.id, lane.id, index + 1, t.title, t.notes, t.priority, index, at,
      ]);
      addHistory(db, id, actor, at, 'created', '', lane.name);
      addHistory(db, id, actor, at + 1, 'notes', '', t.notes.slice(0, 200));
      addHistory(db, id, actor, at + 1, 'priority', 'No priority', t.priority.charAt(0).toUpperCase() + t.priority.slice(1));
      if (t.label) {
        db.run('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)', [id, label.id]);
        addHistory(db, id, actor, at + 1, 'labels', '', label.name);
      }
    });
    return project;
  });
}

export function importProjects(db, projects, { replace = false, actorFallback = 'import' } = {}) {
  const summary = [];
  const now = Date.now();

  for (const sp of projects || []) {
    const name = String(sp.name || 'Imported space').slice(0, 80);
    const result = db.transaction(() => {
      const existing = existingKeys(db);
      let key = normalizeKey(sp.key);
      if (!key) key = projectKeyFromName(name, existing);
      const existingRow = db.get('SELECT id FROM project WHERE key = ?', [key]);
      if (existingRow) {
        if (replace) {
          const id = existingRow.id;
          db.run('DELETE FROM task_history WHERE task_id IN (SELECT id FROM task WHERE project_id = ?)', [id]);
          db.run('DELETE FROM task_label WHERE task_id IN (SELECT id FROM task WHERE project_id = ?)', [id]);
          db.run('DELETE FROM task WHERE project_id = ?', [id]);
          db.run('DELETE FROM module WHERE project_id = ?', [id]);
          db.run('DELETE FROM label WHERE project_id = ?', [id]);
          db.run('DELETE FROM lane WHERE project_id = ?', [id]);
          db.run('DELETE FROM project WHERE id = ?', [id]);
        } else {
          key = uniqueKey(key, existing);
        }
      }

      const projectId = crypto.randomUUID();
      const color = Object.hasOwn(PROJECT_COLORS, sp.color) ? sp.color : 'indigo';
      const themeColors = /^#[0-9a-fA-F]{6}$/.test(sp.themeColors || '') ? sp.themeColors : PROJECT_COLORS[color];
      const sort = nextProjectSort(db);
      db.run(`
        INSERT INTO project (id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        projectId, key, name, String(sp.notes || '').slice(0, 4000), String(sp.icon || 'folder').slice(0, 40),
        color, themeColors, ['auto', 'light', 'dark'].includes(sp.themeMode) ? sp.themeMode : 'auto',
        Number.isFinite(sp.themeIntensity) ? sp.themeIntensity : 50, Number.isFinite(sp.themeGrain) ? sp.themeGrain : 0,
        sort, now,
      ]);

      const laneSeed = Array.isArray(sp.lanes) && sp.lanes.length ? sp.lanes : DEFAULT_LANES;
      const laneByName = new Map();
      const laneByStatus = new Map();
      laneSeed.forEach((lane, i) => {
        const status = ['backlog', 'todo', 'doing', 'done'].includes(lane.status) ? lane.status : 'todo';
        const laneName = String(lane.name || status).slice(0, 60);
        const id = crypto.randomUUID();
        db.run('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)', [id, projectId, laneName, status, i]);
        laneByName.set(laneName.toLowerCase(), { id, name: laneName, status });
        if (!laneByStatus.has(status)) laneByStatus.set(status, { id, name: laneName, status });
      });

      const labelByName = new Map();
      (Array.isArray(sp.labels) ? sp.labels : []).forEach((label, i) => {
        const labelName = String(label.name || '').trim().slice(0, 50);
        if (!labelName) return;
        const colorName = Object.hasOwn(LABEL_COLORS, label.color) ? label.color : (/^#[0-9a-fA-F]{6}$/.test(label.color || '') ? label.color : 'blue');
        const id = crypto.randomUUID();
        db.run('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)', [id, projectId, labelName, colorName, i]);
        labelByName.set(labelName.toLowerCase(), { id, name: labelName });
      });

      const groupByName = new Map();
      const groupSeed = Array.isArray(sp.groups) ? sp.groups : (Array.isArray(sp.modules) ? sp.modules : []);
      groupSeed.forEach((mod, i) => {
        const modName = String(mod.name || '').trim().slice(0, 80);
        if (!modName) return;
        const id = crypto.randomUUID();
        db.run('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)', [id, projectId, modName, String(mod.description || '').slice(0, 1000), i]);
        groupByName.set(modName.toLowerCase(), { id, name: modName });
      });

      const rawTasks = Array.isArray(sp.tasks) ? sp.tasks : [];
      const usedNumbers = new Set();
      let nextNumber = rawTasks.reduce((max, t) => Math.max(max, Number.isInteger(t.number) ? t.number : 0), 0) + 1;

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
        const priority = PRIORITIES.includes(t.priority) ? t.priority : 'none';
        const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate || '') ? t.dueDate : null;
        const createdAt = Number.isFinite(t.createdAt) ? t.createdAt : now;
        const completedAt = Number.isFinite(t.completedAt) ? t.completedAt : (status === 'done' ? createdAt : null);
        const archivedAt = Number.isFinite(t.archivedAt) ? t.archivedAt : null;
        const taskId = crypto.randomUUID();
        const groupName = t.group || t.module;
        const mod = groupName ? groupByName.get(String(groupName).toLowerCase()) : null;

        db.run(`
          INSERT INTO task (id, project_id, lane_id, number, title, notes, priority, due_date, sort_order, created_at, completed_at, archived_at, module_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [taskId, projectId, lane.id, number, title, notes, priority, dueDate, index, createdAt, completedAt, archivedAt, mod ? mod.id : null]);

        for (const labelName of Array.isArray(t.labels) ? t.labels : []) {
          const label = labelByName.get(String(labelName).toLowerCase());
          if (label) db.run('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)', [taskId, label.id]);
        }

        const history = Array.isArray(t.history) ? t.history : [];
        if (!history.length) {
          addHistory(db, taskId, actorFallback, createdAt, 'created', '', lane.name);
        } else {
          for (const h of history.slice(0, 200)) {
            addHistory(db, taskId, String(h.actor || actorFallback).slice(0, 40), Number.isFinite(h.at) ? h.at : createdAt, String(h.field || 'change').slice(0, 30), shortText(h.oldValue, 300), shortText(h.newValue, 300));
          }
        }
      });

      return { id: projectId, key, name, tasks: rawTasks.length };
    });
    summary.push(result);
  }

  return summary;
}
