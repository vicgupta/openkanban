#!/usr/bin/env node
// Import OpenBoard projects (from a seed JSON) into an existing account's own SQLite file.
// Usage:
//   npm run export-seed                       # refresh seed/kanesy.json from local OpenBoard
//   npm run import-openboard -- --email you@example.com [--project KAN] [--replace] [--seed seed/kanesy.json]

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAuthDatabase, adaptSqlite, openUserDatabase } from '../db.mjs';
import { importProjects, normalizeKey } from '../board.mjs';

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
const usersDir = process.env.USERS_DIR || path.join(path.dirname(dbPath), 'users');
const replace = hasFlag('replace');

if (!email) {
  console.error('Usage: node scripts/import-openboard.mjs --email you@example.com [--project KAN] [--replace] [--seed seed/kanesy.json]');
  process.exit(1);
}

const authDb = openAuthDatabase(dbPath);
const auth = adaptSqlite(authDb);
const user = auth.get('SELECT id, email FROM user WHERE email = ?', [email]);
if (!user) {
  const emails = auth.all('SELECT email FROM user ORDER BY created_at', []).map((u) => u.email);
  console.error(`No account found for ${email}.`);
  if (emails.length) console.error(`Existing accounts: ${emails.join(', ')}`);
  else console.error('Create the account in the web app first, then run this import.');
  authDb.close();
  process.exit(1);
}

let seed;
try {
  seed = JSON.parse(await readFile(seedPath, 'utf8'));
} catch (err) {
  console.error(`Could not read seed file ${seedPath}: ${err.message}`);
  console.error('Run "npm run export-seed" first to create it from your local OpenBoard database.');
  authDb.close();
  process.exit(1);
}

let projects = Array.isArray(seed.projects) ? seed.projects : [];
if (projectFilter) {
  const wanted = normalizeKey(projectFilter);
  projects = projects.filter((p) => normalizeKey(p.key) === wanted || String(p.name).toLowerCase() === String(projectFilter).toLowerCase());
}
if (!projects.length) {
  console.error('No matching projects in the seed file.');
  authDb.close();
  process.exit(1);
}

const { db: userDb, adapter, file } = openUserDatabase(usersDir, user.id);
let summary;
try {
  summary = importProjects(adapter, projects, { replace, actorFallback: 'OpenBoard import' });
} finally {
  userDb.close();
  authDb.close();
}

console.log(`Imported into ${user.email} (${path.relative(ROOT, file)})${replace ? ' — replacing matching keys' : ''}:`);
for (const p of summary) {
  console.log(`  ${p.key}  ${p.name}  — ${p.tasks} task(s)`);
}
console.log('Refresh the board in your browser to see them.');
