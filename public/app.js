/* OpenKanban — client (Tailwind CSS, vanilla ES modules) */

const $ = (sel, root = document) => root.querySelector(sel);

const VIEWS = ['board', 'list', 'groups', 'labels'];
const VIEW_LABELS = { board: 'Board', list: 'List', groups: 'Groups', labels: 'Labels' };

function normalizeView(raw) {
  if (raw === 'modules') return 'groups';
  return VIEWS.includes(raw) ? raw : 'board';
}
const STATUS_ORDER = ['backlog', 'todo', 'doing', 'done'];
const STATUS_HEX = { backlog: '#7c88a1', todo: 'var(--color-accent)', doing: '#d97706', done: '#1a9a6c' };
const PRIORITY_LABELS = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low', none: '' };
const PRIORITY_OPTIONS = [['none', 'No priority'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];
const REMINDER_LABELS = { none: 'No reminder', due: 'At due time', '1h': '1 hour before', '1d': '1 day before' };
const REMINDER_OPTIONS = [['none', 'No reminder'], ['due', 'At due time (9:00 UTC)'], ['1h', '1 hour before'], ['1d', '1 day before']];
const LANE_STATUS_OPTIONS = [['backlog', 'Backlog'], ['todo', 'To Do'], ['doing', 'In Progress'], ['done', 'Done']];
const COLOR_NAMES = {
  indigo: '#3e63dd', blue: '#2563eb', sky: '#0284c7', cyan: '#0891b2', teal: '#0d9488',
  green: '#16a34a', lime: '#65a30d', yellow: '#ca8a04', amber: '#d97706', orange: '#ea580c',
  red: '#dc2626', rose: '#e11d48', pink: '#db2777', purple: '#7c3aed', violet: '#7c3aed',
  slate: '#64748b', gray: '#64748b', grey: '#64748b', brown: '#92400e',
};
// Night Owl palette (Sarah Drasner) — accents and label colors for dark mode.
const NIGHT_OWL_ACCENTS = {
  indigo: '#82aaff', blue: '#82aaff', sky: '#82aaff', cyan: '#7fdbca', teal: '#7fdbca',
  green: '#addb67', lime: '#addb67', orange: '#f78c6c', amber: '#ecc48d', yellow: '#ecc48d',
  rose: '#ff5874', pink: '#ff5874', red: '#ef5350', purple: '#c792ea', violet: '#c792ea',
  slate: '#8aa3c0', gray: '#8aa3c0', grey: '#8aa3c0', brown: '#ecc48d',
};
const NIGHT_OWL_DAY_HEX = {
  '#3e63dd': '#82aaff', '#2563eb': '#82aaff', '#0284c7': '#82aaff', '#0891b2': '#7fdbca',
  '#0d9488': '#7fdbca', '#16a34a': '#addb67', '#65a30d': '#addb67', '#ea580c': '#f78c6c',
  '#d97706': '#ecc48d', '#ca8a04': '#ecc48d', '#dc2626': '#ef5350', '#e11d48': '#ff5874',
  '#db2777': '#ff5874', '#7c3aed': '#c792ea', '#64748b': '#8aa3c0', '#92400e': '#ecc48d',
};

const PROJECT_SWATCHES = [
  ['indigo', '#3e63dd'], ['blue', '#2563eb'], ['teal', '#0d9488'], ['green', '#16a34a'], ['orange', '#ea580c'],
  ['rose', '#e11d48'], ['purple', '#7c3aed'], ['amber', '#d97706'], ['cyan', '#0891b2'], ['slate', '#64748b'],
];
const LABEL_SWATCHES = [
  ['blue', '#2563eb'], ['indigo', '#3e63dd'], ['teal', '#0d9488'], ['green', '#16a34a'], ['orange', '#ea580c'],
  ['amber', '#d97706'], ['red', '#dc2626'], ['rose', '#e11d48'], ['pink', '#db2777'], ['purple', '#7c3aed'], ['gray', '#64748b'],
];

const rootEl = document.documentElement;
const authRoot = $('#auth-root');
const appRoot = $('#app-root');
const sidebar = $('#sidebar');
const sidebarScrim = $('#sidebar-scrim');
const panel = $('#panel');
const scrim = $('#scrim');
const modalRoot = $('#modal-root');
const toastEl = $('#toast');
const searchInput = $('#search-input');
const viewEl = $('#view');
const toolbar = $('#toolbar');
const newTaskBtn = $('#new-task-btn');
const bulkBar = $('#bulk-bar');

const state = {
  user: null,
  authMode: 'login',
  authMessage: '',
  data: null,
  loadingBoard: false,
  error: null,
  offline: false,
  lastSyncAt: null,
  view: 'board',
  projectId: null,
  query: '',
  labels: new Set(),
  groupId: null,
  showArchived: false,
  selectedTaskId: null,
  panelOpen: false,
  panelMode: 'view', // 'view' | 'edit' | 'create'
  modal: null,
  draggingId: null,
  pendingProject: null,
  pendingTask: null,
  apiKeys: [],
  newApiKeySecret: '',
  laneDeleteTarget: null,
  selecting: false,
  selected: new Set(),
  selectScope: '',
  bulkBusy: false,
};

let pollTimer = null;
let refreshChain = Promise.resolve();
let toastTimer = null;
let spinTimer = null;

/* ------------------------------------------------------------------ */
/* Utilities                                                          */
/* ------------------------------------------------------------------ */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function icon(name, extra = '') {
  return `<svg class="icon ${extra}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function plural(n, word) {
  return n === 1 ? word : `${word}s`;
}

function cap(s) {
  const str = String(s || '');
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function hexToRgb(hex) {
  let h = String(hex || '').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return [62, 99, 221];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(a, b, weightA) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const c = ca.map((v, i) => Math.round(v * weightA + cb[i] * (1 - weightA)));
  return `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

function colorHex(color, fallback = '#64748b') {
  const c = String(color || '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(c)) return c;
  return COLOR_NAMES[c.toLowerCase()] || fallback;
}

function labelColor(label) {
  const raw = String((label && label.color) || '').trim().toLowerCase();
  if (isDarkTheme()) {
    if (NIGHT_OWL_ACCENTS[raw]) return NIGHT_OWL_ACCENTS[raw];
    if (NIGHT_OWL_DAY_HEX[raw]) return NIGHT_OWL_DAY_HEX[raw];
    return /^#[0-9a-f]{6}$/.test(raw) ? raw : '#82aaff';
  }
  return colorHex(label && label.color, '#2563eb');
}

function projectAccent(project) {
  const hexes = String(project.themeColors || '').match(/#[0-9a-fA-F]{6}\b/g);
  const hex = hexes && hexes.length ? hexes[0] : (/^#[0-9a-fA-F]{6}$/.test(project.color || '') ? project.color : null);
  if (isDarkTheme()) {
    const name = String(project.color || '').toLowerCase();
    if (NIGHT_OWL_ACCENTS[name]) return NIGHT_OWL_ACCENTS[name];
    if (hex && NIGHT_OWL_DAY_HEX[hex.toLowerCase()]) return NIGHT_OWL_DAY_HEX[hex.toLowerCase()];
    return '#82aaff';
  }
  if (hex) return hex;
  return colorHex(project.color, '#3e63dd');
}

function isDarkTheme() {
  return rootEl.classList.contains('dark');
}

function applyAccent() {
  const project = getProject();
  const dark = isDarkTheme();
  const accent = project ? projectAccent(project) : (dark ? '#82aaff' : '#3e63dd');
  rootEl.style.setProperty('--color-accent', accent);
  if (dark) {
    rootEl.style.setProperty('--color-accent-ink', accent);
    rootEl.style.setProperty('--color-accent-soft', mixHex(accent, '#011627', 0.2));
  } else {
    rootEl.style.setProperty('--color-accent-ink', mixHex(accent, '#0b1130', 0.7));
    rootEl.style.setProperty('--color-accent-soft', mixHex(accent, '#ffffff', 0.12));
  }
}

// Inline colors (label chips, project tiles) are theme-dependent; refresh them in place
// so switching themes never re-renders forms or drops unsaved input.
function refreshDynamicColors() {
  document.querySelectorAll('[data-label-color]').forEach((el) => {
    el.style.setProperty('--lab', labelColor({ color: el.dataset.labelColor }));
  });
  document.querySelectorAll('[data-project-color]').forEach((el) => {
    el.style.setProperty('--pc', projectAccent({ color: el.dataset.projectColor, themeColors: el.dataset.projectTheme || '' }));
  });
}

function themeToggleAttrs() {
  const label = isDarkTheme() ? 'Switch to light theme' : 'Switch to dark theme';
  return `aria-label="${label}" title="${label}"`;
}

function themeToggleInner() {
  return icon(isDarkTheme() ? 'sun' : 'moon', 'h-4 w-4');
}

function updateThemeToggles() {
  const dark = isDarkTheme();
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  document.querySelectorAll('[data-action="toggle-theme"]').forEach((btn) => {
    btn.innerHTML = icon(dark ? 'sun' : 'moon', 'h-4 w-4');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  });
}

function toggleTheme() {
  const next = !isDarkTheme();
  rootEl.classList.toggle('dark', next);
  rootEl.style.colorScheme = next ? 'dark' : 'light';
  try {
    localStorage.setItem('openkanban-theme', next ? 'dark' : 'light');
  } catch {
    /* storage may be unavailable */
  }
  applyAccent();
  refreshDynamicColors();
  updateThemeToggles();
}

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function formatDate(ms) {
  return ms ? dateFmt.format(new Date(ms)) : '—';
}

function formatDateTime(ms) {
  return ms ? dateTimeFmt.format(new Date(ms)) : '';
}

function formatDue(value) {
  if (!value) return '—';
  const d = new Date(`${value}T00:00:00`);
  return Number.isNaN(d.getTime()) ? value : dateFmt.format(d);
}

function relTime(ts) {
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

/* ------------------------------------------------------------------ */
/* Derived data                                                       */
/* ------------------------------------------------------------------ */

function getProject() {
  if (!state.data) return null;
  return state.data.projects.find((p) => p.id === state.projectId) || state.data.projects[0] || null;
}

function findTaskById(taskId) {
  if (!state.data) return null;
  for (const p of state.data.projects) {
    const task = p.tasks.find((t) => t.id === taskId);
    if (task) return { task, project: p };
  }
  return null;
}

function findTaskByDisplayId(displayId) {
  if (!state.data) return null;
  for (const p of state.data.projects) {
    const task = p.tasks.find((t) => t.displayId === displayId);
    if (task) return { task, project: p };
  }
  return null;
}

function getSelectedTask() {
  if (!state.selectedTaskId || !state.data) return null;
  const project = getProject();
  if (!project) return null;
  return project.tasks.find((t) => t.id === state.selectedTaskId) || null;
}

function activeTasks(project) {
  return project.tasks.filter((t) => !t.archivedAt);
}

function laneFor(project, task) {
  return project.lanes.find((l) => l.id === task.laneId) || project.lanes.find((l) => l.status === task.status) || null;
}

function statusLabel(project, status) {
  const lane = project.lanes.find((l) => l.status === status);
  return lane ? lane.name : cap(status);
}

function matchesQuery(task, rawQuery) {
  const terms = String(rawQuery || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = [
    task.displayId, task.title, task.notes, task.groupName || '', task.priority,
    ...task.labels.map((l) => l.name),
  ].join(' ').toLowerCase();
  return terms.every((term) => hay.includes(term));
}

function filtersActive() {
  return Boolean(state.query.trim() || state.labels.size || state.groupId);
}

function searchTasks(project) {
  return activeTasks(project).filter((t) => matchesQuery(t, state.query));
}

function scopeTasks(project) {
  return project.tasks.filter((t) => (state.showArchived ? Boolean(t.archivedAt) : !t.archivedAt));
}

function visibleTasks(project) {
  const labelIds = [...state.labels];
  return scopeTasks(project).filter((t) => {
    if (!matchesQuery(t, state.query)) return false;
    if (labelIds.length && !labelIds.every((id) => t.labels.some((l) => l.id === id))) return false;
    if (state.groupId && t.groupId !== state.groupId) return false;
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* Markdown (escape first, then format)                               */
/* ------------------------------------------------------------------ */

function inlineMd(text) {
  let s = esc(text);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let i = 0;
  const flush = () => {
    if (para.length) {
      out.push(`<p>${para.map(inlineMd).join('<br>')}</p>`);
      para = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^```/.test(trimmed)) {
      flush();
      const lang = trimmed.slice(3).trim();
      const code = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(`<pre><code${lang ? ` class="lang-${esc(lang)}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!trimmed) {
      flush();
      i += 1;
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineMd(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      i += 1;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flush();
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, '').trim());
        i += 1;
      }
      out.push(`<blockquote>${inlineMd(quote.join(' '))}</blockquote>`);
      continue;
    }
    para.push(trimmed);
    i += 1;
  }
  flush();
  return out.join('\n');
}

function plainText(md) {
  return String(md || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function excerptFromNotes(notes) {
  const firstPara = String(notes || '').split(/\n\s*\n/).map((s) => s.trim()).find(Boolean) || '';
  const text = plainText(firstPara);
  return text.length > 140 ? `${text.slice(0, 140).trimEnd()}…` : text;
}

/* ------------------------------------------------------------------ */
/* HTML fragments                                                     */
/* ------------------------------------------------------------------ */

function prioHtml(priority) {
  const p = priority || 'none';
  if (p === 'none' || !PRIORITY_LABELS[p]) return '';
  return `<span class="prio prio-${esc(p)}">${esc(PRIORITY_LABELS[p])}</span>`;
}

function labelChipHtml(label) {
  return `<span class="chip chip-label" data-label-color="${esc(label.color)}" style="--lab:${labelColor(label)}">${esc(label.name)}</span>`;
}

function groupChipHtml(name) {
  return `<span class="chip chip-group">${icon('groups')}${esc(name)}</span>`;
}

function selectBoxHtml() {
  return `<span class="select-box" aria-hidden="true">${icon('check')}</span>`;
}

function statusPill(project, task) {
  const lane = laneFor(project, task);
  const status = (lane && lane.status) || task.status || 'todo';
  return `<span class="status-pill status-${esc(status)}">${esc((lane && lane.name) || cap(status))}</span>`;
}

function swatchesHtml(name, swatches, selected) {
  return `<div class="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Color">${swatches.map(([key, hex]) => `
    <label class="relative block cursor-pointer" title="${esc(cap(key))}">
      <input type="radio" name="${esc(name)}" value="${esc(key)}" class="peer sr-only"${key === selected ? ' checked' : ''}>
      <span class="block h-7 w-7 rounded-full ring-offset-2 ring-offset-white transition peer-checked:ring-2 peer-checked:ring-ink peer-focus-visible:ring-2 peer-focus-visible:ring-accent" style="background:${hex}"></span>
      <span class="sr-only">${esc(cap(key))}</span>
    </label>`).join('')}</div>`;
}

function emptyHtml({ iconName = 'empty', title, text, action = null, actionLabel = '', actionIcon = 'arrow-right', tone = 'normal', wide = false }) {
  const toneClass = tone === 'error' ? 'tone-error' : 'bg-accent-soft text-accent';
  const button = action
    ? `<button type="button" class="btn btn-primary btn-sm mt-4" data-action="${esc(action)}">${icon(actionIcon)}${esc(actionLabel)}</button>`
    : '';
  return `<div class="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface/55 px-5 py-9 text-center ${wide ? 'w-full' : ''}">
    <span class="mb-3 grid h-11 w-11 place-items-center rounded-xl ${toneClass}">${icon(iconName, 'h-5 w-5')}</span>
    <h2 class="font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">${esc(title)}</h2>
    <p class="mt-1.5 max-w-[46ch] text-xs leading-relaxed text-muted">${text}</p>
    ${button}
  </div>`;
}

function loadingHtml() {
  const lane = (count) => `<div class="flex h-full w-[86vw] max-w-[320px] shrink-0 flex-col rounded-xl border border-lane-border bg-lane p-1.5 sm:w-[252px] lg:w-auto lg:min-w-[190px] lg:flex-1">
    <div class="sk mx-1 mb-2 mt-1 h-2.5 w-24"></div>
    ${Array.from({ length: count }, () => `<div class="mb-1.5 rounded-[10px] border border-line/70 bg-surface p-2.5"><div class="sk mb-2 h-2 w-10"></div><div class="sk mb-1.5 h-2.5 w-11/12"></div><div class="sk mb-2 h-2 w-3/5"></div><div class="sk h-4 w-14"></div></div>`).join('')}
  </div>`;
  return `<div class="flex h-full gap-2 overflow-hidden p-0.5" aria-hidden="true">${[3, 2, 2, 1].map(lane).join('')}</div>`;
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

function renderAuth() {
  applyAccent();
  const signup = state.authMode === 'signup';
  appRoot.classList.add('hidden');
  authRoot.classList.remove('hidden');

  authRoot.innerHTML = `
    <div class="grid min-h-full lg:grid-cols-[1.05fr_0.95fr]">
      <section class="sidebar-bg grain relative hidden overflow-hidden p-10 text-white lg:flex lg:flex-col xl:p-14">
        <div class="relative z-10 flex items-center gap-3">
          <span class="grid h-9 w-9 place-items-center rounded-xl brand-gradient text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_8px_18px_-8px_rgba(0,0,0,0.6)]">${icon('logo', 'h-5 w-5')}</span>
          <span class="flex flex-col leading-tight"><span class="text-base font-bold tracking-[-0.015em]">OpenKanban</span><span class="text-[11px] text-sidebar-muted">Project board</span></span>
        </div>

        <div class="relative z-10 my-auto max-w-[440px] py-10">
          <h1 class="font-display text-[40px] font-bold leading-[1.06] tracking-[-0.03em]">Plans in their place.<br><span class="text-white/40">Clutter out of it.</span></h1>
          <p class="mt-4 max-w-[40ch] text-[13.5px] leading-relaxed text-white/65">A calm, fast project board for you and your team — with a space for every project and the colors to tell them apart.</p>

          <div class="mt-8 rounded-2xl border border-white/10 bg-white/[0.055] p-3 shadow-[0_30px_60px_-30px_rgba(0,0,0,0.7)] backdrop-blur-sm" aria-hidden="true">
            <div class="grid grid-cols-3 gap-2.5">
              <div class="rounded-lg bg-white/[0.05] p-1.5">
                <div class="flex items-center gap-1.5 px-0.5 pb-1.5"><span class="h-1.5 w-1.5 rounded-full bg-indigo-400"></span><span class="text-[10px] font-semibold text-white/70">To Do</span><span class="ml-auto rounded-full bg-white/10 px-1.5 text-[9px] text-white/50">2</span></div>
                <div class="space-y-1.5">
                  <div class="rounded-md border border-white/10 bg-[#f7f9ff] p-2 text-[#131829] shadow"><div class="flex items-center justify-between gap-1"><span class="font-mono text-[8.5px] font-semibold text-[#5c6583]">KAN-5</span><span class="rounded bg-orange-100 px-1 py-px text-[8px] font-bold text-orange-800">High</span></div><p class="mt-1 text-[10px] font-semibold leading-snug">Common App essay prompts pillar</p><span class="mt-1.5 inline-block rounded bg-blue-100 px-1.5 py-px text-[8px] font-semibold text-blue-700">Blog</span></div>
                  <div class="rounded-md border border-white/10 bg-[#f7f9ff] p-2 text-[#131829] shadow"><div class="flex items-center justify-between gap-1"><span class="font-mono text-[8.5px] font-semibold text-[#5c6583]">KAN-4</span><span class="rounded bg-blue-100 px-1 py-px text-[8px] font-bold text-blue-800">Medium</span></div><p class="mt-1 text-[10px] font-semibold leading-snug">Early Action vs Early Decision guide</p></div>
                </div>
              </div>
              <div class="rounded-lg bg-white/[0.05] p-1.5">
                <div class="flex items-center gap-1.5 px-0.5 pb-1.5"><span class="h-1.5 w-1.5 rounded-full bg-amber-400"></span><span class="text-[10px] font-semibold text-white/70">In Progress</span><span class="ml-auto rounded-full bg-white/10 px-1.5 text-[9px] text-white/50">1</span></div>
                <div class="rounded-md border border-white/10 bg-[#f7f9ff] p-2 text-[#131829] shadow"><div class="flex items-center justify-between gap-1"><span class="font-mono text-[8.5px] font-semibold text-[#5c6583]">KAN-3</span><span class="rounded bg-orange-100 px-1 py-px text-[8px] font-bold text-orange-800">High</span></div><p class="mt-1 text-[10px] font-semibold leading-snug">Why Us essay guide &amp; examples</p><span class="mt-1.5 inline-block rounded bg-blue-100 px-1.5 py-px text-[8px] font-semibold text-blue-700">Blog</span></div>
              </div>
              <div class="rounded-lg bg-white/[0.05] p-1.5">
                <div class="flex items-center gap-1.5 px-0.5 pb-1.5"><span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span><span class="text-[10px] font-semibold text-white/70">Done</span><span class="ml-auto rounded-full bg-white/10 px-1.5 text-[9px] text-white/50">1</span></div>
                <div class="rounded-md border border-white/10 bg-[#f7f9ff] p-2 text-[#131829] opacity-80 shadow"><div class="flex items-center gap-1"><span class="grid h-3 w-3 place-items-center rounded-full bg-emerald-100 text-emerald-700">${icon('check', 'h-2 w-2')}</span><span class="font-mono text-[8.5px] font-semibold text-[#5c6583]">KAN-2</span></div><p class="mt-1 text-[10px] font-semibold leading-snug line-through decoration-muted/50">College resume template post</p></div>
              </div>
            </div>
          </div>

          <ul class="mt-8 space-y-2 text-[13px] text-white/70">
            <li class="flex items-center gap-2.5"><span class="h-1.5 w-1.5 rounded-full bg-white/35"></span>Drag cards across lanes on desktop</li>
            <li class="flex items-center gap-2.5"><span class="h-1.5 w-1.5 rounded-full bg-white/35"></span>Search tasks, notes, and keywords with &#8984;K</li>
            <li class="flex items-center gap-2.5"><span class="h-1.5 w-1.5 rounded-full bg-white/35"></span>History on every task, live sync across devices</li>
            <li class="flex items-center gap-2.5"><span class="h-1.5 w-1.5 rounded-full bg-white/35"></span>Fast on phone, tablet, and desktop</li>
          </ul>
        </div>

        <p class="relative z-10 text-[11px] text-white/40">OpenKanban &middot; Private boards, one account each</p>
      </section>

      <section class="relative flex items-center justify-center px-5 py-10 sm:px-8">
        <button type="button" class="icon-btn absolute right-3 top-3 h-9 w-9 sm:right-5 sm:top-5" data-action="toggle-theme" ${themeToggleAttrs()}>${themeToggleInner()}</button>
        <div class="w-full max-w-[352px]">
          <div class="mb-8 flex items-center gap-2.5 lg:hidden">
            <span class="grid h-9 w-9 place-items-center rounded-xl brand-gradient text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">${icon('logo', 'h-5 w-5')}</span>
            <span class="text-base font-bold tracking-[-0.015em] text-ink">OpenKanban</span>
          </div>

          <h2 id="auth-title" class="font-display text-[26px] font-bold tracking-[-0.025em] text-ink">${signup ? 'Create your account' : 'Welcome back'}</h2>
          <p class="mt-1.5 text-[13px] text-muted">${signup ? 'Start with a ready-made board in seconds.' : 'Sign in to open your boards.'}</p>

          <div id="auth-error" class="alert-error mt-4 hidden" role="alert"></div>

          <form id="auth-form" class="mt-5 space-y-3.5" novalidate>
            <div class="${signup ? '' : 'hidden'}">
              <label class="field-label" for="auth-name">Name <span class="font-normal text-muted/70">(optional)</span></label>
              <div class="relative">
                <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('user', 'h-4 w-4')}</span>
                <input id="auth-name" name="name" type="text" class="field h-10 pl-8" placeholder="Alex Rivera" maxlength="80" autocomplete="name">
              </div>
            </div>
            <div>
              <label class="field-label" for="auth-email">Email</label>
              <div class="relative">
                <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('mail', 'h-4 w-4')}</span>
                <input id="auth-email" name="email" type="email" class="field h-10 pl-8" placeholder="you@example.com" maxlength="254" autocomplete="email" required>
              </div>
            </div>
            <div>
              <label class="field-label" for="auth-password">Password</label>
              <div class="relative">
                <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('lock', 'h-4 w-4')}</span>
                <input id="auth-password" name="password" type="password" class="field h-10 px-9" placeholder="${signup ? 'At least 8 characters' : 'Your password'}" maxlength="200" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="8" required>
                <button id="toggle-password" type="button" class="icon-btn absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2" aria-label="Show password" aria-pressed="false">${icon('eye')}</button>
              </div>
              ${signup ? '<p class="mt-1.5 text-[11px] text-muted">Use 8 characters or more.</p>' : ''}
            </div>
            <button id="auth-submit" type="submit" class="btn btn-primary h-10 w-full">${signup ? 'Create account' : 'Sign in'}${icon('arrow-right')}</button>
          </form>

          <p class="mt-5 text-center text-xs text-muted">${signup ? 'Already have an account?' : 'New to OpenKanban?'} <button id="auth-switch" type="button" class="font-semibold text-accent-ink hover:underline">${signup ? 'Sign in' : 'Create an account'}</button></p>
          <p class="mt-8 text-center text-[11px] leading-relaxed text-muted/80">Your boards are private to your account.</p>
        </div>
      </section>
    </div>`;

  if (state.authMessage) showAuthError(state.authMessage);

  const passwordInput = $('#auth-password');
  const toggle = $('#toggle-password');
  if (toggle && passwordInput) {
    toggle.addEventListener('click', () => {
      const show = passwordInput.type === 'password';
      passwordInput.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(show));
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.innerHTML = icon(show ? 'eye-off' : 'eye');
      passwordInput.focus({ preventScroll: true });
    });
  }

  const switchBtn = $('#auth-switch');
  if (switchBtn) {
    switchBtn.addEventListener('click', () => {
      state.authMode = signup ? 'login' : 'signup';
      state.authMessage = '';
      renderAuth();
    });
  }

  const form = $('#auth-form');
  if (form) form.addEventListener('submit', handleAuthSubmit);

  const focusTarget = signup ? $('#auth-name') || $('#auth-email') : $('#auth-email');
  if (focusTarget) focusTarget.focus({ preventScroll: true });
}

function showAuthError(message) {
  state.authMessage = message || '';
  const box = $('#auth-error');
  if (!box) return;
  if (message) {
    box.textContent = message;
    box.classList.remove('hidden');
  } else {
    box.classList.add('hidden');
    box.textContent = '';
  }
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const signup = state.authMode === 'signup';
  const name = (form.querySelector('#auth-name')?.value || '').trim();
  const email = (form.querySelector('#auth-email')?.value || '').trim();
  const password = form.querySelector('#auth-password')?.value || '';
  const submit = $('#auth-submit');

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    showAuthError('Enter a valid email address.');
    form.querySelector('#auth-email')?.focus();
    return;
  }
  if (signup && password.length < 8) {
    showAuthError('Password must be at least 8 characters.');
    form.querySelector('#auth-password')?.focus();
    return;
  }
  if (!signup && !password) {
    showAuthError('Enter your password.');
    form.querySelector('#auth-password')?.focus();
    return;
  }

  showAuthError('');
  if (submit) {
    submit.disabled = true;
    submit.textContent = signup ? 'Creating account…' : 'Signing in…';
  }

  try {
    const body = signup ? { name, email, password } : { email, password };
    const res = await api(signup ? '/api/auth/signup' : '/api/auth/login', { method: 'POST', body });
    state.user = res.user;
    state.authMessage = '';
    await enterApp();
  } catch (err) {
    showAuthError(err.message || 'Something went wrong. Please try again.');
    if (submit) {
      submit.disabled = false;
      submit.innerHTML = `${signup ? 'Create account' : 'Sign in'}${icon('arrow-right')}`;
    }
  }
}

function showAuth(mode = 'login', message = '') {
  state.user = null;
  state.data = null;
  state.loadingBoard = false;
  state.authMode = mode;
  state.authMessage = message;
  stopPolling();
  closeModal();
  closeSidebar();
  hidePanelInstant();
  renderAuth();
}

function sessionExpired() {
  if (!state.user) return;
  state.user = null;
  state.data = null;
  stopPolling();
  closeModal();
  closeSidebar();
  hidePanelInstant();
  history.replaceState(null, '', `${location.pathname}${location.search}#/login`);
  state.authMode = 'login';
  state.authMessage = 'Your session has expired. Please sign in again.';
  renderAuth();
}

/* ------------------------------------------------------------------ */
/* API                                                                */
/* ------------------------------------------------------------------ */

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error('Network error — check your connection and try again.');
    err.network = true;
    throw err;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function authedApi(path, options) {
  try {
    return await api(path, options);
  } catch (err) {
    if (err.status === 401) sessionExpired();
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Sidebar / header / toolbar                                         */
/* ------------------------------------------------------------------ */

function renderSidebar() {
  const projects = state.data ? state.data.projects : [];
  const project = getProject();

  let sw = `<div class="flex items-center justify-between px-1.5 pb-1 pt-1">
    <span class="text-[10px] font-semibold uppercase tracking-[0.09em] text-sidebar-muted/75">Spaces</span>
    <button type="button" class="grid h-5 w-5 place-items-center rounded-md text-sidebar-muted transition hover:bg-white/10 hover:text-white" data-action="new-space" aria-label="New space" title="New space">${icon('plus', 'h-3.5 w-3.5')}</button>
  </div>`;

  if (!state.data) {
    sw += `<div class="space-y-1.5 px-1 py-1"><div class="sk h-8 w-full opacity-20"></div><div class="sk h-8 w-full opacity-10"></div></div>`;
  } else if (!projects.length) {
    sw += `<p class="px-1.5 py-2 text-[11px] leading-relaxed text-sidebar-muted">${state.data.archivedProjects.length ? 'No active spaces.' : 'No spaces yet. Create one to get started.'}</p>`;
  } else {
    sw += projects.map((p) => {
      const active = p.id === state.projectId;
      const tile = p.icon === 'folder' ? icon('folder', 'h-4 w-4') : esc((Array.from(String(p.name || '?'))[0] || '?').toUpperCase());
      const count = activeTasks(p).length;
      return `<div class="relative"><button type="button" class="project-btn pr-9${active ? ' is-active' : ''}" data-action="project" data-project-id="${esc(p.id)}" aria-pressed="${active}" data-project-color="${esc(p.color)}" data-project-theme="${esc(p.themeColors || '')}" style="--pc:${projectAccent(p)}" title="${esc(p.name)}">
        <span class="project-tile">${tile}</span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[13px] font-semibold leading-tight">${esc(p.name)}</span>
          <span class="mt-0.5 block truncate font-mono text-[10px] text-sidebar-muted">${esc(p.key)} &middot; ${count} ${plural(count, 'task')}</span>
        </span>
      </button>
      <button type="button" class="icon-btn icon-btn-dark absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2" data-action="space-options" data-project-id="${esc(p.id)}" aria-label="Options for ${esc(p.name)}" title="Rename, archive, or delete space">${icon('more')}</button></div>`;
    }).join('');
  }
  const archivedSpaces = state.data ? state.data.archivedProjects.length : 0;
  if (archivedSpaces) {
    sw += `<button type="button" class="mt-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium text-sidebar-muted transition hover:bg-white/[0.06] hover:text-white" data-action="archived-spaces">${icon('archive', 'h-3.5 w-3.5')}<span class="flex-1">Archived spaces</span><span class="nav-count">${archivedSpaces}</span></button>`;
  }
  $('#project-switcher').innerHTML = sw;

  const openCount = project ? activeTasks(project).filter((t) => t.status !== 'done').length : 0;
  const items = [
    { view: 'board', label: 'Board', icon: 'board', count: openCount },
    { view: 'groups', label: 'Groups', icon: 'groups', count: project ? project.groups.length : 0 },
    { view: 'labels', label: 'Labels', icon: 'labels', count: project ? project.labels.length : 0 },
  ];
  $('#nav').innerHTML = items.map((it) => {
    const active = state.view === it.view || (it.view === 'board' && state.view === 'list');
    return `<button type="button" class="nav-item${active ? ' is-active' : ''}" data-action="view" data-view="${it.view}" title="${it.label}"${active ? ' aria-current="page"' : ''}>
      ${icon(it.icon, 'nav-icon h-4 w-4')}
      <span class="flex-1">${it.label}</span>
      <span class="nav-count">${it.count}</span>
    </button>`;
  }).join('');

  const u = state.user;
  if (u) {
    const display = u.name || u.email.split('@')[0];
    const initials = (u.name ? u.name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('') : u.email.slice(0, 2)).toUpperCase();
    $('#account').innerHTML = `
      <span class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white/10 text-[10.5px] font-semibold text-white" aria-hidden="true">${esc(initials)}</span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-xs font-semibold text-white/90">${esc(display)}</span>
        <span class="block truncate text-[10.5px] text-sidebar-muted">${esc(u.email)}</span>
      </span>
      <button type="button" class="icon-btn icon-btn-dark -my-1 h-7 w-7" data-action="toggle-theme" ${themeToggleAttrs()}>${themeToggleInner()}</button>
      <button type="button" class="icon-btn icon-btn-dark -my-1 h-7 w-7" data-action="logout" aria-label="Sign out" title="Sign out">${icon('logout')}</button>`;
  } else {
    $('#account').innerHTML = '';
  }

  updateSyncUI();
}

function renderHeader() {
  const project = getProject();
  const task = state.panelOpen && state.panelMode === 'view' ? getSelectedTask() : null;
  const viewName = VIEW_LABELS[state.view];

  const crumbs = $('#crumbs');
  if (project) {
    crumbs.innerHTML = `
      <button type="button" class="max-w-[110px] truncate rounded px-1 py-0.5 -mx-1 transition hover:text-ink sm:max-w-[200px]" data-action="view" data-view="board" title="${esc(project.name)}">${esc(project.name)}</button>
      <span class="text-line-strong" aria-hidden="true">/</span>
      <span class="font-semibold text-ink">${esc(viewName)}</span>
      ${task ? `<span class="hidden text-line-strong sm:inline" aria-hidden="true">/</span><span class="task-id hidden text-ink sm:inline">${esc(task.displayId)}</span>` : ''}`;
  } else {
    crumbs.innerHTML = `<span class="font-semibold text-ink">OpenKanban</span>`;
  }

  $('#page-title').textContent = project ? `${viewName} — ${project.name}` : 'OpenKanban';
  document.title = project ? `${viewName} · ${project.name} — OpenKanban` : 'OpenKanban';
  newTaskBtn.disabled = !project || state.panelMode === 'edit' || state.panelMode === 'create';
}

function renderToolbar() {
  const project = getProject();
  if (!project || !state.data) {
    toolbar.classList.add('hidden');
    toolbar.innerHTML = '';
    return;
  }
  toolbar.classList.remove('hidden');

  if (state.view === 'groups' || state.view === 'labels') {
    const isGroups = state.view === 'groups';
    const count = isGroups ? project.groups.length : project.labels.length;
    const total = activeTasks(project).length;
    const matching = searchTasks(project).length;
    const q = state.query.trim();
    const meta = q ? `${matching} of ${total} ${plural(total, 'task')} match` : `${count} ${plural(count, isGroups ? 'group' : 'label')}`;
    toolbar.innerHTML = `
      <span class="text-[11.5px] text-muted tabular-nums">${meta}</span>
      <button type="button" class="btn btn-primary btn-sm ml-auto" data-action="${isGroups ? 'new-group' : 'new-label'}">${icon('plus')}${isGroups ? 'New group' : 'New label'}</button>`;
    return;
  }

  const scope = scopeTasks(project);
  const visible = visibleTasks(project);
  const archivedCount = project.tasks.filter((t) => t.archivedAt).length;
  const filtering = filtersActive();
  const parts = [];

  for (const label of project.labels) {
    const count = scope.filter((t) => t.labels.some((l) => l.id === label.id)).length;
    const pressed = state.labels.has(label.id);
    parts.push(`<button type="button" class="filter-chip" data-action="toggle-label" data-label-id="${esc(label.id)}" aria-pressed="${pressed}">
      <span class="h-1.5 w-1.5 rounded-full bg-[var(--lab)]" data-label-color="${esc(label.color)}" style="--lab:${labelColor(label)}" aria-hidden="true"></span>${esc(label.name)}<span class="chip-count">${count}</span>
    </button>`);
  }

  if (project.groups.length) {
    const opts = project.groups.map((m) => {
      const count = scope.filter((t) => t.groupId === m.id).length;
      return `<option value="${esc(m.id)}"${state.groupId === m.id ? ' selected' : ''}>${esc(m.name)} (${count})</option>`;
    }).join('');
    parts.push(`<span class="relative inline-flex items-center">
      <select id="group-select" aria-label="Filter by group" class="h-7 cursor-pointer appearance-none rounded-full border ${state.groupId ? 'border-accent/45 bg-accent/10 text-accent-ink' : 'border-line bg-surface/75 text-ink-2 hover:border-line-strong'} pl-2.5 pr-7 text-[11.5px] font-semibold outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/15">
        <option value="">All groups</option>${opts}
      </select>
      <span class="pointer-events-none absolute right-2 text-muted">${icon('chevron', 'h-3 w-3')}</span>
    </span>`);
  }

  if (archivedCount > 0 || state.showArchived) {
    parts.push(`<button type="button" class="filter-chip" data-action="toggle-archived" aria-pressed="${state.showArchived}" title="Show archived tasks">
      ${icon('archive', 'h-3.5 w-3.5')}<span>Archived</span><span class="chip-count">${archivedCount}</span>
    </button>`);
  }

  if (filtering) {
    parts.push(`<button type="button" class="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11.5px] font-semibold text-muted transition hover:bg-ink/5 hover:text-ink" data-action="clear-filters">${icon('close', 'h-3 w-3')}Clear</button>`);
  }

  const meta = state.showArchived
    ? `${visible.length} archived`
    : filtering
      ? `${visible.length} of ${scope.length} ${plural(scope.length, 'task')}`
      : `${scope.length} ${plural(scope.length, 'task')}`;

  const seg = (view, label, iconName) => `<button type="button" role="tab" aria-selected="${state.view === view}" class="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-semibold transition ${state.view === view ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}" data-action="view" data-view="${view}">${icon(iconName, 'h-3.5 w-3.5')}${label}</button>`;

  parts.push(`<div class="ml-auto flex flex-wrap items-center gap-2 pl-1">
    ${scope.length ? `<button type="button" class="filter-chip" data-action="toggle-select" aria-pressed="${state.selecting}" title="Select several tasks to edit together">${icon('check', 'h-3.5 w-3.5')}Select</button>` : ''}
    <button type="button" class="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface/75 px-2 text-[11.5px] font-semibold text-ink-2 transition hover:border-line-strong hover:bg-surface" data-action="manage-lanes" title="Customize lanes">${icon('board', 'h-3.5 w-3.5')}Lanes</button>
    <span class="whitespace-nowrap text-[11.5px] tabular-nums text-muted" aria-live="polite">${meta}</span>
    <div class="inline-flex rounded-lg bg-segment p-0.5" role="tablist" aria-label="Board view">${seg('board', 'Board', 'board')}${seg('list', 'List', 'list')}</div>
  </div>`);

  toolbar.innerHTML = parts.join('');
}

/* ------------------------------------------------------------------ */
/* Views                                                              */
/* ------------------------------------------------------------------ */

function cardHtml(task, index) {
  const excerpt = excerptFromNotes(task.notes);
  const open = state.selectedTaskId === task.id && state.panelOpen && state.panelMode === 'view';
  const draggable = !task.archivedAt && !state.showArchived;
  const foot = [
    ...task.labels.map(labelChipHtml),
    task.groupName ? groupChipHtml(task.groupName) : '',
  ].join('');
  return `<article class="card animate-card-in${open ? ' is-open' : ''}" role="button" tabindex="0" data-action="open-task" data-task-id="${esc(task.id)}"${draggable ? ' draggable="true"' : ''} style="animation-delay:${Math.min(index, 8) * 30}ms" aria-label="${esc(task.displayId)}: ${esc(task.title)}${task.archivedAt ? ' (archived)' : ''}">
    <span class="flex items-center justify-between gap-1">
      <span class="flex items-center gap-1.5">${selectBoxHtml()}<span class="task-id">${esc(task.displayId)}</span></span>
      <span class="flex items-center gap-1">${task.archivedAt ? '<span class="chip chip-archived">Archived</span>' : ''}${prioHtml(task.priority)}</span>
    </span>
    <span class="card-title">${esc(task.title)}</span>
    ${excerpt ? `<span class="card-excerpt">${esc(excerpt)}</span>` : ''}
    ${foot ? `<span class="mt-1.5 flex flex-wrap items-center gap-1">${foot}</span>` : ''}
  </article>`;
}

function boardHtml(project, tasks) {
  const lanes = project.lanes.length ? project.lanes : [
    { id: '__todo', name: 'To Do', status: 'todo' },
    { id: '__doing', name: 'In Progress', status: 'doing' },
    { id: '__done', name: 'Done', status: 'done' },
  ];
  const searching = Boolean(state.query.trim());
  const columns = lanes.map((lane) => {
    const laneTasks = tasks.filter((t) => t.laneId === lane.id);
    let emptyText = 'No tasks in this lane';
    if (state.showArchived) emptyText = 'No archived tasks here';
    else if (searching || filtersActive()) emptyText = 'No matching tasks';
    return `<section class="lane" data-lane-id="${esc(lane.id)}" data-status="${esc(lane.status)}" aria-label="${esc(lane.name)} lane">
      <header class="flex items-center gap-1.5 px-1 pb-1.5 pt-0.5">
        <span class="lane-dot" style="--st:${STATUS_HEX[lane.status] || 'var(--color-accent)'}" aria-hidden="true"></span>
        <h2 class="truncate text-xs font-semibold tracking-[-0.005em] text-ink">${esc(lane.name)}</h2>
        <span class="lane-count">${laneTasks.length}</span>
        ${state.showArchived ? '<span class="ml-auto text-[10px] font-semibold text-warn">Archived</span>' : ''}
      </header>
      <div class="lane-cards flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-0.5 pb-0.5">
        ${laneTasks.length ? laneTasks.map((t, i) => cardHtml(t, i)).join('') : `<div class="lane-empty">${emptyText}</div>`}
      </div>
    </section>`;
  }).join('');
  return `<div class="board flex h-full snap-x snap-proximity gap-2 overflow-x-auto overflow-y-hidden px-2 pb-2 pt-2 sm:px-3 sm:pb-3" id="board">${columns}</div>`;
}

function listHtml(project, tasks) {
  const open = (t) => state.selectedTaskId === t.id && state.panelOpen && state.panelMode === 'view';

  const mobile = tasks.map((t) => `<button type="button" class="flex w-full flex-col rounded-xl border border-line bg-surface p-3 text-left shadow-card transition hover:border-accent/40" data-action="open-task" data-task-id="${esc(t.id)}">
    <span class="flex items-center gap-1.5">
      ${selectBoxHtml()}
      <span class="task-id">${esc(t.displayId)}</span>
      ${statusPill(project, t)}
      ${t.archivedAt ? '<span class="chip chip-archived">Archived</span>' : ''}
      <span class="ml-auto">${prioHtml(t.priority)}</span>
    </span>
    <span class="mt-1.5 font-display text-[13.5px] font-semibold leading-snug tracking-[-0.01em] text-ink">${esc(t.title)}</span>
    ${(t.labels.length || t.groupName) ? `<span class="mt-2 flex flex-wrap items-center gap-1">${t.labels.map(labelChipHtml).join('')}${t.groupName ? groupChipHtml(t.groupName) : ''}</span>` : ''}
  </button>`).join('');

  const rows = tasks.map((t) => `<tr tabindex="0" data-action="open-task" data-task-id="${esc(t.id)}" class="cursor-pointer transition hover:bg-surface-2 focus-visible:outline-offset-[-2px] ${open(t) ? 'bg-accent/[0.06]' : ''} [&:last-child>td]:border-b-0" aria-label="Open ${esc(t.displayId)}: ${esc(t.title)}">
    <td class="border-b border-row-line px-3 py-2.5 pl-4 align-middle">
      <div class="flex flex-col gap-0.5">
        <span class="flex items-center gap-1.5 text-[13px] font-semibold leading-snug tracking-[-0.005em] text-ink">${selectBoxHtml()}${esc(t.title)}${t.archivedAt ? '<span class="chip chip-archived">Archived</span>' : ''}</span>
        <span class="task-id">${esc(t.displayId)}</span>
      </div>
    </td>
    <td class="border-b border-row-line px-3 py-2.5 align-middle">${statusPill(project, t)}</td>
    <td class="border-b border-row-line px-3 py-2.5 align-middle">${prioHtml(t.priority) || '<span class="text-muted/50">—</span>'}</td>
    <td class="hidden border-b border-row-line px-3 py-2.5 align-middle lg:table-cell">${t.groupName ? `<span class="text-xs text-muted">${esc(t.groupName)}</span>` : '<span class="text-muted/50">—</span>'}</td>
    <td class="hidden border-b border-row-line px-3 py-2.5 pr-4 align-middle xl:table-cell">${t.labels.length ? `<div class="flex flex-wrap items-center gap-1">${t.labels.map(labelChipHtml).join('')}</div>` : '<span class="text-muted/50">—</span>'}</td>
  </tr>`).join('');

  return `<div class="space-y-1.5 md:hidden">${mobile}</div>
    <div class="hidden overflow-hidden rounded-xl border border-line bg-surface shadow-card md:block">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[520px] text-left text-xs">
          <thead>
            <tr>
              <th scope="col" class="whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 pl-4 text-[10.5px] font-semibold text-muted">Task</th>
              <th scope="col" class="whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 text-[10.5px] font-semibold text-muted">Status</th>
              <th scope="col" class="whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 text-[10.5px] font-semibold text-muted">Priority</th>
              <th scope="col" class="hidden whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 text-[10.5px] font-semibold text-muted lg:table-cell">Group</th>
              <th scope="col" class="hidden whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 pr-4 text-[10.5px] font-semibold text-muted xl:table-cell">Labels</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

function groupsHtml(project) {
  if (!project.groups.length) {
    return emptyHtml({
      iconName: 'groups',
      title: 'No groups yet',
      text: 'Group related tasks to track progress together — like a launch, a content series, or an area of work.',
      action: 'new-group',
      actionLabel: 'New group',
      actionIcon: 'plus',
    });
  }
  const tasks = searchTasks(project);
  const searching = Boolean(state.query.trim());
  const blocks = project.groups.map((m) => {
    const mTasks = tasks.filter((t) => t.groupId === m.id);
    const done = mTasks.filter((t) => t.status === 'done').length;
    const pct = mTasks.length ? Math.round((done / mTasks.length) * 100) : 0;
    const breakdown = STATUS_ORDER.map((status) => {
      const count = mTasks.filter((t) => t.status === status).length;
      if (!count) return '';
      return `<span class="inline-flex items-center gap-1.5"><i class="h-1.5 w-1.5 rounded-full status-${status} bg-[var(--st-dot)]" aria-hidden="true"></i>${esc(statusLabel(project, status))} <b class="font-semibold tabular-nums text-ink-2">${count}</b></span>`;
    }).join('');
    const rows = mTasks.length
      ? mTasks.map((t) => `<button type="button" class="group flex w-full items-center gap-2.5 border-b border-row-line px-1 py-2 text-left last:border-b-0" data-action="open-task" data-task-id="${esc(t.id)}">
          <span class="task-id w-12 shrink-0 sm:w-14">${esc(t.displayId)}</span>
          <span class="min-w-0 flex-1 text-[13px] font-semibold leading-snug tracking-[-0.005em] text-ink transition group-hover:text-accent-ink">${esc(t.title)}</span>
          <span class="hidden sm:inline-flex">${statusPill(project, t)}</span>
          ${prioHtml(t.priority)}
        </button>`).join('')
      : `<div class="lane-empty mt-3">${searching ? 'No tasks in this group match your search.' : 'No tasks in this group yet.'}</div>`;
    return `<section class="rounded-xl border border-line bg-surface p-3.5 shadow-card sm:p-4" aria-label="${esc(m.name)}">
      <div class="flex items-start justify-between gap-4">
        <div class="min-w-0">
          <h2 class="break-words font-display text-[16px] font-semibold tracking-[-0.015em] text-ink">${esc(m.name)}</h2>
          ${m.description ? `<p class="mt-1 max-w-[70ch] break-words text-xs leading-relaxed text-muted">${esc(m.description)}</p>` : ''}
        </div>
        <div class="ml-auto shrink-0 text-right">
          <div class="font-display text-[19px] font-bold leading-none tracking-[-0.02em] tabular-nums text-ink">${pct}%</div>
          <div class="mt-1 text-[10.5px] text-muted">${done} of ${mTasks.length} done</div>
        </div>
        <button type="button" class="icon-btn -ml-2 -mr-1 -mt-1 h-7 w-7 shrink-0" data-action="group-options" data-group-id="${esc(m.id)}" aria-label="Options for ${esc(m.name)}" title="Rename or delete">${icon('more')}</button>
      </div>
      <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="${esc(m.name)} progress"><div class="h-full rounded-full bg-accent transition-[width] duration-500" style="width:${pct}%"></div></div>
      ${breakdown ? `<div class="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-muted">${breakdown}</div>` : ''}
      <div class="mt-3 flex flex-col border-t border-row-line">${rows}</div>
    </section>`;
  }).join('');
  return `<div class="space-y-2.5">${blocks}</div>`;
}

function labelsHtml(project) {
  if (!project.labels.length) {
    return emptyHtml({
      iconName: 'labels',
      title: 'No labels yet',
      text: 'Labels tag tasks across a space — like Blog, Bug, or Launch — and gather everything with that label in one place.',
      action: 'new-label',
      actionLabel: 'New label',
      actionIcon: 'plus',
    });
  }
  const tasks = searchTasks(project);
  const searching = Boolean(state.query.trim());
  const blocks = project.labels.map((label) => {
    const lTasks = tasks.filter((t) => t.labels.some((l) => l.id === label.id));
    const rows = lTasks.length
      ? lTasks.map((t) => `<button type="button" class="group flex w-full items-center gap-2.5 border-b border-row-line px-0.5 py-2 text-left last:border-b-0" data-action="open-task" data-task-id="${esc(t.id)}" title="${esc(t.title)}">
          <span class="task-id shrink-0">${esc(t.displayId)}</span>
          <span class="min-w-0 flex-1 text-xs font-medium leading-snug text-ink-2 transition group-hover:text-accent-ink">${esc(t.title)}</span>
        </button>`).join('')
      : `<p class="py-3 text-xs text-muted">${searching ? 'No tasks with this label match your search.' : 'No tasks carry this label yet.'}</p>`;
    return `<section class="rounded-xl border border-line bg-surface p-3.5 shadow-card" data-label-color="${esc(label.color)}" style="--lab:${labelColor(label)}" aria-label="${esc(label.name)}">
      <header class="flex items-center gap-2.5">
        <span class="ml-0.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--lab)] ring-4 ring-[color-mix(in_srgb,var(--lab)_14%,transparent)]" aria-hidden="true"></span>
        <h2 class="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-[-0.012em] text-ink">${esc(label.name)}</h2>
        <span class="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted">${lTasks.filter((t) => !t.archivedAt).length}</span>
        <button type="button" class="icon-btn -my-1 -mr-1 h-7 w-7" data-action="label-options" data-label-id="${esc(label.id)}" aria-label="Options for ${esc(label.name)}" title="Rename or delete">${icon('more')}</button>
      </header>
      <div class="mt-2.5 flex flex-col border-t border-row-line">${rows}</div>
    </section>`;
  }).join('');
  return `<div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">${blocks}</div>`;
}

function renderView() {
  if (state.error && !state.data) {
    viewEl.className = 'min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3 sm:px-4';
    viewEl.innerHTML = emptyHtml({
      iconName: 'alert',
      title: 'Could not load your board',
      text: `${esc(state.error)} Check your connection and try again.`,
      action: 'retry',
      actionLabel: 'Try again',
      actionIcon: 'refresh',
      tone: 'error',
    });
    return;
  }

  if (!state.data) {
    viewEl.className = 'min-h-0 flex-1 overflow-hidden';
    viewEl.innerHTML = loadingHtml();
    return;
  }

  const project = getProject();
  if (!project) {
    viewEl.className = 'min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3 sm:px-4';
    viewEl.innerHTML = state.data.archivedProjects.length ? emptyHtml({
      iconName: 'archive',
      title: 'No active spaces',
      text: 'All your spaces are archived. Restore one, or create a new space from the sidebar.',
      action: 'archived-spaces',
      actionLabel: 'Archived spaces',
      actionIcon: 'archive',
    }) : emptyHtml({
      iconName: 'empty',
      title: 'No spaces yet',
      text: 'Create your first space to start organizing work. Each space gets its own board, lanes, labels, and accent color.',
      action: 'new-space',
      actionLabel: 'New space',
      actionIcon: 'plus',
    });
    return;
  }

  const banner = state.offline
    ? `<div class="alert-warn mx-2 mt-2 flex items-center gap-2 px-3 py-2 text-xs font-medium sm:mx-3" role="status">${icon('alert', 'h-3.5 w-3.5')}Live updates paused — retrying automatically. Showing the last data loaded.</div>`
    : '';

  if (state.view === 'board') {
    viewEl.className = 'min-h-0 flex-1 overflow-hidden';
    const tasks = visibleTasks(project);
    let content;
    if (!project.tasks.length) {
      content = `<div class="flex h-full items-center justify-center p-3 sm:p-4"><div class="w-full max-w-lg">${emptyHtml({
        iconName: 'empty',
        title: 'Nothing on the board yet',
        text: 'Create your first task, or drag one here once it exists. Tasks you add show up in every view.',
        action: 'new-task',
        actionLabel: 'New task',
        actionIcon: 'plus',
      })}</div></div>`;
    } else if (!tasks.length) {
      const query = state.query.trim();
      const allArchived = activeTasks(project).length === 0 && archiveCount(project) > 0 && !state.showArchived && !filtersActive();
      let empty;
      if (allArchived) {
        empty = emptyHtml({
          iconName: 'archive',
          title: 'No active tasks',
          text: 'Everything in this space is archived. Show archived tasks to restore them to the board.',
          action: 'toggle-archived',
          actionLabel: 'Show archived',
          actionIcon: 'archive',
        });
      } else if (query && !filtersActiveExceptQuery()) {
        empty = emptyHtml({
          iconName: 'search',
          title: 'No tasks match your search',
          text: `Nothing in ${esc(project.name)} matches <strong class="font-semibold text-ink">“${esc(query)}”</strong>. Try a different keyword or clear the search.`,
          action: 'clear-filters',
          actionLabel: 'Clear search',
          actionIcon: 'close',
        });
      } else {
        empty = emptyHtml({
          iconName: 'search',
          title: 'No tasks match your filters',
          text: `Nothing matches the current filters. Try a different keyword or clear the filters to see ${state.showArchived ? 'archived tasks' : `all ${activeTasks(project).length} ${plural(activeTasks(project).length, 'task')}`}.`,
          action: 'clear-filters',
          actionLabel: 'Clear filters',
          actionIcon: 'close',
        });
      }
      content = `<div class="flex h-full items-center justify-center p-3 sm:p-4"><div class="w-full max-w-lg">${empty}</div></div>`;
    } else {
      content = boardHtml(project, tasks);
    }
    viewEl.innerHTML = banner ? `<div class="flex h-full flex-col">${banner}<div class="min-h-0 flex-1">${content}</div></div>` : content;
    return;
  }

  viewEl.className = 'min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3 sm:px-4';
  if (state.view === 'list') {
    const tasks = visibleTasks(project);
    let content;
    if (!project.tasks.length) {
      content = emptyHtml({ iconName: 'empty', title: 'Nothing on the board yet', text: 'Create your first task to see it listed here.', action: 'new-task', actionLabel: 'New task', actionIcon: 'plus' });
    } else if (!tasks.length) {
      content = emptyHtml({
        iconName: 'search',
        title: state.showArchived ? 'No archived tasks match' : 'No tasks match your filters',
        text: 'Try a different keyword, or clear the filters to see everything in this space.',
        action: 'clear-filters',
        actionLabel: 'Clear filters',
        actionIcon: 'close',
      });
    } else {
      content = listHtml(project, tasks);
    }
    viewEl.innerHTML = banner + (content.startsWith('<div class="space-y-1.5') || content.startsWith('<div class="hidden') ? content : `<div class="max-w-lg">${content}</div>`);
  } else if (state.view === 'groups') {
    viewEl.innerHTML = banner + groupsHtml(project);
  } else {
    viewEl.innerHTML = banner + labelsHtml(project);
  }
}

function archiveCount(project) {
  return project.tasks.filter((t) => t.archivedAt).length;
}

function filtersActiveExceptQuery() {
  return Boolean(state.labels.size || state.groupId);
}

/* ------------------------------------------------------------------ */
/* Task panel                                                         */
/* ------------------------------------------------------------------ */

function historyHtml(task) {
  if (!task.history.length) return `<p class="text-xs text-muted">No changes recorded yet.</p>`;
  const items = [...task.history].sort((a, b) => b.seq - a.seq);
  const rows = items.map((h) => {
    const oldV = h.oldValue || '';
    const newV = h.newValue || '';
    let text;
    switch (h.field) {
      case 'created':
        text = `<b>Created</b> in ${esc(newV || 'To Do')}`;
        break;
      case 'notes':
        text = `<b>Notes</b> ${oldV ? 'updated' : 'added'}`;
        break;
      case 'title':
        text = `<b>Title</b> changed to “${esc(newV)}”`;
        break;
      case 'priority':
        text = `<b>Priority</b> ${esc(oldV || 'No priority')} &rarr; ${esc(newV || 'No priority')}`;
        break;
      case 'labels':
        text = `<b>Labels</b> ${esc(oldV || 'none')} &rarr; ${esc(newV || 'none')}`;
        break;
      case 'group':
      case 'module':
        text = `<b>Group</b> ${esc(oldV || 'none')} &rarr; ${esc(newV || 'none')}`;
        break;
      case 'status':
      case 'lane':
        text = `<b>Moved</b> ${oldV ? `${esc(oldV)} &rarr; ` : 'to '}${esc(newV)}`;
        break;
      case 'due':
        text = `<b>Due date</b> ${oldV ? `${esc(oldV)} &rarr; ` : ''}${esc(newV || 'cleared')}`;
        break;
      case 'reminder':
        text = `<b>Reminder</b> ${esc(oldV || 'None')} &rarr; ${esc(newV || 'None')}`;
        break;
      case 'archived':
        text = `<b>Archived</b>${newV ? ` from ${esc(newV)}` : ''}`;
        break;
      case 'restored':
        text = `<b>Restored</b>${newV ? ` to ${esc(newV)}` : ''}`;
        break;
      default:
        text = `<b>${esc(cap(h.field))}</b> ${oldV ? `${esc(oldV)} &rarr; ` : ''}${esc(newV)}`;
    }
    const when = formatDateTime(h.at);
    return `<li class="history-item" data-field="${esc(h.field)}">
      <span class="history-dot" aria-hidden="true"></span>
      <div class="min-w-0 text-[11.5px] leading-snug text-ink-2">
        <div class="[&_b]:font-semibold [&_b]:text-ink">${text}</div>
        <span class="mt-0.5 block text-[10.5px] text-muted">${esc(when)}${h.actor ? ` &middot; ${esc(h.actor)}` : ''}</span>
      </div>
    </li>`;
  }).join('');
  return `<ol class="flex flex-col">${rows}</ol>`;
}

function renderPanel() {
  if (!state.panelOpen || !state.data) return;
  if (!appRoot.contains(panel) || appRoot.classList.contains('hidden')) return;
  const project = getProject();
  if (!project) return;

  const prevScroll = panel.dataset.renderKey === `${state.panelMode}:${state.selectedTaskId || 'new'}` ? (panel.querySelector('[data-panel-body]')?.scrollTop || 0) : 0;

  if (state.panelMode === 'create' || state.panelMode === 'edit') {
    const task = state.panelMode === 'edit' ? getSelectedTask() : null;
    if (state.panelMode === 'edit' && !task) return;
    panel.innerHTML = taskFormPanelHtml(project, task);
  } else {
    const task = getSelectedTask();
    if (!task) return;
    panel.innerHTML = taskViewPanelHtml(project, task);
  }

  panel.dataset.renderKey = `${state.panelMode}:${state.selectedTaskId || 'new'}`;
  const body = panel.querySelector('[data-panel-body]');
  if (body) body.scrollTop = prevScroll;
}

function taskFormPanelHtml(project, task) {
  const editing = Boolean(task);
  const laneDefault = task ? task.laneId : (project.lanes.find((l) => l.status === 'todo') || project.lanes[0])?.id;
  const priority = task ? task.priority : 'none';
  const labelIds = new Set(task ? task.labels.map((l) => l.id) : []);
  const laneOptions = project.lanes.map((l) => `<option value="${esc(l.id)}"${l.id === laneDefault ? ' selected' : ''}>${esc(l.name)}</option>`).join('');
  const prioOptions = PRIORITY_OPTIONS.map(([value, label]) => `<option value="${value}"${value === priority ? ' selected' : ''}>${label}</option>`).join('');
  const reminder = task ? (task.reminder || 'none') : 'none';
  const reminderOptions = REMINDER_OPTIONS.map(([value, label]) => `<option value="${value}"${value === reminder ? ' selected' : ''}>${label}</option>`).join('');

  return `
    <header class="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface/90 px-3.5 sm:px-4">
      <span class="task-id">${editing ? esc(task.displayId) : 'New task'}</span>
      ${editing ? statusPill(project, task) : `<span class="text-[11px] font-semibold text-accent-ink">${esc(project.name)}</span>`}
      ${editing && task.archivedAt ? '<span class="chip chip-archived">Archived</span>' : ''}
      <span class="flex-1"></span>
      <button type="button" class="icon-btn -mr-1" data-action="close-panel" aria-label="Close task panel" title="Close (Esc)">${icon('close')}</button>
    </header>
    <form id="task-form" class="flex min-h-0 flex-1 flex-col" data-mode="${editing ? 'edit' : 'create'}" data-task-id="${editing ? esc(task.id) : ''}">
      <div class="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 sm:px-5" data-panel-body>
        ${editing && task.archivedAt ? `<div class="alert-warn flex items-start gap-2 px-3 py-2 text-xs leading-relaxed">${icon('archive', 'h-4 w-4 shrink-0')}<span>This task is archived. Restore it from the task view to put it back on the board.</span></div>` : ''}
        <div>
          <label class="field-label" for="tf-title">Title</label>
          <input id="tf-title" name="title" type="text" class="field" maxlength="200" required placeholder="What needs to be done?" value="${esc(task ? task.title : '')}" autocomplete="off">
        </div>
        <div>
          <div class="mb-1 flex items-baseline justify-between gap-2">
            <label class="field-label mb-0" for="tf-notes">Notes</label>
            <span class="text-[10.5px] text-muted">Markdown supported</span>
          </div>
          <textarea id="tf-notes" name="notes" rows="7" class="field text-[12.5px] lg:min-h-[260px]" placeholder="Add context, links, keyword lists, checklists…" maxlength="20000">${esc(task ? task.notes : '')}</textarea>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="field-label" for="tf-lane">Lane</label>
            <div class="relative"><select id="tf-lane" name="laneId" class="field appearance-none pr-8">${laneOptions}</select><span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3.5 w-3.5')}</span></div>
          </div>
          <div>
            <label class="field-label" for="tf-priority">Priority</label>
            <div class="relative"><select id="tf-priority" name="priority" class="field appearance-none pr-8">${prioOptions}</select><span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3.5 w-3.5')}</span></div>
          </div>
          <div>
            <label class="field-label" for="tf-group">Group</label>
            <div class="relative"><select id="tf-group" name="groupId" class="field appearance-none pr-8">${formGroupOptionsHtml(project, task ? task.groupId : '')}</select><span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3.5 w-3.5')}</span></div>
          </div>
          <div>
            <label class="field-label" for="tf-due">Due date</label>
            <input id="tf-due" name="dueDate" type="date" class="field" value="${esc(task && task.dueDate ? task.dueDate : '')}">
          </div>
          <div class="col-span-2">
            <label class="field-label" for="tf-reminder">Reminder</label>
            <div class="relative"><select id="tf-reminder" name="reminder" class="field appearance-none pr-8">${reminderOptions}</select><span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3.5 w-3.5')}</span></div>
            <p class="mt-1 text-[10.5px] leading-relaxed text-muted">Emailed once by the reminder job. Due time is 9:00 UTC on the due date; editing the due date reschedules it, Done or archived cancels it.</p>
          </div>
        </div>
        <fieldset>
          <legend class="field-label">Labels</legend>
          <div id="tf-labels">${formLabelsHtml(project, labelIds)}</div>
        </fieldset>
      </div>
      <div class="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-surface-2 px-4 py-2.5">
        <button type="button" class="btn btn-ghost btn-sm" data-action="panel-cancel">Cancel</button>
        <button type="submit" id="tf-submit" class="btn btn-primary btn-sm">${editing ? 'Save changes' : 'Create task'}</button>
      </div>
    </form>`;
}

// Inline controls in the task panel; each saves as soon as it changes (see savePanelField).
const PANEL_CONTROL = 'h-7 w-full cursor-pointer rounded-md border border-line bg-surface pl-2 text-xs font-semibold text-ink outline-none transition hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/15 disabled:opacity-60';

function panelSelectHtml(id, field, label, options, selected) {
  return `<span class="relative block w-full min-w-0">
    <select id="${id}" data-task-field="${field}" aria-label="${label}" class="${PANEL_CONTROL} appearance-none truncate pr-7">${options.map(([value, text]) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>
    <span class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3 w-3')}</span>
  </span>`;
}

function groupPickerHtml(project, task) {
  if (!project.groups.length) return '<span class="text-muted/60">No group</span>';
  return panelSelectHtml('panel-group-select', 'groupId', 'Group', [['', 'No group'], ...project.groups.map((m) => [m.id, m.name])], task.groupId || '');
}

function labelTogglesHtml(project, selectedIds, attrs) {
  return `<div class="flex flex-wrap gap-1.5">${project.labels.map((l) => `<label class="inline-flex cursor-pointer select-none items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[11.5px] font-semibold text-ink-2 transition hover:border-line-strong has-[:checked]:border-accent/50 has-[:checked]:bg-accent/10 has-[:checked]:text-accent-ink">
      <input type="checkbox" ${attrs} value="${esc(l.id)}" class="checkbox-accent h-3 w-3"${selectedIds.has(l.id) ? ' checked' : ''}>
      <span class="h-1.5 w-1.5 rounded-full bg-[var(--lab)]" data-label-color="${esc(l.color)}" style="--lab:${labelColor(l)}" aria-hidden="true"></span>${esc(l.name)}
    </label>`).join('')}</div>`;
}

function formLabelsHtml(project, selectedIds) {
  return project.labels.length
    ? labelTogglesHtml(project, selectedIds, 'name="labelIds"')
    : `<p class="text-[11.5px] text-muted">No labels yet. Create them from the Labels page.</p>`;
}

function formGroupOptionsHtml(project, selectedId) {
  return `<option value="">No group</option>${project.groups.map((m) => `<option value="${esc(m.id)}"${m.id === selectedId ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}`;
}

// Labels and groups can change while a task form is open; refresh only those fields so the draft survives.
function syncFormGroups(project) {
  const select = document.getElementById('tf-group');
  if (select && project) select.innerHTML = formGroupOptionsHtml(project, select.value);
}

function syncFormLabels(project) {
  const box = document.getElementById('tf-labels');
  if (!box || !project) return;
  const checked = new Set([...box.querySelectorAll('input:checked')].map((input) => input.value));
  box.innerHTML = formLabelsHtml(project, checked);
}

function taskViewPanelHtml(project, task) {
  const reminderText = task.reminder && task.reminder !== 'none'
    ? `${esc(REMINDER_LABELS[task.reminder] || task.reminder)}${task.reminderSentAt ? ` <span class="font-normal text-muted">&middot; sent ${esc(relTime(task.reminderSentAt))}</span>` : ''}`
    : '<span class="text-muted/60">No reminder</span>';
  const meta = [
    ['Status', statusPill(project, task)],
    ['Priority', panelSelectHtml('panel-priority-select', 'priority', 'Priority', PRIORITY_OPTIONS, task.priority || 'none')],
    ['Group', groupPickerHtml(project, task)],
    ['Due date', `<input id="panel-due-input" type="date" data-task-field="dueDate" data-saved="${esc(task.dueDate || '')}" value="${esc(task.dueDate || '')}" min="1000-01-01" max="9999-12-31" aria-label="Due date" class="${PANEL_CONTROL} pr-2">`],
    ['Reminder', reminderText],
    ['Created', esc(formatDate(task.createdAt))],
  ];
  const metaHtml = meta.map(([label, value]) => `<div class="bg-surface/85 px-3 py-2"><dt class="text-[10.5px] font-semibold text-muted">${label}</dt><dd class="mt-1 flex min-h-5 items-center gap-1.5 text-xs font-semibold text-ink">${value}</dd></div>`).join('');
  const labelsHtmlBlock = project.labels.length
    ? labelTogglesHtml(project, new Set(task.labels.map((l) => l.id)), 'data-task-field="labelIds"')
    : `<button type="button" class="btn btn-ghost btn-sm" data-action="new-label">${icon('plus')}New label</button>`;

  return `
    <header class="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface/90 px-3.5 sm:px-4">
      <span class="task-id">${esc(task.displayId)}</span>
      ${statusPill(project, task)}
      ${task.archivedAt ? '<span class="chip chip-archived">Archived</span>' : ''}
      <span class="flex-1"></span>
      <button type="button" class="icon-btn -mr-1" data-action="close-panel" aria-label="Close task panel" title="Close (Esc)">${icon('close')}</button>
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5" data-panel-body>
      <h2 class="font-display text-[20px] font-bold leading-snug tracking-[-0.02em] text-ink" id="panel-title">${esc(task.title)}</h2>
      ${task.archivedAt ? `<div class="mt-3.5 alert-warn flex items-start gap-2 px-3 py-2 text-xs leading-relaxed">${icon('archive', 'h-4 w-4 shrink-0')}<span>Archived on ${esc(formatDate(task.archivedAt))}. Restore it to put it back on the board.</span></div>` : ''}
      <dl class="mt-3.5 grid grid-cols-2 lg:grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line">${metaHtml}</dl>
      <section class="mt-4" aria-label="Labels">
        <h3 class="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-2">${icon('labels', 'h-3.5 w-3.5 text-muted')}Labels</h3>
        ${labelsHtmlBlock}
      </section>
      <section class="mt-4" aria-label="Notes">
        <h3 class="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-2">${icon('notes', 'h-3.5 w-3.5 text-muted')}Notes</h3>
        ${task.notes.trim() ? `<div class="md">${renderMarkdown(task.notes)}</div>` : '<p class="text-xs text-muted">No notes on this task yet.</p>'}
      </section>
      <section class="mt-4" aria-label="History">
        <h3 class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink-2">${icon('history', 'h-3.5 w-3.5 text-muted')}History<span class="rounded-full bg-surface-2 px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-muted">${task.history.length}</span></h3>
        ${historyHtml(task)}
      </section>
    </div>
    <div class="flex shrink-0 items-center gap-1 border-t border-line bg-surface-2 px-3.5 py-2.5 sm:px-4">
      ${task.archivedAt
        ? `<button type="button" class="btn btn-ghost btn-sm" data-action="task-restore">${icon('restore')}Restore</button>`
        : `<button type="button" class="btn btn-subtle btn-sm" data-action="task-archive">${icon('archive')}Archive</button>`}
      <button type="button" class="btn btn-subtle btn-sm btn-danger-ghost" data-action="task-delete">${icon('trash')}Delete</button>
      <button type="button" class="btn btn-primary btn-sm ml-auto" data-action="panel-edit">${icon('edit')}Edit</button>
    </div>`;
}

function updatePanelFocus(selector) {
  const el = panel.querySelector(selector);
  if (el) el.focus({ preventScroll: true });
}

function openTask(taskId) {
  const found = findTaskById(taskId);
  if (!found) return;
  if (found.project.id !== state.projectId) state.projectId = found.project.id;
  state.selectedTaskId = taskId;
  state.panelOpen = true;
  state.panelMode = 'view';
  renderAll();
  renderPanel();
  syncPanelClasses();
  syncUrl();
  updatePanelFocus('.panel-close, [data-action="close-panel"]');
}

function startCreateTask() {
  const project = getProject();
  if (!project) return;
  closeSidebar();
  state.selectedTaskId = null;
  state.panelOpen = true;
  state.panelMode = 'create';
  renderAll();
  renderPanel();
  syncPanelClasses();
  syncUrl();
  updatePanelFocus('#tf-title');
}

function startEditTask() {
  if (!getSelectedTask()) return;
  state.panelMode = 'edit';
  renderHeader();
  renderPanel();
  updatePanelFocus('#tf-title');
}

function cancelPanelForm() {
  if (state.panelMode === 'create') {
    closePanel();
    return;
  }
  state.panelMode = 'view';
  renderHeader();
  renderPanel();
  const body = panel.querySelector('[data-panel-body]');
  if (body) body.scrollTop = 0;
  updatePanelFocus('[data-action="panel-edit"]');
}

function closePanel() {
  if (!state.panelOpen) return;
  const prevId = state.selectedTaskId;
  state.panelOpen = false;
  state.selectedTaskId = null;
  state.panelMode = 'view';
  renderAll();
  syncUrl();
  syncPanelClasses();
  if (prevId) {
    const target = document.querySelector(`[data-task-id="${CSS.escape(prevId)}"]`);
    if (target) target.focus({ preventScroll: true });
  }
}

function hidePanelInstant() {
  state.panelOpen = false;
  state.selectedTaskId = null;
  state.panelMode = 'view';
  panel.classList.add('translate-x-full');
  panel.classList.remove('translate-x-0');
  panel.setAttribute('aria-hidden', 'true');
  scrim.classList.add('hidden');
}

function syncPanelClasses() {
  if (state.panelOpen) {
    panel.classList.remove('translate-x-full');
    panel.classList.add('translate-x-0');
    panel.setAttribute('aria-hidden', 'false');
    scrim.classList.remove('hidden');
  } else {
    panel.classList.add('translate-x-full');
    panel.classList.remove('translate-x-0');
    panel.setAttribute('aria-hidden', 'true');
    scrim.classList.add('hidden');
  }
}

/* ------------------------------------------------------------------ */
/* Modals                                                             */
/* ------------------------------------------------------------------ */

function openModal(modal) {
  state.modal = modal;
  renderModal();
  const input = modalRoot.querySelector('#modal-name, #api-key-name, #lane-add-name')
    || modalRoot.querySelector('input:not([type="radio"]):not([data-lane-name-input]), textarea');
  if (input) input.focus({ preventScroll: true });
}

function closeModal() {
  state.modal = null;
  state.newApiKeySecret = '';
  state.laneDeleteTarget = null;
  modalRoot.innerHTML = '';
}

async function openApiKeysModal() {
  closeSidebar();
  try {
    const res = await authedApi('/api/keys');
    state.apiKeys = Array.isArray(res.keys) ? res.keys : [];
  } catch (err) {
    if (err.status !== 401) showToast(err.message || 'Could not load API keys');
    return;
  }
  state.newApiKeySecret = '';
  openModal({ type: 'api-keys' });
}

async function handleApiKeyFormSubmit(event) {
  const form = event.target;
  if (!form || form.id !== 'api-key-form') return;
  event.preventDefault();
  const name = String(new FormData(form).get('name') || '').trim();
  const submit = modalRoot.querySelector('#api-key-submit');
  modalError('');
  if (submit) {
    submit.disabled = true;
    submit.textContent = 'Creating…';
  }
  try {
    const res = await authedApi('/api/keys', { method: 'POST', body: { name } });
    state.newApiKeySecret = res.secret;
    state.apiKeys = [res.key, ...(state.apiKeys || []).filter((k) => k.id !== res.key.id)];
    renderModal();
    showToast('API key created — copy it now');
    const copyBtn = modalRoot.querySelector('[data-action="copy-api-key"]');
    if (copyBtn) copyBtn.focus({ preventScroll: true });
  } catch (err) {
    if (err.status === 401) return;
    modalError(err.message || 'Could not create API key.');
    if (submit) {
      submit.disabled = false;
      submit.innerHTML = `${icon('plus')}Create key`;
    }
  }
}

async function copyApiKey() {
  if (!state.newApiKeySecret) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(state.newApiKeySecret);
    ok = true;
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      const area = document.createElement('textarea');
      area.value = state.newApiKeySecret;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    } catch {
      ok = false;
    }
  }
  showToast(ok ? 'API key copied to clipboard' : 'Could not copy — select the key and copy it manually');
  const btn = modalRoot.querySelector('[data-action="copy-api-key"]');
  if (ok && btn) btn.innerHTML = `${icon('check')}Copied`;
}

async function revokeApiKey(keyId, keyName) {
  if (!keyId) return;
  try {
    await authedApi('/api/keys/' + encodeURIComponent(keyId), { method: 'DELETE' });
    state.apiKeys = (state.apiKeys || []).filter((k) => k.id !== keyId);
    renderModal();
    showToast(`API key “${keyName || 'API key'}” revoked`);
  } catch (err) {
    if (err.status === 401) return;
    modalError(err.message || 'Could not revoke API key.');
  }
}

function modalError(message) {
  const box = modalRoot.querySelector('#modal-error');
  if (!box) return;
  if (message) {
    box.textContent = message;
    box.classList.remove('hidden');
  } else {
    box.classList.add('hidden');
    box.textContent = '';
  }
}

/* Space archive / delete ------------------------------------------- */

function findSpace(projectId) {
  if (!state.data) return null;
  return [...state.data.projects, ...state.data.archivedProjects].find((p) => p.id === projectId) || null;
}

function findLabel(labelId) {
  return getProject()?.labels.find((l) => l.id === labelId) || null;
}

function findGroup(groupId) {
  return getProject()?.groups.find((m) => m.id === groupId) || null;
}

function openSpaceModal(type, projectId) {
  closeSidebar();
  openModal({ type, projectId });
}

async function setSpaceArchived(projectId, archived) {
  const space = findSpace(projectId);
  if (!space) return;
  const buttons = modalRoot.querySelectorAll('[data-space-action]');
  modalError('');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await authedApi(`/api/projects/${projectId}/${archived ? 'archive' : 'restore'}`, { method: 'POST', body: {} });
    closeModal();
    await refreshBoard({ silent: true });
    if (!archived && findSpace(projectId)) selectProject(projectId);
    showToast(`Space “${space.name}” ${archived ? 'archived' : 'restored'}`);
  } catch (err) {
    if (err.status === 401) return;
    buttons.forEach((b) => { b.disabled = false; });
    modalError(err.message || 'Could not update the space.');
  }
}

function openLanesModal() {
  if (!getProject()) return;
  closeSidebar();
  state.laneDeleteTarget = null;
  openModal({ type: 'lanes' });
}

async function refreshLanesModal() {
  await refreshBoard({ silent: true });
  if (state.modal && state.modal.type === 'lanes') renderModal();
}

function moveLane(laneId, direction) {
  const project = getProject();
  if (!project) return;
  const lanes = project.lanes || [];
  const idx = lanes.findIndex((l) => l.id === laneId);
  const next = direction === 'up' ? idx - 1 : idx + 1;
  if (idx < 0 || next < 0 || next >= lanes.length) return;
  modalError('');
  authedApi(`/api/lanes/${encodeURIComponent(laneId)}`, { method: 'PATCH', body: { index: next } })
    .then(() => refreshLanesModal())
    .catch((err) => {
      if (err.status !== 401) modalError(err.message || 'Could not reorder lane');
    });
}

function renameLane(laneId, rawName) {
  const project = getProject();
  const lane = project && project.lanes.find((l) => l.id === laneId);
  const name = String(rawName || '').trim();
  if (!lane || !name || name === lane.name) {
    if (lane && !name) renderModal();
    return;
  }
  modalError('');
  authedApi(`/api/lanes/${encodeURIComponent(laneId)}`, { method: 'PATCH', body: { name } })
    .then(() => {
      showToast('Lane renamed');
      return refreshLanesModal();
    })
    .catch((err) => {
      if (err.status !== 401) modalError(err.message || 'Could not rename lane');
    });
}

function changeLaneStatus(laneId, status) {
  const project = getProject();
  const lane = project && project.lanes.find((l) => l.id === laneId);
  if (!lane || !status || status === lane.status) return;
  modalError('');
  authedApi(`/api/lanes/${encodeURIComponent(laneId)}`, { method: 'PATCH', body: { status } })
    .then(() => {
      showToast('Lane type updated');
      return refreshLanesModal();
    })
    .catch((err) => {
      if (err.status !== 401) modalError(err.message || 'Could not update lane');
    });
}

function requestDeleteLane(laneId) {
  const project = getProject();
  if (!project) return;
  const lanes = project.lanes || [];
  const lane = lanes.find((l) => l.id === laneId);
  if (!lane) return;
  if (lanes.length <= 1) {
    showToast('A space needs at least one lane');
    return;
  }
  const count = project.tasks.filter((t) => t.laneId === laneId).length;
  state.laneDeleteTarget = { laneId, name: lane.name, count };
  modalError('');
  renderModal();
}

async function confirmDeleteLane() {
  const target = state.laneDeleteTarget;
  const project = getProject();
  if (!target || !project) return;
  let moveToLaneId = null;
  if (target.count > 0) {
    const select = modalRoot.querySelector('#lane-move-to');
    moveToLaneId = select ? select.value : '';
    if (!moveToLaneId) {
      modalError('Choose a lane to move the cards to.');
      return;
    }
  }
  const btn = modalRoot.querySelector('[data-action="lane-delete-confirm"]');
  if (btn) btn.disabled = true;
  try {
    const res = await authedApi(`/api/lanes/${encodeURIComponent(target.laneId)}`, { method: 'DELETE', body: moveToLaneId ? { moveToLaneId } : {} });
    state.laneDeleteTarget = null;
    await refreshLanesModal();
    showToast(res.moved ? `Lane deleted — ${res.moved} ${plural(res.moved, 'card')} moved` : 'Lane deleted');
  } catch (err) {
    if (btn) btn.disabled = false;
    if (err.status !== 401) modalError(err.message || 'Could not delete lane');
  }
}

async function handleLaneAddSubmit(event) {
  const form = event.target;
  if (!form || form.id !== 'lane-add-form') return;
  event.preventDefault();
  const project = getProject();
  if (!project) return;
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  const status = String(fd.get('status') || 'todo');
  if (!name) {
    modalError('Enter a name for the new lane.');
    const inp = modalRoot.querySelector('#lane-add-name');
    if (inp) inp.focus();
    return;
  }
  const submit = modalRoot.querySelector('#lane-add-submit');
  if (submit) {
    submit.disabled = true;
    submit.textContent = 'Adding…';
  }
  try {
    await authedApi(`/api/projects/${project.id}/lanes`, { method: 'POST', body: { name, status } });
    await refreshLanesModal();
    showToast(`Lane “${name}” added`);
    const inp = modalRoot.querySelector('#lane-add-name');
    if (inp) inp.focus();
  } catch (err) {
    if (submit) {
      submit.disabled = false;
      submit.innerHTML = `${icon('plus')}Add lane`;
    }
    if (err.status !== 401) modalError(err.message || 'Could not add lane');
  }
}

function renderModal() {
  const modal = state.modal;
  if (!modal) {
    modalRoot.innerHTML = '';
    return;
  }
  if (modal.type === 'api-keys') {
    const keys = state.apiKeys || [];
    const keyRows = keys.length
      ? keys.map((k) => `<li class="flex items-center gap-2.5 border-b border-row-line py-2.5 last:border-b-0">
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px] font-semibold text-ink">${esc(k.name)}</span>
            <span class="mt-0.5 block truncate font-mono text-[10.5px] text-muted">${esc(k.prefix)}&hellip; &middot; Created ${esc(formatDate(k.createdAt))}${k.lastUsedAt ? ` &middot; Used ${esc(relTime(k.lastUsedAt))}` : ' &middot; Never used'}</span>
          </span>
          <button type="button" class="icon-btn h-7 w-7 text-muted transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" data-action="revoke-api-key" data-key-id="${esc(k.id)}" data-key-name="${esc(k.name)}" aria-label="Revoke ${esc(k.name)}" title="Revoke key">${icon('trash', 'h-3.5 w-3.5')}</button>
        </li>`).join('')
      : '<li class="py-4 text-center text-xs text-muted">No API keys yet.</li>';
    const secretBox = state.newApiKeySecret ? `
      <div class="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-500/30 dark:bg-emerald-500/10">
        <p class="text-[11.5px] font-semibold text-emerald-800 dark:text-emerald-300">New API key created — copy it now. It won’t be shown again.</p>
        <div class="mt-2 flex items-center gap-2">
          <code class="min-w-0 flex-1 select-all overflow-x-auto whitespace-nowrap rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-ink dark:border-emerald-500/30 dark:bg-surface">${esc(state.newApiKeySecret)}</code>
          <button type="button" class="btn btn-primary btn-sm shrink-0" data-action="copy-api-key">${icon('copy')}Copy</button>
        </div>
      </div>` : '';
    modalRoot.innerHTML = `
      <div class="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" data-modal-backdrop>
        <div class="flex max-h-[88dvh] w-full max-w-[480px] flex-col rounded-t-2xl border border-line bg-surface shadow-pop sm:rounded-2xl" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="flex items-start gap-2.5 border-b border-line px-4 py-4 sm:px-5">
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">${icon('key', 'h-4 w-4')}</span>
            <div class="min-w-0 flex-1">
              <h2 id="modal-title" class="font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">API keys</h2>
              <p class="mt-0.5 text-[11.5px] leading-relaxed text-muted">Use a key as <code class="rounded bg-surface-2 px-1 py-0.5 font-mono text-[10.5px] text-ink-2">Authorization: Bearer &lt;key&gt;</code> or <code class="rounded bg-surface-2 px-1 py-0.5 font-mono text-[10.5px] text-ink-2">X-API-Key</code>. Keys have full access to your boards — keep them secret.</p>
            </div>
            <button type="button" class="icon-btn -mr-1 -mt-1 h-8 w-8" data-action="modal-cancel" aria-label="Close">${icon('close')}</button>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            <p id="modal-error" class="alert-error mb-3 hidden" role="alert"></p>
            ${secretBox}
            <form id="api-key-form" class="flex items-end gap-2" novalidate>
              <div class="min-w-0 flex-1">
                <label class="field-label" for="api-key-name">New key name <span class="font-normal text-muted/70">(optional)</span></label>
                <input id="api-key-name" name="name" type="text" class="field" maxlength="60" placeholder="e.g. Claude, Zapier, CLI" autocomplete="off">
              </div>
              <button type="submit" id="api-key-submit" class="btn btn-primary">${icon('plus')}Create key</button>
            </form>
            <div class="mt-4">
              <h3 class="mb-1 text-[11px] font-semibold text-muted">Active keys</h3>
              <ul class="flex flex-col">${keyRows}</ul>
            </div>
          </div>
        </div>
      </div>`;
    return;
  }
  if (modal.type === 'lanes') {
    const project = getProject();
    if (!project) {
      modalRoot.innerHTML = '';
      return;
    }
    const lanes = project.lanes || [];
    const target = state.laneDeleteTarget;
    const targetLane = target ? lanes.find((l) => l.id === target.laneId) : null;
    const rows = lanes.map((lane, idx) => `
      <li class="flex items-center gap-1.5 border-b border-row-line py-2 last:border-b-0">
        <div class="flex shrink-0 flex-col">
          <button type="button" class="grid h-4 w-5 place-items-center rounded text-muted transition hover:bg-ink/5 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent" data-action="lane-move" data-lane-id="${esc(lane.id)}" data-direction="up" aria-label="Move ${esc(lane.name)} up" title="Move up"${idx === 0 ? ' disabled' : ''}>${icon('chevron', 'h-3 w-3 rotate-180')}</button>
          <button type="button" class="grid h-4 w-5 place-items-center rounded text-muted transition hover:bg-ink/5 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent" data-action="lane-move" data-lane-id="${esc(lane.id)}" data-direction="down" aria-label="Move ${esc(lane.name)} down" title="Move down"${idx === lanes.length - 1 ? ' disabled' : ''}>${icon('chevron', 'h-3 w-3')}</button>
        </div>
        <input type="text" class="field h-8 min-w-0 flex-1 text-xs" value="${esc(lane.name)}" maxlength="40" data-lane-name-input data-lane-id="${esc(lane.id)}" aria-label="Lane name">
        <div class="relative w-[104px] shrink-0">
          <select class="field h-8 appearance-none pr-6 text-xs" data-lane-status-select data-lane-id="${esc(lane.id)}" aria-label="Lane type">
            ${LANE_STATUS_OPTIONS.map(([value, label]) => `<option value="${value}"${lane.status === value ? ' selected' : ''}>${label}</option>`).join('')}
          </select>
          <span class="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3 w-3')}</span>
        </div>
        <button type="button" class="icon-btn h-8 w-8 shrink-0 text-muted transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" data-action="lane-delete" data-lane-id="${esc(lane.id)}" aria-label="Delete lane ${esc(lane.name)}" title="${lanes.length <= 1 ? 'A space needs at least one lane' : 'Delete lane'}"${lanes.length <= 1 ? ' disabled' : ''}>${icon('trash', 'h-3.5 w-3.5')}</button>
      </li>`).join('');
    const deletePanel = target && targetLane ? `
      <div class="alert-warn mb-3 p-3 text-xs leading-relaxed">
        <p class="font-semibold">Delete lane “${esc(target.name)}”?</p>
        ${target.count > 0 ? `
          <p class="mt-1">Its ${target.count} ${plural(target.count, 'card')} will be moved to another lane — cards are never orphaned.</p>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <select id="lane-move-to" class="field h-8 w-auto min-w-[150px] text-xs" aria-label="Move cards to lane">
              ${lanes.filter((l) => l.id !== target.laneId).map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-danger btn-sm" data-action="lane-delete-confirm">Move ${target.count} &amp; delete</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="lane-delete-cancel">Cancel</button>
          </div>` : `
          <p class="mt-1">This lane is empty.</p>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" class="btn btn-danger btn-sm" data-action="lane-delete-confirm">Delete lane</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="lane-delete-cancel">Cancel</button>
          </div>`}
      </div>` : '';
    modalRoot.innerHTML = `
      <div class="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" data-modal-backdrop>
        <div class="flex max-h-[88dvh] w-full max-w-[500px] flex-col rounded-t-2xl border border-line bg-surface shadow-pop sm:rounded-2xl" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="flex items-start gap-2.5 border-b border-line px-4 py-4 sm:px-5">
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">${icon('board', 'h-4 w-4')}</span>
            <div class="min-w-0 flex-1">
              <h2 id="modal-title" class="font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">Lanes</h2>
              <p class="mt-0.5 text-[11.5px] leading-relaxed text-muted">Rename, reorder, add, or remove lanes in ${esc(project.name)}. Type controls how a lane behaves (Done lanes complete cards).</p>
            </div>
            <button type="button" class="icon-btn -mr-1 -mt-1 h-8 w-8" data-action="modal-cancel" aria-label="Close">${icon('close')}</button>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            <p id="modal-error" class="alert-error mb-3 hidden" role="alert"></p>
            ${deletePanel}
            <ul class="flex flex-col">${rows}</ul>
            <form id="lane-add-form" class="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4" novalidate>
              <div class="min-w-0 flex-1">
                <label class="field-label" for="lane-add-name">New lane</label>
                <input id="lane-add-name" name="name" type="text" class="field h-8 text-xs" maxlength="40" placeholder="e.g. Review, Blocked, Shipped" autocomplete="off">
              </div>
              <div class="w-[112px] shrink-0">
                <label class="field-label" for="lane-add-status">Type</label>
                <div class="relative">
                  <select id="lane-add-status" name="status" class="field h-8 appearance-none pr-6 text-xs">
                    ${LANE_STATUS_OPTIONS.map(([value, label]) => `<option value="${value}"${value === 'todo' ? ' selected' : ''}>${label}</option>`).join('')}
                  </select>
                  <span class="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3 w-3')}</span>
                </div>
              </div>
              <button type="submit" id="lane-add-submit" class="btn btn-primary btn-sm">${icon('plus')}Add lane</button>
            </form>
          </div>
        </div>
      </div>`;
    return;
  }
  if (modal.type === 'space-options' || modal.type === 'archived-spaces') {
    const listing = modal.type === 'archived-spaces';
    const space = listing ? null : findSpace(modal.projectId);
    if (!listing && !space) {
      closeModal();
      return;
    }
    const body = listing
      ? `<ul class="flex max-h-[50dvh] flex-col overflow-y-auto">${state.data.archivedProjects.map((p) => `<li class="flex items-center gap-1.5 border-b border-row-line py-2 last:border-b-0">
          <span class="min-w-0 flex-1"><span class="block truncate text-[13px] font-semibold text-ink">${esc(p.name)}</span><span class="block truncate text-[10.5px] text-muted">${esc(p.key)} &middot; ${p.tasks.length} ${plural(p.tasks.length, 'task')} &middot; Archived ${esc(formatDate(p.archivedAt))}</span></span>
          <button type="button" class="btn btn-ghost btn-sm" data-space-action data-action="space-restore" data-project-id="${esc(p.id)}" aria-label="Restore ${esc(p.name)}">${icon('restore')}Restore</button>
          <button type="button" class="icon-btn btn-danger-ghost" data-space-action data-action="space-delete" data-project-id="${esc(p.id)}" aria-label="Delete ${esc(p.name)}" title="Delete permanently">${icon('trash')}</button>
        </li>`).join('') || '<li class="py-4 text-center text-xs text-muted">No archived spaces.</li>'}</ul>`
      : `<div class="flex flex-col gap-3">
          <form id="modal-form" data-modal-type="rename-space" novalidate>
            <label class="field-label" for="modal-name">Space name</label>
            <div class="flex items-center gap-2">
              <input id="modal-name" name="name" type="text" class="field min-w-0 flex-1" maxlength="80" value="${esc(space.name)}" autocomplete="off" required>
              <button type="submit" id="modal-submit" class="btn btn-primary">Rename</button>
            </div>
            <p class="mt-1.5 text-[11px] text-muted">Task IDs keep the prefix ${esc(space.key)}.</p>
          </form>
          <div class="border-t border-line pt-3"><p class="mb-2 text-xs leading-relaxed text-muted">Archiving hides this space and pauses its reminders. Nothing is lost, and you can restore it anytime.</p>
          <button type="button" class="btn btn-ghost btn-sm w-full" data-space-action data-action="space-archive" data-project-id="${esc(space.id)}">${icon('archive')}Archive space</button></div>
          <div class="border-t border-line pt-3"><p class="mb-2 text-xs leading-relaxed text-muted">Deleting removes the space and everything in it for good.</p>
          <button type="button" class="btn btn-danger btn-sm w-full" data-space-action data-action="space-delete" data-project-id="${esc(space.id)}">${icon('trash')}Delete space…</button></div>
        </div>`;
    modalRoot.innerHTML = `
      <div class="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" data-modal-backdrop>
        <div class="w-full max-w-[380px] rounded-t-2xl border border-line bg-surface p-4 shadow-pop sm:rounded-2xl sm:p-5" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="mb-3 flex items-center gap-2.5">
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">${icon(listing ? 'archive' : 'folder', 'h-4 w-4')}</span>
            <h2 id="modal-title" class="min-w-0 flex-1 truncate font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">${listing ? 'Archived spaces' : esc(space.name)}</h2>
            <button type="button" class="icon-btn -mr-1" data-action="modal-cancel" aria-label="Close">${icon('close')}</button>
          </div>
          <p id="modal-error" class="alert-error mb-3 hidden" role="alert"></p>
          ${body}
        </div>
      </div>`;
    return;
  }
  const project = getProject();
  if (modal.type === 'label-options' || modal.type === 'group-options') {
    const kind = modal.type === 'label-options' ? 'label' : 'group';
    const item = kind === 'label' ? findLabel(modal.labelId) : findGroup(modal.groupId);
    if (!item) {
      closeModal();
      return;
    }
    modalRoot.innerHTML = `
      <div class="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" data-modal-backdrop>
        <div class="w-full max-w-[380px] rounded-t-2xl border border-line bg-surface p-4 shadow-pop sm:rounded-2xl sm:p-5" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="mb-3 flex items-center gap-2.5">
            <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">${icon(`${kind}s`, 'h-4 w-4')}</span>
            <h2 id="modal-title" class="min-w-0 flex-1 truncate font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">${esc(item.name)}</h2>
            <button type="button" class="icon-btn -mr-1" data-action="modal-cancel" aria-label="Close">${icon('close')}</button>
          </div>
          <p id="modal-error" class="alert-error mb-3 hidden" role="alert"></p>
          <div class="flex flex-col gap-3">
            <form id="modal-form" data-modal-type="rename-${kind}" novalidate>
              <label class="field-label" for="modal-name">${cap(kind)} name</label>
              <div class="flex items-center gap-2">
                <input id="modal-name" name="name" type="text" class="field min-w-0 flex-1" maxlength="${kind === 'label' ? 40 : 80}" value="${esc(item.name)}" autocomplete="off" required>
                <button type="submit" id="modal-submit" class="btn btn-primary">Rename</button>
              </div>
            </form>
            <div class="border-t border-line pt-3"><p class="mb-2 text-xs leading-relaxed text-muted">${kind === 'label' ? 'Deleting takes this label off every task.' : 'Deleting leaves its tasks with no group.'} The tasks stay.</p>
            <button type="button" class="btn btn-danger btn-sm w-full" data-action="${kind}-delete" data-${kind}-id="${esc(item.id)}">${icon('trash')}Delete ${kind}…</button></div>
          </div>
        </div>
      </div>`;
    return;
  }
  const buttons = (submitLabel, danger = false) => `<div class="mt-4 flex justify-end gap-2">
    <button type="button" class="btn btn-ghost btn-sm" data-action="modal-cancel">Cancel</button>
    <button type="submit" id="modal-submit" class="btn btn-sm ${danger ? 'bg-red-600 text-white shadow-sm hover:bg-red-700' : 'btn-primary'}">${esc(submitLabel)}</button>
  </div>`;
  const wrap = (title, body, submitLabel, { danger = false, iconName = 'plus' } = {}) => `
    <div class="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" data-modal-backdrop>
      <div class="w-full max-w-[380px] rounded-t-2xl border border-line bg-surface p-4 shadow-pop sm:rounded-2xl sm:p-5" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="mb-3 flex items-center gap-2.5">
          <span class="grid h-8 w-8 place-items-center rounded-lg ${danger ? 'tone-error' : 'bg-accent-soft text-accent'}">${icon(iconName, 'h-4 w-4')}</span>
          <h2 id="modal-title" class="font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">${esc(title)}</h2>
        </div>
        <p id="modal-error" class="alert-error mb-3 hidden" role="alert"></p>
        <form id="modal-form" data-modal-type="${esc(modal.type)}" novalidate>${body}${buttons(submitLabel, danger)}</form>
      </div>
    </div>`;

  if (modal.type === 'new-space') {
    modalRoot.innerHTML = wrap('New space', `
      <div>
        <label class="field-label" for="modal-name">Space name</label>
        <input id="modal-name" name="name" type="text" class="field" maxlength="80" placeholder="Marketing site" autocomplete="off" required>
      </div>
      <div class="mt-3">
        <span class="field-label">Accent color</span>
        ${swatchesHtml('color', PROJECT_SWATCHES, 'indigo')}
      </div>`, 'Create space', { iconName: 'folder' });
  } else if (modal.type === 'new-label') {
    modalRoot.innerHTML = wrap('New label', `
      <div>
        <label class="field-label" for="modal-name">Label name</label>
        <input id="modal-name" name="name" type="text" class="field" maxlength="40" placeholder="Content" autocomplete="off" required>
      </div>
      <div class="mt-3">
        <span class="field-label">Color</span>
        ${swatchesHtml('color', LABEL_SWATCHES, 'blue')}
      </div>`, 'Create label', { iconName: 'labels' });
  } else if (modal.type === 'new-group') {
    modalRoot.innerHTML = wrap('New group', `
      <div>
        <label class="field-label" for="modal-name">Group name</label>
        <input id="modal-name" name="name" type="text" class="field" maxlength="80" placeholder="Q1 launch" autocomplete="off" required>
      </div>
      <div class="mt-3">
        <label class="field-label" for="modal-desc">Description <span class="font-normal text-muted/70">(optional)</span></label>
        <textarea id="modal-desc" name="description" rows="2" class="field text-[12.5px]" maxlength="500" placeholder="What belongs in this group?"></textarea>
      </div>`, 'Create group', { iconName: 'groups' });
  } else if (modal.type === 'delete-task') {
    modalRoot.innerHTML = wrap('Delete this task?', `
      <p class="text-xs leading-relaxed text-muted">This permanently removes <strong class="font-semibold text-ink">${esc(modal.displayId)} — ${esc(modal.title)}</strong> and its history. This can’t be undone.</p>
      <p class="mt-2 text-xs leading-relaxed text-muted">If you only want it off the board, archive it instead.</p>`, 'Delete permanently', { danger: true, iconName: 'trash' });
  } else if (modal.type === 'delete-label') {
    const label = findLabel(modal.labelId);
    if (!label) {
      closeModal();
      return;
    }
    const used = project.tasks.filter((t) => t.labels.some((l) => l.id === label.id)).length;
    modalRoot.innerHTML = wrap('Delete this label?', `
      <p class="text-xs leading-relaxed text-muted">This permanently deletes <strong class="break-words font-semibold text-ink">${esc(label.name)}</strong>${used ? ` and takes it off ${used} ${plural(used, 'task')} (including archived ones). The tasks stay.` : '. No tasks use it.'} This can’t be undone.</p>`, 'Delete label', { danger: true, iconName: 'trash' });
  } else if (modal.type === 'delete-group') {
    const group = findGroup(modal.groupId);
    if (!group) {
      closeModal();
      return;
    }
    const used = project.tasks.filter((t) => t.groupId === group.id).length;
    modalRoot.innerHTML = wrap('Delete this group?', `
      <p class="text-xs leading-relaxed text-muted">This permanently deletes <strong class="break-words font-semibold text-ink">${esc(group.name)}</strong>${used ? ` and leaves ${used} ${plural(used, 'task')} (including archived ones) with no group. The tasks stay.` : '. No tasks are in it.'} This can’t be undone.</p>`, 'Delete group', { danger: true, iconName: 'trash' });
  } else if (modal.type === 'delete-space') {
    const space = findSpace(modal.projectId);
    if (!space) {
      closeModal();
      return;
    }
    const total = space.tasks.length;
    modalRoot.innerHTML = wrap('Delete this space?', `
      <p class="text-xs leading-relaxed text-muted">This permanently removes <strong class="font-semibold text-ink">${esc(space.name)}</strong>, its ${total} ${plural(total, 'task')} (including archived ones), lanes, labels, groups, and history. This can’t be undone.</p>
      ${space.archivedAt ? '' : '<p class="mt-2 text-xs leading-relaxed text-muted">If you might need it later, archive it instead.</p>'}
      <div class="mt-3">
        <label class="field-label" for="modal-name">Type <strong class="font-mono text-ink">${esc(space.key)}</strong> to confirm</label>
        <input id="modal-name" name="confirm" type="text" class="field" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
      </div>`, 'Delete permanently', { danger: true, iconName: 'trash' });
  }
}

async function handleModalSubmit(event) {
  event.preventDefault();
  const form = event.target;
  if (!form || form.id !== 'modal-form' || !state.modal) return;
  const type = form.dataset.modalType;
  const project = getProject();
  const fd = new FormData(form);
  const submit = modalRoot.querySelector('#modal-submit');
  const label = submit ? submit.textContent : '';
  modalError('');

  if (submit) {
    submit.disabled = true;
    submit.textContent = type.startsWith('delete-') ? 'Deleting…' : type.startsWith('rename-') ? 'Saving…' : 'Creating…';
  }

  try {
    if (type === 'new-space') {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the space.');
      const res = await authedApi('/api/projects', { method: 'POST', body: { name, color: String(fd.get('color') || 'indigo') } });
      closeModal();
      state.projectId = res.project.id;
      state.view = 'board';
      state.labels.clear();
      state.groupId = null;
      state.showArchived = false;
      state.query = '';
      searchInput.value = '';
      state.selectedTaskId = null;
      state.panelOpen = false;
      state.panelMode = 'view';
      await refreshBoard({ silent: true });
      renderAll();
      syncPanelClasses();
      syncUrl();
      closeSidebar();
      showToast(`Space “${res.project.name}” created`);
    } else if (type === 'new-label') {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the label.');
      await authedApi(`/api/projects/${project.id}/labels`, { method: 'POST', body: { name, color: String(fd.get('color') || 'blue') } });
      closeModal();
      await refreshBoard({ silent: true });
      showToast(`Label “${name}” created`);
    } else if (type === 'new-group') {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the group.');
      await authedApi(`/api/projects/${project.id}/groups`, { method: 'POST', body: { name, description: String(fd.get('description') || '') } });
      closeModal();
      await refreshBoard({ silent: true });
      showToast(`Group “${name}” created`);
    } else if (type === 'delete-task') {
      await authedApi(`/api/tasks/${state.modal.taskId}`, { method: 'DELETE' });
      closeModal();
      state.panelOpen = false;
      state.selectedTaskId = null;
      state.panelMode = 'view';
      await refreshBoard({ silent: true });
      renderAll();
      syncPanelClasses();
      syncUrl();
      showToast('Task deleted');
    } else if (type === 'rename-space') {
      const space = findSpace(state.modal.projectId);
      if (!space) throw new Error('This space no longer exists.');
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the space.');
      const res = await authedApi(`/api/projects/${space.id}`, { method: 'PATCH', body: { name } });
      closeModal();
      await refreshBoard({ silent: true });
      if (res.changed) showToast(`Space renamed to “${res.project.name}”`);
    } else if (type === 'rename-label') {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the label.');
      const res = await authedApi(`/api/labels/${state.modal.labelId}`, { method: 'PATCH', body: { name } });
      closeModal();
      await refreshBoard({ silent: true });
      if (res.changed) showToast(`Label renamed to “${res.label.name}”`);
    } else if (type === 'delete-label') {
      await authedApi(`/api/labels/${state.modal.labelId}`, { method: 'DELETE' });
      closeModal();
      await refreshBoard({ silent: true });
      showToast('Label deleted');
    } else if (type === 'rename-group') {
      const name = String(fd.get('name') || '').trim();
      if (!name) throw new Error('Enter a name for the group.');
      const res = await authedApi(`/api/groups/${state.modal.groupId}`, { method: 'PATCH', body: { name } });
      closeModal();
      await refreshBoard({ silent: true });
      if (res.changed) showToast(`Group renamed to “${res.group.name}”`);
    } else if (type === 'delete-group') {
      await authedApi(`/api/groups/${state.modal.groupId}`, { method: 'DELETE' });
      closeModal();
      await refreshBoard({ silent: true });
      showToast('Group deleted');
    } else if (type === 'delete-space') {
      const space = findSpace(state.modal.projectId);
      if (!space) throw new Error('This space no longer exists.');
      if (String(fd.get('confirm') || '').trim().toUpperCase() !== space.key.toUpperCase()) throw new Error(`Type ${space.key} to confirm.`);
      await authedApi(`/api/projects/${space.id}`, { method: 'DELETE' });
      closeModal();
      await refreshBoard({ silent: true });
      showToast(`Space “${space.name}” deleted`);
    }
  } catch (err) {
    if (err.status === 401) return;
    modalError(err.message || 'Something went wrong. Please try again.');
    if (submit) {
      submit.disabled = false;
      submit.textContent = label;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Task actions                                                       */
/* ------------------------------------------------------------------ */

async function submitTaskForm(form) {
  const mode = form.dataset.mode;
  const fd = new FormData(form);
  const payload = {
    title: String(fd.get('title') || '').trim(),
    notes: String(fd.get('notes') || ''),
    laneId: String(fd.get('laneId') || ''),
    priority: String(fd.get('priority') || 'none'),
    groupId: String(fd.get('groupId') || '') || null,
    reminder: String(fd.get('reminder') || 'none'),
    dueDate: String(fd.get('dueDate') || '') || null,
    labelIds: fd.getAll('labelIds').map(String),
  };
  if (!payload.title) {
    showToast('Add a title for the task');
    updatePanelFocus('#tf-title');
    return;
  }
  const submit = form.querySelector('#tf-submit');
  const busyLabel = mode === 'create' ? 'Creating…' : 'Saving…';
  const idleLabel = mode === 'create' ? 'Create task' : 'Save changes';
  if (submit) {
    submit.disabled = true;
    submit.textContent = busyLabel;
  }
  try {
    if (mode === 'create') {
      const project = getProject();
      const res = await authedApi(`/api/projects/${project.id}/tasks`, { method: 'POST', body: payload });
      state.panelMode = 'view';
      state.selectedTaskId = res.task.id;
      state.panelOpen = true;
      await refreshBoard({ silent: true });
      renderPanel();
      syncPanelClasses();
      syncUrl();
      showToast(`${res.task.displayId} created`);
      updatePanelFocus('[data-action="close-panel"]');
    } else {
      await authedApi(`/api/tasks/${form.dataset.taskId}`, { method: 'PATCH', body: payload });
      state.panelMode = 'view';
      await refreshBoard({ silent: true });
      renderPanel();
      syncPanelClasses();
      showToast('Task saved');
      updatePanelFocus('[data-action="close-panel"]');
    }
  } catch (err) {
    if (submit) {
      submit.disabled = false;
      submit.textContent = idleLabel;
    }
    if (err.status !== 401) showToast(err.message || 'Could not save the task');
  }
}

async function moveTaskToLane(taskId, laneId) {
  const found = findTaskById(taskId);
  if (!found) return;
  const { task, project } = found;
  if (task.laneId === laneId) return;
  const lane = project.lanes.find((l) => l.id === laneId);
  try {
    await authedApi(`/api/tasks/${taskId}`, { method: 'PATCH', body: { laneId } });
    await refreshBoard({ silent: true });
    showToast(`Moved ${task.displayId} to ${lane ? lane.name : 'lane'}`);
  } catch (err) {
    if (err.status !== 401) showToast(err.message || 'Could not move the task');
  }
}

let dueTimer = null;

// Date inputs fire "change" for every typed segment, so wait for a pause (or blur / Enter),
// and never save a half-typed date.
function commitDueDate(input) {
  clearTimeout(dueTimer);
  if (input.disabled || !input.isConnected || !input.validity.valid || input.value === input.dataset.saved) return;
  savePanelField(input);
}

async function savePanelField(control) {
  const taskId = state.selectedTaskId;
  const field = control.dataset.taskField;
  const picked = control.selectedOptions ? control.selectedOptions[0].textContent : '';
  let value = control.value || null;
  let message;
  let focus = `#${control.id}`;
  if (field === 'labelIds') {
    value = [...panel.querySelectorAll('[data-task-field="labelIds"]:checked')].map((el) => el.value);
    message = 'Labels updated';
    focus = `[data-task-field="labelIds"][value="${CSS.escape(control.value)}"]`;
  } else if (field === 'priority') message = value === 'none' ? 'Priority cleared' : `Priority changed to ${picked}`;
  else if (field === 'dueDate') message = value ? `Due date set to ${formatDue(value)}` : 'Due date cleared';
  else message = value ? `Group changed to ${picked}` : 'Group cleared';

  // Block other edits while saving so none of them can write back stale values.
  panel.querySelectorAll('[data-task-field], [data-action="panel-edit"]').forEach((el) => { el.disabled = true; });
  try {
    await authedApi(`/api/tasks/${taskId}`, { method: 'PATCH', body: { [field]: value } });
    await refreshBoard({ silent: true });
    showToast(message);
  } catch (err) {
    if (err.status === 401) return;
    showToast(err.message || 'Could not save the change');
  }
  if (state.panelOpen && state.panelMode === 'view' && state.selectedTaskId === taskId) {
    renderPanel();
    updatePanelFocus(focus);
  }
}

async function archiveSelectedTask(archived) {
  const task = getSelectedTask();
  if (!task) return;
  try {
    await authedApi(`/api/tasks/${task.id}/${archived ? 'archive' : 'restore'}`, { method: 'POST', body: {} });
    await refreshBoard({ silent: true });
    state.panelMode = 'view';
    renderPanel();
    syncPanelClasses();
    showToast(archived ? 'Task archived' : 'Task restored');
    updatePanelFocus(archived ? '[data-action="task-restore"]' : '[data-action="panel-edit"]');
  } catch (err) {
    if (err.status !== 401) showToast(err.message || 'Could not update the task');
  }
}

function promptDeleteTask() {
  const task = getSelectedTask();
  if (!task) return;
  openModal({ type: 'delete-task', taskId: task.id, displayId: task.displayId, title: task.title });
}

/* ------------------------------------------------------------------ */
/* Multi-select + bulk group edit                                     */
/* ------------------------------------------------------------------ */

// A selection belongs to one space and one scope (active or archived tasks).
function selectionScope() {
  const project = getProject();
  return project ? `${project.id}:${state.showArchived}` : '';
}

function startSelecting() {
  if (!getProject()) return;
  state.selecting = true;
  state.selected.clear();
  state.selectScope = selectionScope();
  syncSelectionUI();
}

function stopSelecting() {
  if (state.bulkBusy) return;
  state.selecting = false;
  state.selected.clear();
  syncSelectionUI();
}

function toggleSelected(taskId) {
  if (state.bulkBusy) return;
  if (state.selected.has(taskId)) state.selected.delete(taskId);
  else state.selected.add(taskId);
  syncSelectionUI();
}

function allVisibleSelected() {
  const project = getProject();
  const visible = project ? visibleTasks(project) : [];
  return visible.length > 0 && visible.every((t) => state.selected.has(t.id));
}

function toggleSelectAll() {
  const project = getProject();
  if (!project || state.bulkBusy) return;
  if (allVisibleSelected()) state.selected.clear();
  else visibleTasks(project).forEach((t) => state.selected.add(t.id));
  syncSelectionUI();
}

// Click or keyboard activation of a card/row: pick it while selecting, otherwise open it.
function activateTask(taskId) {
  if (state.selecting) toggleSelected(taskId);
  else openTask(taskId);
}

function bulkBarHtml(project) {
  const picker = project.groups.length
    ? `<span class="relative block min-w-0 flex-1 sm:w-[200px] sm:flex-none">
        <select id="bulk-group" class="field h-8 appearance-none truncate pr-7 text-xs" aria-label="Group for selected tasks">
          <option value="">Choose group…</option><option value="none">No group</option>
          ${project.groups.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}
        </select>
        <span class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted">${icon('chevron', 'h-3 w-3')}</span>
      </span>
      <button type="button" id="bulk-apply" class="btn btn-primary btn-sm" data-action="bulk-apply">Set group</button>`
    : `<span class="text-xs text-muted">No groups in this space yet.</span>
      <button type="button" class="btn btn-primary btn-sm" data-action="new-group">${icon('plus')}New group</button>`;
  return `<span class="flex flex-1 items-center gap-2">
      <span id="bulk-count" class="text-xs font-semibold tabular-nums text-ink" role="status"></span>
      <button type="button" id="bulk-all" class="btn btn-subtle btn-sm" data-action="select-all"></button>
    </span>
    <span class="flex w-full min-w-0 items-center gap-2 sm:w-auto">${picker}
      <button type="button" id="bulk-cancel" class="btn btn-ghost btn-sm" data-action="toggle-select">Cancel</button>
    </span>`;
}

// Updates selection state in place, so picking cards never resets lane scroll or focus.
function syncSelectionUI() {
  const project = getProject();
  if (state.selecting && ((state.view !== 'board' && state.view !== 'list') || state.selectScope !== selectionScope())) {
    state.selecting = false;
    state.selected.clear();
  }
  const { selecting } = state;
  if (selecting) {
    const existing = new Set(project.tasks.map((t) => t.id));
    for (const id of [...state.selected]) if (!existing.has(id)) state.selected.delete(id);
  }

  appRoot.classList.toggle('is-selecting', selecting);
  viewEl.querySelectorAll('[data-action="open-task"]').forEach((el) => {
    const on = selecting && state.selected.has(el.dataset.taskId);
    const attr = el.tagName === 'TR' ? 'aria-selected' : 'aria-pressed';
    el.classList.toggle('is-selected', on);
    if (selecting) el.setAttribute(attr, String(on));
    else el.removeAttribute(attr);
  });
  toolbar.querySelector('[data-action="toggle-select"]')?.setAttribute('aria-pressed', String(selecting));

  bulkBar.classList.toggle('hidden', !selecting);
  bulkBar.classList.toggle('flex', selecting);
  if (!selecting) {
    bulkBar.innerHTML = '';
    bulkBar.dataset.groups = '';
    return;
  }
  // Rebuild only when the groups change, keeping the current choice.
  const groupsKey = JSON.stringify([project.id, project.groups]);
  if (bulkBar.dataset.groups !== groupsKey) {
    const previous = $('#bulk-group')?.value || '';
    bulkBar.innerHTML = bulkBarHtml(project);
    bulkBar.dataset.groups = groupsKey;
    const rebuilt = $('#bulk-group');
    if (rebuilt && (previous === 'none' || project.groups.some((m) => m.id === previous))) rebuilt.value = previous;
  }
  const count = state.selected.size;
  const visibleIds = new Set(visibleTasks(project).map((t) => t.id));
  const hidden = [...state.selected].filter((id) => !visibleIds.has(id)).length;
  const countText = `${count} selected${hidden ? ` (${hidden} hidden by filters)` : ''}`;
  if ($('#bulk-count').textContent !== countText) $('#bulk-count').textContent = countText;
  $('#bulk-all').textContent = allVisibleSelected() ? 'Clear' : 'Select all';
  $('#bulk-all').disabled = state.bulkBusy;
  $('#bulk-cancel').disabled = state.bulkBusy;
  const select = $('#bulk-group');
  if (select) {
    select.disabled = state.bulkBusy;
    $('#bulk-apply').disabled = state.bulkBusy || !count || !select.value;
    $('#bulk-apply').textContent = state.bulkBusy ? 'Saving…' : 'Set group';
  }
}

async function applyBulkGroup() {
  const project = getProject();
  const select = $('#bulk-group');
  const taskIds = [...state.selected];
  if (!project || !select || !select.value || !taskIds.length || state.bulkBusy) return;
  const groupId = select.value === 'none' ? null : select.value;
  const groupName = select.selectedOptions[0].textContent;
  state.bulkBusy = true;
  syncSelectionUI();
  try {
    await authedApi(`/api/projects/${project.id}/tasks`, { method: 'PATCH', body: { taskIds, groupId } });
    await refreshBoard({ silent: true });
    state.bulkBusy = false;
    stopSelecting();
    const what = `${taskIds.length} ${plural(taskIds.length, 'task')}`;
    showToast(groupId ? `${what} set to ${groupName}` : `Group cleared on ${what}`);
    toolbar.querySelector('[data-action="toggle-select"]')?.focus({ preventScroll: true });
  } catch (err) {
    state.bulkBusy = false;
    syncSelectionUI();
    if (err.status !== 401) showToast(err.message || 'Could not change the group');
  }
}

/* ------------------------------------------------------------------ */
/* URL + location                                                     */
/* ------------------------------------------------------------------ */

function syncUrl() {
  if (!state.user) return;
  const params = new URLSearchParams();
  const project = getProject();
  if (project) params.set('project', project.key);
  if (state.panelOpen && state.panelMode === 'view') {
    const task = getSelectedTask();
    if (task) params.set('task', task.displayId);
  }
  const q = state.query.trim();
  if (q) params.set('q', q);
  const qs = params.toString();
  history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}#/${state.view}`);
}

function applyLocation() {
  if (!state.user) return;
  const params = new URLSearchParams(location.search);
  const rawView = location.hash.replace(/^#\/?/, '');
  state.view = normalizeView(rawView);
  state.query = params.get('q') || '';
  searchInput.value = state.query;
  if (state.data) {
    const projectParam = params.get('project');
    const project = state.data.projects.find((p) => p.key === projectParam || p.id === projectParam);
    if (project) state.projectId = project.id;
    const taskParam = params.get('task');
    const found = taskParam ? findTaskByDisplayId(taskParam) : null;
    state.selectedTaskId = found ? found.task.id : null;
    state.panelOpen = Boolean(found);
    state.panelMode = 'view';
    if (found) state.projectId = found.project.id;
  } else {
    state.pendingProject = params.get('project');
    state.pendingTask = params.get('task');
  }
  renderAll();
  renderPanel();
  syncPanelClasses();
  syncUrl();
}

/* ------------------------------------------------------------------ */
/* Mobile sidebar                                                     */
/* ------------------------------------------------------------------ */

function openSidebar() {
  sidebar.classList.remove('-translate-x-full');
  sidebar.classList.add('translate-x-0');
  sidebarScrim.classList.remove('hidden');
}

function closeSidebar() {
  sidebar.classList.add('-translate-x-full');
  sidebar.classList.remove('translate-x-0');
  sidebarScrim.classList.add('hidden');
}

/* ------------------------------------------------------------------ */
/* Toast + sync UI                                                    */
/* ------------------------------------------------------------------ */

function showToast(message) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2400);
}

function setSpinning(on) {
  clearTimeout(spinTimer);
  const svg = $('#refresh-btn svg');
  if (!svg) return;
  svg.classList.toggle('animate-spin', on);
  if (!on) spinTimer = null;
}

function updateSyncUI() {
  const dot = $('#live-dot');
  const label = $('#sync-label');
  if (!dot || !label) return;
  if (!state.user) return;
  if (state.loadingBoard && !state.data) {
    dot.className = 'h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400';
    label.textContent = 'Connecting…';
    return;
  }
  if (state.offline) {
    dot.className = 'h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400';
    label.textContent = 'Reconnecting…';
    return;
  }
  if (state.error && !state.data) {
    dot.className = 'h-1.5 w-1.5 shrink-0 rounded-full bg-red-400';
    label.textContent = 'Not connected';
    return;
  }
  dot.className = 'h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 animate-pulse-dot';
  label.textContent = state.lastSyncAt ? `Live · ${relTime(state.lastSyncAt)}` : 'Live';
}

/* ------------------------------------------------------------------ */
/* Render orchestration                                               */
/* ------------------------------------------------------------------ */

function renderAll() {
  applyAccent();
  renderSidebar();
  renderHeader();
  renderToolbar();
  renderView();
  if (state.panelMode === 'view') renderPanel();
  syncSelectionUI();
  updateSyncUI();
}

/* ------------------------------------------------------------------ */
/* Data loading                                                       */
/* ------------------------------------------------------------------ */

function normalizeBoard(board) {
  const projects = (Array.isArray(board && board.projects) ? board.projects : []).map((p) => ({
    ...p,
    groups: Array.isArray(p.groups) ? p.groups : (Array.isArray(p.modules) ? p.modules : []),
    tasks: (Array.isArray(p.tasks) ? p.tasks : []).map((t) => ({
      ...t,
      groupId: t.groupId ?? t.moduleId ?? null,
      groupName: t.groupName ?? t.moduleName ?? null,
    })),
  }));
  return {
    generatedAt: board && board.generatedAt,
    projects: projects.filter((p) => !p.archivedAt),
    archivedProjects: projects.filter((p) => p.archivedAt),
  };
}

function reconcileBoard(board) {
  board = normalizeBoard(board);
  const prev = state.data ? JSON.stringify([state.data.projects, state.data.archivedProjects]) : null;
  const next = JSON.stringify([board.projects, board.archivedProjects]);
  if (prev === next) return false;

  const labelsBefore = JSON.stringify(getProject()?.labels);
  const groupsBefore = JSON.stringify(getProject()?.groups);
  state.data = board;
  const projects = board.projects;

  let project = projects.find((p) => p.id === state.projectId);
  if (!project && state.pendingProject) {
    project = projects.find((p) => p.key === state.pendingProject || p.id === state.pendingProject);
  }
  if (!project) project = projects[0] || null;
  if (state.projectId && (!project || project.id !== state.projectId)) {
    // The open space was archived or deleted: close its task panel, including unsaved forms.
    state.selectedTaskId = null;
    state.panelOpen = false;
    state.panelMode = 'view';
  }
  state.projectId = project ? project.id : null;

  if (state.pendingTask) {
    const found = findTaskByDisplayId(state.pendingTask);
    if (found) {
      state.projectId = found.project.id;
      state.selectedTaskId = found.task.id;
      state.panelOpen = true;
      state.panelMode = 'view';
    }
    state.pendingTask = null;
  }
  state.pendingProject = null;

  if (state.selectedTaskId && !findTaskById(state.selectedTaskId)) {
    state.selectedTaskId = null;
    state.panelOpen = false;
    state.panelMode = 'view';
  }
  if (state.groupId && !(project && project.groups.some((m) => m.id === state.groupId))) {
    state.groupId = null;
  }
  if (project) {
    for (const id of [...state.labels]) {
      if (!project.labels.some((l) => l.id === id)) state.labels.delete(id);
    }
    // Leave archived mode automatically once nothing is archived anymore.
    if (state.showArchived && !project.tasks.some((t) => t.archivedAt)) state.showArchived = false;
  } else {
    state.labels.clear();
    state.showArchived = false;
  }

  renderAll();
  if (JSON.stringify(project?.labels) !== labelsBefore) syncFormLabels(project);
  if (JSON.stringify(project?.groups) !== groupsBefore) syncFormGroups(project);
  syncPanelClasses();
  syncUrl();
  return true;
}

function refreshBoard(options = {}) {
  // Queue board refreshes so mutation handlers always await a fetch that started after their write.
  refreshChain = refreshChain.then(() => doRefreshBoard(options), () => doRefreshBoard(options));
  return refreshChain;
}

async function doRefreshBoard({ manual = false, silent = false } = {}) {
  if (!state.user) return;
  if (manual) setSpinning(true);
  try {
    const board = await authedApi('/api/board');
    const wasOffline = state.offline;
    const wasInitial = !state.data;
    state.loadingBoard = false;
    state.error = null;
    state.offline = false;
    state.lastSyncAt = Date.now();
    const changed = reconcileBoard(board);
    if (wasOffline && !changed) renderAll();
    updateSyncUI();
    if (manual) showToast('Board is up to date');
    else if (wasOffline && !wasInitial && !silent) showToast('Back online — live updates resumed');
  } catch (err) {
    if (err.status === 401) return;
    state.loadingBoard = false;
    if (state.data) {
      state.offline = true;
      state.error = null;
      renderAll();
    } else {
      state.offline = false;
      state.error = err.message || 'Could not load your board.';
      renderAll();
    }
    if (manual) showToast('Could not refresh — retrying');
  } finally {
    if (manual) {
      spinTimer = setTimeout(() => setSpinning(false), 450);
    } else {
      setSpinning(false);
    }
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (!document.hidden && state.user) refreshBoard({ silent: true });
  }, 5000);
}

async function enterApp() {
  closeModal();
  closeSidebar();
  hidePanelInstant();
  authRoot.classList.add('hidden');
  authRoot.innerHTML = '';
  appRoot.classList.remove('hidden');

  state.data = null;
  state.error = null;
  state.offline = false;
  state.loadingBoard = true;
  state.query = '';
  state.labels.clear();
  state.groupId = null;
  state.showArchived = false;
  state.projectId = null;
  state.selectedTaskId = null;
  state.panelOpen = false;
  state.panelMode = 'view';
  state.modal = null;
  state.lastSyncAt = null;
  state.pendingProject = null;
  state.pendingTask = null;
  panel.innerHTML = '';
  panel.dataset.renderKey = '';

  const params = new URLSearchParams(location.search);
  state.pendingProject = params.get('project');
  state.pendingTask = params.get('task');
  state.query = params.get('q') || '';
  searchInput.value = state.query;
  const hashView = location.hash.replace(/^#\/?/, '');
  state.view = normalizeView(hashView);

  renderAll();
  await refreshBoard({ silent: true });
  startPolling();
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* clear locally regardless */
  }
  state.user = null;
  state.data = null;
  stopPolling();
  closeModal();
  closeSidebar();
  hidePanelInstant();
  panel.innerHTML = '';
  history.replaceState(null, '', `${location.pathname}#/login`);
  state.authMode = 'login';
  state.authMessage = '';
  renderAuth();
}

/* ------------------------------------------------------------------ */
/* Actions dispatcher                                                 */
/* ------------------------------------------------------------------ */

function setView(view) {
  if (!VIEWS.includes(view) || state.view === view) return;
  state.view = view;
  renderAll();
  renderPanel();
  syncPanelClasses();
  syncUrl();
  closeSidebar();
  window.scrollTo({ top: 0 });
}

function selectProject(projectId) {
  if (state.projectId === projectId) {
    closeSidebar();
    return;
  }
  state.projectId = projectId;
  state.selectedTaskId = null;
  state.panelOpen = false;
  state.panelMode = 'view';
  state.labels.clear();
  state.groupId = null;
  state.showArchived = false;
  renderAll();
  syncPanelClasses();
  syncUrl();
  closeSidebar();
}

function toggleLabel(labelId) {
  if (state.labels.has(labelId)) state.labels.delete(labelId);
  else state.labels.add(labelId);
  renderAll();
  if (state.panelMode === 'view') renderPanel();
  syncUrl();
  const chip = toolbar.querySelector(`[data-label-id="${CSS.escape(labelId)}"]`);
  if (chip) chip.focus({ preventScroll: true });
}

function clearFilters() {
  state.query = '';
  state.labels.clear();
  state.groupId = null;
  searchInput.value = '';
  renderAll();
  if (state.panelMode === 'view') renderPanel();
  syncUrl();
  searchInput.focus({ preventScroll: true });
}

function toggleArchived() {
  state.showArchived = !state.showArchived;
  renderAll();
  syncUrl();
}

/* ------------------------------------------------------------------ */
/* Events                                                             */
/* ------------------------------------------------------------------ */

document.addEventListener('click', (e) => {
  if (state.modal) {
    const backdrop = e.target.closest('[data-modal-backdrop]');
    if (backdrop && e.target === backdrop) {
      closeModal();
      return;
    }
  }
  const brand = e.target.closest?.('.brand-link');
  if (brand) {
    e.preventDefault();
    setView('board');
    return;
  }
  const el = e.target.closest?.('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  switch (action) {
    case 'view':
      setView(el.dataset.view);
      break;
    case 'project':
      selectProject(el.dataset.projectId);
      break;
    case 'open-task':
      if ((e.metaKey || e.ctrlKey) && !state.selecting && (state.view === 'board' || state.view === 'list')) startSelecting();
      activateTask(el.dataset.taskId);
      break;
    case 'toggle-select':
      if (state.selecting) stopSelecting();
      else startSelecting();
      break;
    case 'select-all':
      toggleSelectAll();
      break;
    case 'bulk-apply':
      applyBulkGroup();
      break;
    case 'close-panel':
      closePanel();
      break;
    case 'panel-edit':
      startEditTask();
      break;
    case 'panel-cancel':
      cancelPanelForm();
      break;
    case 'toggle-label':
      toggleLabel(el.dataset.labelId);
      break;
    case 'clear-filters':
      clearFilters();
      break;
    case 'toggle-archived':
      toggleArchived();
      break;
    case 'new-task':
      startCreateTask();
      break;
    case 'new-space':
      closeSidebar();
      openModal({ type: 'new-space' });
      break;
    case 'space-options':
      openSpaceModal('space-options', el.dataset.projectId);
      break;
    case 'archived-spaces':
      openSpaceModal('archived-spaces');
      break;
    case 'space-archive':
      setSpaceArchived(el.dataset.projectId, true);
      break;
    case 'space-restore':
      setSpaceArchived(el.dataset.projectId, false);
      break;
    case 'space-delete':
      openSpaceModal('delete-space', el.dataset.projectId);
      break;
    case 'label-options':
      openModal({ type: 'label-options', labelId: el.dataset.labelId });
      break;
    case 'label-delete':
      openModal({ type: 'delete-label', labelId: el.dataset.labelId });
      break;
    case 'new-label':
      openModal({ type: 'new-label' });
      break;
    case 'group-options':
      openModal({ type: 'group-options', groupId: el.dataset.groupId });
      break;
    case 'group-delete':
      openModal({ type: 'delete-group', groupId: el.dataset.groupId });
      break;
    case 'new-group':
      openModal({ type: 'new-group' });
      break;
    case 'task-archive':
      archiveSelectedTask(true);
      break;
    case 'task-restore':
      archiveSelectedTask(false);
      break;
    case 'task-delete':
      promptDeleteTask();
      break;
    case 'modal-cancel':
      closeModal();
      break;
    case 'open-api-keys':
      openApiKeysModal();
      break;
    case 'copy-api-key':
      copyApiKey();
      break;
    case 'revoke-api-key':
      revokeApiKey(el.dataset.keyId, el.dataset.keyName);
      break;
    case 'manage-lanes':
      openLanesModal();
      break;
    case 'lane-move':
      moveLane(el.dataset.laneId, el.dataset.direction);
      break;
    case 'lane-delete':
      requestDeleteLane(el.dataset.laneId);
      break;
    case 'lane-delete-cancel':
      state.laneDeleteTarget = null;
      renderModal();
      break;
    case 'lane-delete-confirm':
      confirmDeleteLane();
      break;
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'logout':
      logout();
      break;
    case 'retry':
      refreshBoard({ manual: true });
      break;
    default:
      break;
  }
});

panel.addEventListener('submit', (e) => {
  if (e.target && e.target.id === 'task-form') {
    e.preventDefault();
    submitTaskForm(e.target);
  }
});

bulkBar.addEventListener('change', syncSelectionUI);

panel.addEventListener('change', (e) => {
  const field = e.target?.dataset?.taskField;
  if (field === 'dueDate') {
    clearTimeout(dueTimer);
    dueTimer = setTimeout(() => commitDueDate(e.target), 900);
  } else if (field) savePanelField(e.target);
});
panel.addEventListener('focusout', (e) => {
  if (e.target?.id !== 'panel-due-input') return;
  commitDueDate(e.target);
  // An unfinished or impossible date is never saved, so show the saved one again.
  if (!e.target.validity.valid) e.target.value = e.target.dataset.saved;
});
panel.addEventListener('keydown', (e) => {
  if (e.target?.id === 'panel-due-input' && e.key === 'Enter') {
    e.preventDefault();
    commitDueDate(e.target);
  }
});

modalRoot.addEventListener('submit', handleModalSubmit);
modalRoot.addEventListener('submit', handleApiKeyFormSubmit);
modalRoot.addEventListener('submit', handleLaneAddSubmit);
modalRoot.addEventListener('change', (e) => {
  const t = e.target;
  if (!t || !t.matches) return;
  if (t.matches('[data-lane-name-input]')) renameLane(t.dataset.laneId, t.value);
  else if (t.matches('[data-lane-status-select]')) changeLaneStatus(t.dataset.laneId, t.value);
});
modalRoot.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && t.matches && t.matches('[data-lane-name-input]') && e.key === 'Enter') {
    e.preventDefault();
    t.blur();
  }
});

toolbar.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'group-select') {
    state.groupId = e.target.value || null;
    renderAll();
    if (state.panelMode === 'view') renderPanel();
    syncUrl();
    const select = $('#group-select');
    if (select) select.focus({ preventScroll: true });
  }
});

searchInput.addEventListener('input', () => {
  state.query = searchInput.value;
  renderToolbar();
  renderView();
  syncSelectionUI();
  syncUrl();
});

newTaskBtn.addEventListener('click', startCreateTask);
$('#refresh-btn').addEventListener('click', () => refreshBoard({ manual: true }));
$('#menu-btn').addEventListener('click', openSidebar);
$('#sidebar-close').addEventListener('click', closeSidebar);
sidebarScrim.addEventListener('click', closeSidebar);
scrim.addEventListener('click', () => {
  if (state.panelOpen) closePanel();
});

document.addEventListener('keydown', (e) => {
  const target = e.target instanceof Element ? e.target : null;

  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k' && state.user) {
    e.preventDefault();
    if (state.panelOpen && (state.panelMode === 'edit' || state.panelMode === 'create')) return;
    searchInput.focus();
    searchInput.select();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && target && target.closest('#task-form')) {
    e.preventDefault();
    target.closest('#task-form').requestSubmit();
    return;
  }
  if (e.key === 'Escape') {
    if (state.modal) {
      e.preventDefault();
      closeModal();
    } else if (state.panelOpen) {
      e.preventDefault();
      if (state.panelMode === 'edit') cancelPanelForm();
      else closePanel();
    } else if (sidebarScrim && !sidebarScrim.classList.contains('hidden')) {
      closeSidebar();
    } else if (document.activeElement === searchInput) {
      searchInput.blur();
    } else if (state.selecting) {
      stopSelecting();
    }
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && target && target.matches('.card[data-action="open-task"], tr[data-action="open-task"]')) {
    e.preventDefault();
    activateTask(target.dataset.taskId);
  }
});

/* Drag and drop between lanes (desktop pointer devices) */
viewEl.addEventListener('dragstart', (e) => {
  const card = e.target.closest?.('.card');
  if (card && state.selecting) {
    e.preventDefault();
    return;
  }
  if (!card || state.showArchived || card.getAttribute('draggable') !== 'true') return;
  state.draggingId = card.dataset.taskId;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', state.draggingId);
  requestAnimationFrame(() => card.classList.add('is-dragging'));
});

viewEl.addEventListener('dragend', () => {
  state.draggingId = null;
  viewEl.querySelectorAll('.card.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  viewEl.querySelectorAll('.lane.drag-over').forEach((el) => el.classList.remove('drag-over'));
});

viewEl.addEventListener('dragover', (e) => {
  const lane = e.target.closest?.('.lane');
  if (!lane || !state.draggingId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  viewEl.querySelectorAll('.lane.drag-over').forEach((el) => {
    if (el !== lane) el.classList.remove('drag-over');
  });
  lane.classList.add('drag-over');
});

viewEl.addEventListener('dragleave', (e) => {
  const lane = e.target.closest?.('.lane');
  if (!lane) return;
  if (e.relatedTarget && lane.contains(e.relatedTarget)) return;
  lane.classList.remove('drag-over');
});

viewEl.addEventListener('drop', (e) => {
  const lane = e.target.closest?.('.lane');
  if (!lane || !state.draggingId) return;
  e.preventDefault();
  const taskId = state.draggingId;
  const laneId = lane.dataset.laneId;
  state.draggingId = null;
  lane.classList.remove('drag-over');
  viewEl.querySelectorAll('.card.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  if (!laneId || laneId.startsWith('__')) return;
  moveTaskToLane(taskId, laneId);
});

window.addEventListener('popstate', applyLocation);
window.addEventListener('hashchange', applyLocation);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.user) refreshBoard({ silent: true });
});

/* ------------------------------------------------------------------ */
/* Boot                                                               */
/* ------------------------------------------------------------------ */

(function boot() {
  const kbd = $('#search-kbd');
  if (kbd && !/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
    kbd.textContent = 'Ctrl K';
  }

  authRoot.classList.remove('hidden');
  authRoot.innerHTML = `<div class="flex h-full items-center justify-center"><div class="flex items-center gap-3 text-muted"><span class="grid h-9 w-9 animate-pulse place-items-center rounded-xl brand-gradient text-white">${icon('logo', 'h-5 w-5')}</span><span class="text-xs font-medium">Loading OpenKanban…</span></div></div>`;

  (async () => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (res.ok) {
        const body = await res.json();
        if (body && body.user) {
          state.user = body.user;
          await enterApp();
          return;
        }
      }
    } catch {
      /* fall through to sign-in */
    }
    const hash = location.hash.replace(/^#\/?/, '');
    showAuth(hash === 'signup' ? 'signup' : 'login');
  })();

  // Follow OS theme changes while the user hasn't picked a theme explicitly.
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSchemeChange = (event) => {
      let stored = null;
      try {
        stored = localStorage.getItem('openkanban-theme');
      } catch {
        /* ignore */
      }
      if (stored) return;
      rootEl.classList.toggle('dark', event.matches);
      rootEl.style.colorScheme = event.matches ? 'dark' : 'light';
      applyAccent();
      refreshDynamicColors();
      updateThemeToggles();
    };
    if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
  } catch {
    /* ignore */
  }

  rootEl.style.colorScheme = isDarkTheme() ? 'dark' : 'light';
  setInterval(updateSyncUI, 10000);
})();
