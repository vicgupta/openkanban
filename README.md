# OpenKanban

A hosted, multi-user project board with email/password accounts, per-account spaces, and a tight, responsive UI built with **Tailwind CSS v4**. Runtime dependencies are zero: Node's built-in `http`, `node:sqlite`, and `crypto` locally, and Workers + D1 + SQLite-backed Durable Objects on Cloudflare.

**Live:** <https://openkanban.vicgupta.workers.dev>


## Documentation for agents & LLMs

- **[docs/API.md](docs/API.md)** — complete API reference written for agents: API-key auth, every endpoint, schemas, enums, error codes, limits, worked Python/JS examples, and caveats. Served live at <https://openkanban.vicgupta.workers.dev/docs/api.md> (run `npm run docs:sync` after editing).
- **[llms.txt](public/llms.txt)** — short LLM quick-reference served at <https://openkanban.vicgupta.workers.dev/llms.txt>.
- **[AGENTS.md](AGENTS.md)** — repo guide for coding agents: architecture, storage rules, commands, deployment cautions, frontend/theme conventions, testing checklist. Served live at <https://openkanban.vicgupta.workers.dev/AGENTS.md>.

## Per-user SQLite

Every account's board data lives in its **own SQLite database** — never in shared tables with other users.

| Runtime | Accounts, sessions, rate limits | Each user's boards |
|---|---|---|
| **Node / Docker** | `data/app.sqlite` (central auth DB) | `data/users/<userId>.sqlite` — one SQLite file per user |
| **Cloudflare Workers** | D1 database `openkanban-db` (auth only) | One SQLite-backed **Durable Object** per user (`UserBoardV3`, binding `USER_BOARD`), with its own embedded SQLite storage |

- The shared board engine is `board.mjs`; both Node and the Durable Object run it through a tiny synchronous adapter.
- On Node, `openUserDatabase()` opens `data/users/<user-uuid>.sqlite` (plus the usual `-wal`/`-shm` sidecars) only for the signed-in user's requests, creates the board schema on first use, and closes it after. User IDs come from the server-side session, never from request input.
- On Cloudflare, the Worker looks up the user's Durable Object with `env.USER_BOARD.get(env.USER_BOARD.idFromName(userId))`; that object's SQLite database holds only that user's projects, lanes, labels, groups, tasks, and history.
- The central databases hold only login/session/rate-limit records (and the one-time first-account claim flag).

## Features

- **Email/password accounts** — sign up, sign in, sign out, 30-day sessions, rate-limited login, CSRF origin checks, security headers. Passwords use `scrypt` on Node and PBKDF2-SHA256 (100,000 iterations) on Workers.
- **API keys** — create and revoke per-account keys from **API keys** in the sidebar; call the API with `Authorization: Bearer <key>` or `X-API-Key: <key>`.
- **Editable board** — create spaces/tasks/labels/groups; edit title, Markdown notes, lane, priority, group, due date, reminder, labels; drag cards between lanes on desktop; archive/restore; delete with confirmation; History on every task.
- **Quick edits in the task panel** — change priority, group, due date, and labels in place; each saves immediately. **Edit** opens the full form.
- **Bulk group edit** — **Select** in the Board/List toolbar (or `⌘`/`Ctrl`-click a card), pick tasks, choose a group, and **Set group**.
- **Rename, archive, or delete a space** — the **⋯** button beside a space. Archived spaces are hidden, pause their reminders, and can be restored from **Archived spaces**; deleting is permanent and asks for the space key.
- **Rename or delete labels and groups** — the **⋯** button in the Labels and Groups views; deleting one never deletes its tasks.
- **Customizable lanes per space** — **Lanes** button in the board toolbar opens a manager to add, rename, reorder (up/down), change type, and delete lanes; deleting a lane with cards asks for a destination lane and moves every card there (never orphaned). New spaces start with Backlog / To Do / In Progress / Done.
- **Due-date reminders** — choose none / at due time (09:00 UTC) / 1 hour before / 1 day before on any task. A scheduled job (Node in-process every minute; Cloudflare Cron Trigger `* * * * *`) emails one reminder per task per due date + setting. Done lanes and archived cards cancel pending reminders; changing the due date or reminder reschedules.
- **Views** — Board, List, Groups, Labels; search (`⌘K`) and label/group/archived filters.
- **Tailwind CSS v4** — compiled ahead of time into `public/styles.css`; no CDN and no runtime CSS framework.
- **Tight desktop UI** — 224 px sidebar, 48 px top bar, 40 px filter bar, full-height lanes with internal scroll.
- **Responsive** — mobile drawer navigation, snap-scrolling lanes, stacked card list on phones, full-width task panel, split auth layout on desktop.
- **Groups** — group related tasks inside a space to track progress together (like an epic or content series); SQL tables/columns keep the older `module` / `module_id` names for backward compatibility.
- **Light & dark theme** — dark mode uses the **Night Owl** palette (navy `#011627`, `#d6deeb` text, with blue `#82aaff`, cyan `#7fdbca`, purple `#c792ea`, green `#addb67`, orange `#f78c6c`, yellow `#ecc48d`, and red `#ef5350` accents; spaces and labels map to their nearest Night Owl color). Switch with the sun/moon icon beside **Sign out** (and on the auth screen). Follows your OS preference until you choose; your choice is saved in `localStorage` and applied before first paint by `public/theme.js`.
- **Kanesy seed** — the first account on a fresh deployment receives your Kanesy board (from `seed/kanesy.json`); later accounts get a starter "My Board" space.

## Run locally

```bash
npm install          # only Tailwind dev tooling; the server itself has zero dependencies
npm run build:css    # rebuild public/styles.css after editing src/app.css or markup
npm start            # or: node server.mjs
```

Open <http://127.0.0.1:4173> and create the first account. It receives the Kanesy seed; every account gets its own file at `data/users/<userId>.sqlite`.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4173` | Port to listen on |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` in containers / platforms |
| `DATABASE_PATH` | `./data/app.sqlite` | Central auth database |
| `USERS_DIR` | `<dir of DATABASE_PATH>/users` | Directory holding per-user SQLite files |
| `TRUST_PROXY` | unset | Set `1` behind a reverse proxy so client IPs and HTTPS come from `X-Forwarded-*` |
| `COOKIE_SECURE` | unset | Force `Secure` on the session cookie (automatic on HTTPS with `TRUST_PROXY=1`) |
| `ALLOWED_ORIGINS` | unset | Comma-separated extra origins allowed for write requests |
| `SEED_FIRST_USER` | `kanesy` | `kanesy` or `starter` — what the first registered account receives |
| `REMINDERS` | unset | Set `0` to disable the Node reminder job |
| `REMINDER_INTERVAL_MS` | `60000` | How often the Node reminder job runs (min 1000) |
| `RESEND_API_KEY` | unset | Enables reminder emails through Resend (Node + Cloudflare) |
| `REMINDER_FROM` | `OpenKanban <onboarding@resend.dev>` | From address for reminder emails |
| `MAIL_OUTBOX_FILE` | unset | Node dev/test: append reminder emails as JSON lines to this file instead of sending |
| `APP_BASE_URL` | request host | Base URL used for task links inside reminder emails |

`DATABASE_PATH=data/app.sqlite` and `USERS_DIR=data/users`. To move an account between servers, copy its `data/users/<uuid>.sqlite` (after stopping writes or using `sqlite3 file ".backup copy.sqlite"`).

## Importing your OpenBoard data

Kanesy's tasks, labels, group, and history were exported from the local OpenBoard database into `seed/kanesy.json`. To refresh that snapshot or import it into an existing account:

```bash
npm run export-seed
npm run import-openboard -- --email you@example.com --project KAN --replace
```

- `npm run export-seed` reads `~/Library/Application Support/OpenBoard/OpenBoard.sqlite` by default (`--db PATH` for another file).
- `npm run import-openboard` opens that account's own `data/users/<uuid>.sqlite` and imports there. `--replace` overwrites a space with the same key; leave it off to import alongside as a new key.

## Cloudflare Workers + D1

Live at **<https://openkanban.vicgupta.workers.dev>** (Worker `openkanban` on the `vicgupta` workers.dev subdomain).

- `worker/index.mjs` — account/session API, routing, the `UserBoardV3` Durable Object, and the per-user RPC dispatcher.
- `worker/db.mjs` — central D1 schema (accounts, sessions, rate limits, meta).
- `board.mjs` — shared board engine used inside each Durable Object.
- `wrangler.toml` — Worker, `DB` D1 binding, `ASSETS` static assets, `USER_BOARD` Durable Object binding, and migrations: `v1` created `UserBoard`, `v2` deleted it, `v3` created `UserBoardV2`, `v4` deleted it, and `v5` created the current `UserBoardV3` namespace.
- `migrations/0001_init.sql` — original auth + board schema for D1 (historical).
- `migrations/0002_user_boards_durable_object.sql` — drops board tables from D1 now that each user's data lives in their own Durable Object.

```bash
npx wrangler login
npx wrangler d1 execute openkanban-db --remote --file=migrations/0001_init.sql
npx wrangler d1 execute openkanban-db --remote --file=migrations/0002_user_boards_durable_object.sql
npx wrangler deploy
```

- On a fresh Cloudflare account run only `0001` (it already creates auth + board tables) and then `0002`; on the existing `openkanban-db` only `0002` is needed.
- `SEED_FIRST_USER = "kanesy"` is set in `wrangler.toml`. The first account to sign up claims the seed via the `meta` table and gets Kanesy; later accounts get the starter workspace. To reset the live database, delete rows from `user`, `session`, `rate_limit`, and `meta` in D1 (`wrangler d1 execute openkanban-db --remote --command "DELETE FROM ..."`); existing Durable Objects for deleted users become orphaned and unreachable.
- Workers has no Node `scrypt`, so the Worker uses PBKDF2-SHA256 (100,000 iterations, random per-user salt) via Web Crypto. Rate limits are stored in D1 so they work across isolates.

### Automatic deploys (GitHub Actions)

Pushing to `main` deploys the Worker automatically via `.github/workflows/deploy.yml`:

1. `npm ci` → `npm run build:css` → `npm run docs:sync` (so built CSS and published docs always match the commit).
2. `npx wrangler@4.169.0 deploy` using repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Smoke-tests `/api/health` and `/` on the live URL.

Setup (one-time):

- Create a Cloudflare API token at <https://dash.cloudflare.com/profile/api-tokens> → **Create Token** → **Edit Cloudflare Workers** template (or custom with Account → Workers Scripts: Edit and Account → Account Settings: Read).
- Add it as a repository secret: `gh secret set CLOUDFLARE_API_TOKEN -R vicgupta/openkanban` (paste the token when prompted), or in GitHub → Settings → Secrets and variables → Actions.
- `CLOUDFLARE_ACCOUNT_ID` is already set as a repository secret (`56cb98de2a66f2b974fcb4ec204440bb`).
- If the secrets are missing, the workflow still runs the build steps and skips the deploy with a notice instead of failing. You can also trigger it manually: `gh workflow run deploy.yml -R vicgupta/openkanban`.

Notes: the workflow runs `wrangler deploy` only — D1 schema migrations (`wrangler d1 execute … --file=…`) are still applied manually when a new migration is added. Workers Builds (Cloudflare's native Git integration) is not required; do not enable both.

## Docker / VPS

```bash
docker build -t openkanban .
docker run -d --name openkanban \
  -p 8080:8080 \
  -v openkanban-data:/data \
  -e TRUST_PROXY=1 \
  -e COOKIE_SECURE=1 \
  openkanban
```

Put it behind HTTPS (Caddy, nginx, or your platform proxy). `/data` holds `app.sqlite` and the `users/` directory of per-user SQLite files, so mount a persistent volume. Run one replica. Example Caddyfile:

```
board.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

For consistent backups: `sqlite3 data/app.sqlite ".backup backup-app.sqlite"` and the same for each file in `data/users/`.

## Security

- Passwords are hashed with `scrypt` (N=16384, r=8, p=1) on Node and PBKDF2-SHA256 (100,000 iterations) on Workers, always with a per-user random salt. Plaintext passwords are never stored or logged.
- Sessions are random 256-bit tokens; only their SHA-256 hash is stored. The raw token lives in an `HttpOnly; SameSite=Lax` cookie (with `Secure` on HTTPS).
- Signup/login are rate-limited per IP (and per email+IP for login).
- Board requests only ever open the signed-in user's own SQLite database / Durable Object; another account's IDs simply return `404`.
- State-changing API calls check the `Origin` header when a browser sends one and require JSON bodies.
- Security headers on every response: strict CSP (`script-src 'self'`), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS.
- Request bodies are capped at 128 KB; titles, notes, labels, and dates are validated and length-limited; note Markdown is HTML-escaped before formatting.
- API keys look like `ok_<base64url>`; only their SHA-256 hash and a short display prefix are stored (shown once on creation). Keys have full access to the owning account's boards, are limited to 20 active keys per account, can be revoked instantly, and keep working after a browser logout until revoked. Managing keys (list/create/delete) requires a signed-in browser session, not an API key.

Not included yet: email verification, password reset emails, OAuth/SSO, 2FA, real-time websockets (the board polls every 5 seconds and refreshes after mutations), push/SMS/recurring reminders.

Reminder email delivery needs a transport: set `RESEND_API_KEY` (plus optional `REMINDER_FROM`) as a Worker secret / Node env var, or on Cloudflare bind an `EMAIL` `send_email` binding. Without one, due reminders are logged as skipped and stay pending until a transport is configured. On Cloudflare add `wrangler secret put RESEND_API_KEY` and redeploy; the Cron Trigger is declared in `wrangler.toml`.

## Project layout

```
server.mjs                     Node server: auth, API, static files, security headers
db.mjs                         Node auth DB + per-user SQLite file opener + adapter
board.mjs                      Shared board engine (schema, tasks, projects, import, starter)
worker/index.mjs               Cloudflare Worker: auth, routing, UserBoardV3 Durable Object
worker/db.mjs                  Central D1 schema for accounts/sessions/rate limits/meta
migrations/                    D1 migrations (0001 initial, 0002 drop board tables, 0003 API keys)
wrangler.toml                  Cloudflare Worker + D1 + Durable Object + assets config
src/app.css                    Tailwind v4 source (tokens + component classes)
public/index.html              App shell + SVG icon sprite
public/app.js                  Client app (auth, views, panel, modals, DnD, polling, theme toggle)
public/theme.js                Tiny pre-paint script that applies the saved/system theme
public/styles.css              Compiled Tailwind CSS (npm run build:css)
public/favicon.svg             Icon
seed/kanesy.json               OpenBoard board snapshot for first-account seeding
scripts/export-openboard-seed.mjs   Export local OpenBoard DB → seed JSON
scripts/import-openboard.mjs        Import seed JSON into an account's own SQLite file
Dockerfile / .dockerignore     Production image
```

## API

Public:

- `GET /api/health`
- `POST /api/auth/signup` `{ name?, email, password }`
- `POST /api/auth/login` `{ email, password }`
- `POST /api/auth/logout`
- `GET /api/auth/me` → `{ user }` or `{ user: null }`

Authenticated (session cookie, or `Authorization: Bearer <key>` / `X-API-Key: <key>` for board routes; scoped to the signed-in user's own data):

- `GET /api/keys` — list active API keys (id, name, prefix, createdAt, lastUsedAt) — **session only**
- `POST /api/keys` `{ name? }` — create a key, returns `{ key, secret }` once — **session only**
- `DELETE /api/keys/:id` — revoke a key — **session only**
- `GET /api/board` — spaces with lanes, labels, groups, tasks (including archived), and history
- `POST /api/projects` `{ name, color? }`
- `PATCH /api/projects/:id` `{ name }` — rename a space
- `POST /api/projects/:id/archive` · `POST /api/projects/:id/restore` · `DELETE /api/projects/:id`
- `POST /api/projects/:id/tasks` `{ title, notes?, laneId?, priority?, groupId?, labelIds?, dueDate?, reminder? }`
- `PATCH /api/tasks/:id` — any of title, notes, laneId, priority, groupId, labelIds, dueDate, reminder
- `PATCH /api/projects/:id/tasks` `{ taskIds, groupId }` — set or clear the group of many tasks at once
- `POST /api/tasks/:id/archive` · `POST /api/tasks/:id/restore` · `DELETE /api/tasks/:id`
- `POST /api/projects/:id/labels` `{ name, color? }` · `PATCH /api/labels/:id` `{ name }` · `DELETE /api/labels/:id`
- `POST /api/projects/:id/groups` `{ name, description? }` · `PATCH /api/groups/:id` `{ name }` · `DELETE /api/groups/:id`
- `POST /api/projects/:id/lanes` `{ name, status? }` · `PATCH /api/lanes/:id` `{ name?, status?, index? }` · `DELETE /api/lanes/:id` `{ moveToLaneId? }`

Backward compatibility: responses also include legacy `modules` / `moduleId` / `moduleName` aliases, `POST /api/projects/:id/modules` and `moduleId` inputs are still accepted, and `public/index.html` loads assets with a `?v=` cache-busting query so stale cached bundles recover on reload.

## Keyboard shortcuts

- `⌘K` / `Ctrl K` — focus search
- `Esc` — close modal, edit form, task panel, or mobile drawer
- `Enter` / `Space` on a card or list row — open the task
- `⌘Enter` / `Ctrl Enter` inside the task form — submit
- Drag cards between lanes on desktop; on touch devices use the lane picker in the task edit form
