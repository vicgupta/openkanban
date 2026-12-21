# OpenBoard Web

A hosted, multi-user project board with email/password accounts, per-account spaces, and a tight, responsive UI built with **Tailwind CSS v4**. Runtime is dependency-free: Node's built-in `http`, `node:sqlite`, and `crypto` (Node 22.5+).

## What changed in v2

- **Email/password accounts** — sign up, sign in, sign out, 30-day sessions, scrypt password hashing, rate-limited login, CSRF origin checks, security headers.
- **Many users, isolated data** — every account owns its own spaces (projects), lanes, tasks, labels, modules, and history.
- **Editable board** — create, edit, drag between lanes, archive/restore, delete, new tasks, new spaces, new labels, new modules.
- **Tailwind CSS v4** — compiled ahead of time into `public/styles.css`; no CDN and no runtime CSS framework.
- **Tighter desktop UI** — 224 px sidebar, 48 px top bar, 40 px filter bar, full-height lanes with internal scroll; cards are denser so far more fits on one screen.
- **Responsive everywhere** — drawer navigation on mobile, swipeable snap lanes, stacked cards on small screens instead of a horizontal table, full-width task panel on phones, split auth layout on desktop.
- **Your Kanesy board is preserved** — see [Importing your OpenBoard data](#importing-your-openboard-data).

## Run locally

```bash
npm install          # only needed for Tailwind dev tooling; the server itself has zero dependencies
npm run build:css    # regenerate public/styles.css after editing src/app.css or markup
npm start            # or: node server.mjs
```

Open <http://127.0.0.1:4173> and create the first account.

- The **first account** receives your **Kanesy** space (exported from OpenBoard into `seed/kanesy.json`).
- Later accounts receive a starter **My Board** space with a few onboarding tasks.
- Set `SEED_FIRST_USER=starter` to give the first account the starter board too, or delete `seed/kanesy.json`.

Data is stored in `data/app.sqlite` (override with `DATABASE_PATH`).

## Importing your OpenBoard data

Kanesy's tasks, labels, module, and history were exported from the local OpenBoard database into `seed/kanesy.json`. To refresh that snapshot or import it into an existing account:

```bash
npm run export-seed
npm run import-openboard -- --email you@example.com --project KAN --replace
```

- `npm run export-seed` reads `~/Library/Application Support/OpenBoard/OpenBoard.sqlite` by default (`--db PATH` for another file).
- `--replace` overwrites the account's existing space with the same key; leave it off to import alongside as a new key.
- If the account was created in the app first, the import shows up on the next refresh.

## Hosting for many users

The app is a single Node process + one persistent SQLite file. It runs anywhere Node 24 (or 22.5+) runs.

### Docker

```bash
docker build -t openboard-web .
docker run -d --name openboard-web \
  -p 8080:8080 \
  -v openboard-data:/data \
  -e TRUST_PROXY=1 \
  -e COOKIE_SECURE=1 \
  openboard-web
```

Put it behind HTTPS (Caddy, nginx, Cloudflare, or your platform's proxy). The database lives in `/data/app.sqlite`; mount a persistent volume there. Run **one replica** — SQLite and the in-memory rate limiter assume a single instance.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4173` | Port to listen on |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` in containers / platforms |
| `DATABASE_PATH` | `./data/app.sqlite` | SQLite file path |
| `TRUST_PROXY` | unset | Set `1` behind a reverse proxy so client IPs and HTTPS are read from `X-Forwarded-*` |
| `COOKIE_SECURE` | unset | Force `Secure` on the session cookie (also becomes secure automatically on HTTPS with `TRUST_PROXY=1`) |
| `ALLOWED_ORIGINS` | unset | Comma-separated extra origins allowed for write requests |
| `SEED_FIRST_USER` | `kanesy` | `kanesy` or `starter` — what the first registered account receives |

### Example: Caddy on a VPS

```
board.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Run the app with `HOST=0.0.0.0 PORT=8080 TRUST_PROXY=1 DATABASE_PATH=/var/lib/openboard-web/app.sqlite node server.mjs` under systemd/pm2, back up the `/var/lib/openboard-web` directory (or use `sqlite3 app.sqlite ".backup backup.sqlite"`).

### Backups

SQLite runs in WAL mode. For a consistent online backup use `sqlite3 data/app.sqlite ".backup 'backup.sqlite'"` (or copy the file while the app is stopped).

## Accounts and security

- Passwords are hashed with `scrypt` (N=16384, r=8, p=1) and a per-user random salt. Plaintext passwords are never stored or logged.
- Sessions are random 256-bit tokens. Only their SHA-256 hash is stored in SQLite; the raw token lives in an `HttpOnly; SameSite=Lax` cookie (with `Secure` on HTTPS).
- Signup and login are rate-limited per IP (and per email+IP for login).
- Every task/project query is scoped to the signed-in account; other accounts get `404`.
- State-changing API calls check the `Origin` header when the browser sends one, and the API requires JSON bodies.
- Security headers: strict CSP (`script-src 'self'`), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS on HTTPS.
- Request bodies are capped at 128 KB; titles, notes, labels, and dates are validated and length-limited.
- All user content is HTML-escaped; notes Markdown is escaped before formatting.

Not included yet (would need external services): email verification, password reset emails, OAuth/SSO, two-factor auth, real-time websockets (the board polls every 5 seconds and on mutations), and horizontal scaling.

## Project layout

```
server.mjs                     HTTP server, auth, API, static + security headers
db.mjs                         SQLite schema, starter workspace, seed import
src/app.css                    Tailwind v4 source (tokens + component classes)
public/index.html              App shell + SVG icon sprite
public/app.js                  Client app (auth, views, panel, modals, DnD, polling)
public/styles.css              Compiled Tailwind CSS (npm run build:css)
public/favicon.svg             Icon
seed/kanesy.json               Your OpenBoard board snapshot for first-account seeding
scripts/export-openboard-seed.mjs   Export local OpenBoard DB → seed JSON
scripts/import-openboard.mjs        Import seed JSON into an existing account
Dockerfile / .dockerignore     Production image
```

## API

Public:

- `GET /api/health`
- `POST /api/auth/signup` `{ name?, email, password }`
- `POST /api/auth/login` `{ email, password }`
- `POST /api/auth/logout`
- `GET /api/auth/me` → `{ user }` or `{ user: null }`

Authenticated (session cookie):

- `GET /api/board` — spaces with lanes, labels, modules, tasks (including archived), and history
- `POST /api/projects` `{ name, color? }`
- `POST /api/projects/:id/tasks` `{ title, notes?, laneId?, priority?, moduleId?, labelIds?, dueDate? }`
- `PATCH /api/tasks/:id` — any of title, notes, laneId, priority, moduleId, labelIds, dueDate
- `POST /api/tasks/:id/archive` · `POST /api/tasks/:id/restore` · `DELETE /api/tasks/:id`
- `POST /api/projects/:id/labels` `{ name, color? }`
- `POST /api/projects/:id/modules` `{ name, description? }`

## Keyboard shortcuts

- `⌘K` / `Ctrl K` — focus search
- `Esc` — close modal, edit form, task panel, or mobile drawer
- `Enter` / `Space` on a card or list row — open the task
- `⌘Enter` / `Ctrl Enter` inside the task form — submit
- Drag cards between lanes on desktop; on touch devices use the lane picker in the task edit form
