#!/usr/bin/env node
// Copy the canonical API docs into public/ so they are served at /docs/api.md.
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'docs', 'API.md');
const toDir = path.join(root, 'public', 'docs');
const to = path.join(toDir, 'api.md');

await mkdir(toDir, { recursive: true });
await copyFile(from, to);
const agentsFrom = path.join(root, 'AGENTS.md');
const agentsTo = path.join(root, 'public', 'AGENTS.md');
await copyFile(agentsFrom, agentsTo);
console.log(`Synced docs/API.md → public/docs/api.md (${(await import('node:fs')).statSync(to).size} bytes)`);
console.log('Synced AGENTS.md → public/AGENTS.md');
