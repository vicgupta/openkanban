#!/usr/bin/env node
// Import OpenBoard projects (from a seed JSON) into an existing account in the hosted app.
// Usage:
//   npm run export-seed                       # refresh seed/kanesy.json from local OpenBoard
//   npm run import-openboard -- --email you@example.com [--project KAN] [--replace] [--seed seed/kanesy.json]

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, importProjects, normalizeKey } from '../db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

const email = String(arg('email', '') || '').trim().toLowerCase();
const projectFilter = arg('project', null);
const seedPath = path.resolve(ROOT, arg('seed', 'seed/kanesy.json'));
const dbPath = process.env.DATABASE_PATH || path.join(ROOT, 'data', 'app.sqlite');
const replace = hasFlag('replace');

if (!email) {
  console.error('Usage: node scripts/import-openboard.mjs --email you@example.com [--project KAN] [--replace] [--seed seed/kanesy.json]');
  process.exit(1);
}

const db = openDatabase(dbPath);
const user = db.prepare('SELECT id, email FROM user WHERE email = ?').get(email);
if (!user) {
  const emails = db.prepare('SELECT email FROM user ORDER BY created_at').all().map((u) => u.email);
  console.error(`No account found for ${email}.`);
  if (emails.length) console.error(`Existing accounts: ${emails.join(', ')}`);
  else console.error('Create the account in the web app first, then run this import.');
  db.close();
  process.exit(1);
}

let seed;
try {
  seed = JSON.parse(await readFile(seedPath, 'utf8'));
} catch (err) {
  console.error(`Could not read seed file ${seedPath}: ${err.message}`);
  console.error('Run "npm run export-seed" first to create it from your local OpenBoard database.');
  db.close();
  process.exit(1);
}

let projects = Array.isArray(seed.projects) ? seed.projects : [];
if (projectFilter) {
  const wanted = normalizeKey(projectFilter);
  projects = projects.filter((p) => normalizeKey(p.key) === wanted || String(p.name).toLowerCase() === String(projectFilter).toLowerCase());
}
if (!projects.length) {
  console.error('No matching projects in the seed file.');
  db.close();
  process.exit(1);
}

const summary = importProjects(db, user.id, projects, { replace, actorFallback: 'OpenBoard import' });
db.close();

console.log(`Imported into ${user.email}${replace ? ' (replacing matching keys)' : ''}:`);
for (const p of summary) {
  console.log(`  ${p.key}  ${p.name}  — ${p.tasks} task(s)`);
}
console.log('Refresh the board in your browser to see them.');
