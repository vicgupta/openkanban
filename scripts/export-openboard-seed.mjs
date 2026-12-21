#!/usr/bin/env node
// Export OpenBoard projects from a local OpenBoard SQLite database into a portable seed JSON.
// Usage: node scripts/export-openboard-seed.mjs [--db PATH] [--project KEY] [--out seed/kanesy.json]

import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dbPath = arg('db', path.join(os.homedir(), 'Library', 'Application Support', 'OpenBoard', 'OpenBoard.sqlite'));
const onlyProject = arg('project', null);
const outPath = path.resolve(ROOT, arg('out', 'seed/kanesy.json'));

const db = new DatabaseSync(dbPath, { readOnly: true });

const projects = db.prepare(`
  SELECT id, key, name, notes, icon, color, theme_colors, theme_mode, theme_intensity, theme_grain, sort_order
  FROM project WHERE archived = 0 ORDER BY sort_order, created_at
`).all();
const lanes = db.prepare('SELECT id, project_id, name, status, sort_order FROM lane ORDER BY sort_order').all();
const labels = db.prepare('SELECT id, project_id, name, color, sort_order FROM label ORDER BY sort_order').all();
const modules = db.prepare('SELECT id, project_id, name, description, sort_order FROM module WHERE archived = 0 ORDER BY sort_order').all();
const tasks = db.prepare(`
  SELECT id, project_id, lane_id, number, title, notes, status, priority, due_date, sort_order,
         created_at, completed_at, archived_at, module_id
  FROM task ORDER BY sort_order, number
`).all();
const taskLabels = db.prepare('SELECT task_id, label_id FROM task_label').all();
const changes = db.prepare('SELECT seq, task_id, at, field, old_value, new_value, actor FROM task_change ORDER BY seq').all();

const labelsByTask = new Map();
for (const row of taskLabels) {
  if (!labelsByTask.has(row.task_id)) labelsByTask.set(row.task_id, []);
  labelsByTask.get(row.task_id).push(row.label_id);
}
const historyByTask = new Map();
for (const row of changes) {
  if (!historyByTask.has(row.task_id)) historyByTask.set(row.task_id, []);
  historyByTask.get(row.task_id).push({
    at: row.at,
    field: row.field,
    oldValue: row.old_value || '',
    newValue: row.new_value || '',
    actor: row.actor || '',
  });
}

const exported = [];
for (const p of projects) {
  if (onlyProject && p.key !== onlyProject && p.id !== onlyProject) continue;
  const pLanes = lanes.filter((l) => l.project_id === p.id);
  const laneById = new Map(pLanes.map((l) => [l.id, l]));
  const pLabels = labels.filter((l) => l.project_id === p.id);
  const labelById = new Map(pLabels.map((l) => [l.id, l]));
  const pModules = modules.filter((m) => m.project_id === p.id);
  const moduleById = new Map(pModules.map((m) => [m.id, m]));
  const pTasks = tasks.filter((t) => t.project_id === p.id).map((t) => {
    const lane = laneById.get(t.lane_id);
    const mod = t.module_id ? moduleById.get(t.module_id) : null;
    return {
      number: t.number,
      title: t.title,
      notes: t.notes || '',
      status: t.status,
      priority: t.priority || 'none',
      dueDate: t.due_date || null,
      lane: lane ? lane.name : null,
      laneStatus: lane ? lane.status : t.status,
      module: mod ? mod.name : null,
      labels: (labelsByTask.get(t.id) || []).map((id) => labelById.get(id)?.name).filter(Boolean),
      completedAt: t.completed_at || null,
      archivedAt: t.archived_at || null,
      createdAt: t.created_at,
      history: historyByTask.get(t.id) || [],
    };
  });

  exported.push({
    key: p.key,
    name: p.name,
    notes: p.notes || '',
    icon: p.icon || 'folder',
    color: p.color || 'indigo',
    themeColors: p.theme_colors || '',
    themeMode: p.theme_mode || 'auto',
    themeIntensity: p.theme_intensity ?? 50,
    themeGrain: p.theme_grain ?? 0,
    lanes: pLanes.map((l) => ({ name: l.name, status: l.status })),
    labels: pLabels.map((l) => ({ name: l.name, color: l.color })),
    modules: pModules.map((m) => ({ name: m.name, description: m.description || '' })),
    tasks: pTasks,
  });
}

db.close();

const payload = {
  version: 1,
  source: 'OpenBoard',
  exportedAt: Date.now(),
  projects: exported,
};

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
console.log(`Exported ${exported.length} project(s), ${exported.reduce((n, p) => n + p.tasks.length, 0)} task(s) → ${path.relative(ROOT, outPath)}`);
