# OpenKanban API — Agent & LLM Guide

Complete reference for reading and modifying OpenKanban boards with an **API key** (or a session cookie).
Everything is JSON over HTTPS; there is no SDK to install.

- **Base URL (live):** `https://openkanban.vicgupta.workers.dev`
- **Base URL (local):** `http://127.0.0.1:4173`
- **API prefix:** `/api`
- **Auth:** `Authorization: Bearer ok_…` or `X-API-Key: ok_…` (API key), or the `ok_session` cookie (browser session)
- **Content type:** `application/json` for request bodies
- **Timestamps:** epoch milliseconds (except `dueDate`, which is `YYYY-MM-DD`)
- **Raw copy of this file:** `https://openkanban.vicgupta.workers.dev/docs/api.md`

---

## 1. TL;DR for agents

1. Get an API key. Either:
   - Ask the human to open the app → **API keys** (sidebar) → **Create key** → copy `ok_…`, or
   - With the account's email + password: `POST /api/auth/login` (save the session cookie), then `POST /api/keys` → copy `secret`.
2. Call `GET /api/board` and cache the IDs you need (`project.id`, `lane.id`, `groupId`, `label.id`, `task.id`). Never guess IDs.
3. Modify with `POST` / `PATCH` / `DELETE`, then re-read `GET /api/board` (or trust the returned `changed` / id fields).
4. Send `Authorization: Bearer ok_…` on every request. Do not use a browser cookie in scripts.

```bash
BASE=https://openkanban.vicgupta.workers.dev
KEY=ok_YOUR_KEY

# 1. See everything
curl -s "$BASE/api/board" -H "Authorization: Bearer $KEY"

# 2. Create a space (lanes are created automatically)
curl -s -X POST "$BASE/api/projects" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"name":"Client Work","color":"teal"}'

# 3. Read back to get its id + lane ids
curl -s "$BASE/api/board" -H "Authorization: Bearer $KEY"

# 4. Create a task in the space (laneId optional → first "To Do" lane)
curl -s -X POST "$BASE/api/projects/<PROJECT_ID>/tasks" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"title":"Draft launch post","notes":"**Goal:** …","priority":"high","dueDate":"2026-12-31"}'

# 5. Move it to a lane (e.g. Done) — and edit other fields the same way
curl -s -X PATCH "$BASE/api/tasks/<TASK_ID>" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"laneId":"<LANE_ID>","priority":"urgent"}'
```

**Do not** send an `Origin` header unless it matches the base URL. **Do** set a normal `User-Agent` (Cloudflare may reject Python-urllib's default UA with an HTML `Error 1010` page before reaching the API).

---

## 2. Authentication

### 2.1 API keys (recommended for scripts and agents)

- Format: `ok_` followed by 43 URL-safe characters, e.g. `ok_sWoe_bU1C7NyEnp8T8U1GygwdI3GC0dFE3AG0kyraIA` (46 chars total).
- Send either header:
  - `Authorization: Bearer ok_…` (the scheme is case-insensitive; anything other than `Bearer <key>` → `401`)
  - `X-API-Key: ok_…`
- If an `Authorization` header is present it takes precedence over `X-API-Key` and over any cookie.
- Bad, malformed, or revoked key → **`401 {"error":"Invalid or revoked API key."}`** (a malformed `Authorization` header returns `401 {"error":"Invalid Authorization header. Use: Authorization: Bearer <key>."}`).
- Keys have **full read/write access to the owning account's boards** (spaces, groups, labels, tasks, history).
- Keys **cannot manage keys**: `/api/keys` returns `403 {"error":"API key management requires a signed-in session."}` when authenticated with a key.
- Keys survive browser logout and stay valid until `DELETE /api/keys/:id`.
- Only a SHA-256 hash + a 10-character display prefix is stored server-side; the raw key is shown once at creation.
- `lastUsedAt` is recorded on use (updated at most every 5 minutes).
- Limits: **20 active keys per account**; key name ≤ 60 chars (optional, defaults to `API key`).

### 2.2 Creating and revoking keys

**In the app:** sidebar → **API keys** → type a name → **Create key** → copy the secret → revoke anytime with the trash button.

**Via the API (requires a session cookie, not an API key):**

```bash
# Log in with email/password → stores cookie in cookies.txt
curl -s -c cookies.txt -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}'

# Create a key for an agent (secret returned ONCE)
curl -s -b cookies.txt -X POST "$BASE/api/keys" \
  -H 'Content-Type: application/json' -d '{"name":"Claude agent"}'
# → 201 {"key":{"id":"…","name":"Claude agent","prefix":"ok_LEKxv","createdAt":1797…,"lastUsedAt":null},"secret":"ok_…"}

# List active keys (no secrets)
curl -s -b cookies.txt "$BASE/api/keys"

# Revoke a key (immediate)
curl -s -b cookies.txt -X DELETE "$BASE/api/keys/<KEY_ID>"
```

### 2.3 Session cookies

- Cookie name: `ok_session` (`HttpOnly; SameSite=Lax; Max-Age=2592000`; `Secure` on HTTPS). Valid 30 days.
- Set by `POST /api/auth/login` and `POST /api/auth/signup`. Cleared by `POST /api/auth/logout`.
- Browser requests with an `Origin` header on `POST`/`PATCH`/`DELETE` must come from the site's own origin (or an `ALLOWED_ORIGINS` host); `curl` and server-side scripts normally omit `Origin` and are allowed.
- There is no CORS support; call the API from a server/CLI, not from another website's browser JavaScript.

---

## 3. Data model

One account owns zero or more **spaces** (`projects` in the API). Each space belongs to exactly one account; data is isolated per account — IDs from another account behave as `404`.

### Space (`project`)

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Use in URLs. |
| `key` | string | 2–6 uppercase letters/digits, generated from the name and unique per account (e.g. `Client Work` → `CW`, `My Board` → `MB`). Task `displayId` uses this. |
| `name` | string | 1–80 chars. |
| `notes` | string | Currently always `""`. |
| `icon` | string | `"folder"`. |
| `color` | string | One of `indigo, blue, teal, green, orange, rose, purple, amber, cyan, slate` (invalid values fall back to `indigo`). |
| `themeColors` | string | Hex accent used by the UI (e.g. `#0d9488`). |
| `themeMode`, `themeIntensity`, `themeGrain` | | UI theme settings (`auto`, 50, 0 by default). |
| `createdAt` | number | Epoch ms. |
| `archivedAt` | number \| null | Non-null while the space is archived. Archived spaces still appear in `/api/board`; filter them yourself. |
| `lanes` | Lane[] | Ordered lanes of this space (new spaces start with Backlog, To Do, In Progress, Done; fully customizable). |
| `labels` | Label[] | |
| `groups` | Group[] | Legacy alias `modules` is also returned (same content). |
| `tasks` | Task[] | Includes archived tasks (`archivedAt != null`). |

### Lane

Every new space starts with four default lanes, and lanes are **customizable per space** (add, rename, reorder, delete — see §4.4):

| Default `name` | `status` (type) | meaning |
|---|---|---|
| `Backlog` | `backlog` | not scheduled |
| `To Do` | `todo` | default lane for new tasks |
| `In Progress` | `doing` | active |
| `Done` | `done` | completed (`completedAt` set when moved here) |

Each lane: `{ "id": uuid, "name": "To Do", "status": "todo" }`.
- `name` is 1–40 chars and unique per space (case-insensitive). `status` is the lane's **type**: `backlog` | `todo` | `doing` | `done`; new lanes default to `todo`.
- A task's `status` is derived from its lane's type. Moving a task into a `done`-type lane sets `completedAt`; moving it out clears it. Changing a lane's type applies the same rule to all cards currently in that lane.
- A space always keeps **at least one lane**. Deleting a lane that contains cards requires `moveToLaneId`; all its cards (including archived ones) are moved to that lane and a `status` history entry is written, so cards are never orphaned.
- Legacy spaces without lane rows are backfilled with the default four on read.

### Label

`{ "id": uuid, "name": "Blog", "color": "blue" }`
- Names are unique per space (case-insensitive). 1–40 chars.
- Colors: `blue, indigo, teal, green, orange, amber, red, rose, pink, purple, gray, slate` (invalid → `blue`). Imported labels may carry a hex color.

### Group

`{ "id": uuid, "name": "Supporting content", "description": "…" }` — previously called **Module**.
- Groups group related tasks within one space; a task has zero or one group. Names unique per space (case-insensitive); name 1–80 chars, description ≤ 500.
- Legacy compatibility: responses also include `modules` (same array); task responses include `moduleId` / `moduleName`; task inputs accept `moduleId` as an alias for `groupId`; `POST /api/projects/:id/modules` is accepted as an alias of `/groups` (returns `{ "group": … }`).

### Task

| Field | Type | Notes |
|---|---|---|
| `id` | string (UUID) | Use for PATCH/DELETE/archive/restore. |
| `number` | integer | Sequential per space starting at 1 (`MAX(number)+1`; the highest number can be reused if that task is permanently deleted). |
| `displayId` | string | `${space.key}-${number}` e.g. `KAN-5`. Changes if the key were ever to change. |
| `laneId` | string | Current lane ID. |
| `status` | string | Derived: `backlog` \| `todo` \| `doing` \| `done`. |
| `title` | string | 1–200 chars, trimmed. |
| `notes` | string | Markdown, ≤ 20,000 chars. Rendered in UI (bold, italics, lists, code, quotes, links). |
| `priority` | string | `none` \| `low` \| `medium` \| `high` \| `urgent` (default `none`). |
| `dueDate` | string \| null | `YYYY-MM-DD` (due time for reminders is 09:00 UTC on that date). |
| `reminder` | string | `none` \| `due` \| `1h` \| `1d` (default `none`). See §4.5. |
| `reminderSentAt` | number \| null | Epoch ms when the reminder email was sent; `null` until then. |
| `createdAt` | number | Epoch ms. |
| `completedAt` | number \| null | Set when moved into a `done` lane, cleared when moved out. |
| `archivedAt` | number \| null | Non-null while archived. Archived tasks still appear in `/api/board`; filter them yourself. |
| `groupId` | string \| null | Group ID or `null`. |
| `groupName` | string \| null | Group name or `null`. |
| `labels` | Label[] | Full label objects (`id`, `name`, `color`). |
| `history` | Change[] | Audit log, oldest → newest. |

Legacy aliases also present on every task: `moduleId` (= `groupId`), `moduleName` (= `groupName`).

### Change (history entry)

`{ "seq": 12, "at": 1797894000000, "field": "priority", "oldValue": "No priority", "newValue": "High", "actor": "Vic Gupta" }`
- `field`: `created`, `title`, `notes` (text truncated to 240 chars in history), `priority`, `status` (old lane name → new lane name), `group` (legacy rows use `module`), `labels` (comma-separated names), `due`, `reminder` (old label → new label), `archived`, `restored`.
- `actor` is the account name (falling back to email); seeded tasks use `OpenBoard import` / `OpenKanban`.

### Enums

```
priority: none | low | medium | high | urgent
status:   backlog | todo | doing | done
space colors: indigo, blue, teal, green, orange, rose, purple, amber, cyan, slate
label colors: blue, indigo, teal, green, orange, amber, red, rose, pink, purple, gray, slate
```

---

## 4. Endpoints

All responses are JSON. Errors are `{"error":"message"}` with an HTTP status (see §5). `GET`/`HEAD` never need `Origin`.

### 4.1 Public / auth

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/api/health` | – | `{"ok":true,"time":…}` |
| `GET` | `/api/auth/me` | – | `{"user":{…}}` when authenticated (cookie or API key), otherwise `{"user":null}`. An invalid Bearer key returns `401`. |
| `POST` | `/api/auth/signup` | `{name?, email, password}` | `201 {"user":{id,email,name,createdAt}}` + `Set-Cookie: ok_session=…`. Creates a starter space (`My Board`, 4 lanes, label `Getting started`, 3 tasks); the first account on a fresh deployment gets the Kanesy seed instead. |
| `POST` | `/api/auth/login` | `{email, password}` | `200 {"user":{…}}` + cookie. Errors: `401 Incorrect email or password.`, `429` after too many attempts. |
| `POST` | `/api/auth/logout` | `{}` | `200 {"ok":true}` and clears the cookie. Does **not** revoke API keys. |

Validation: valid email ≤ 254 chars, password 8–200 chars, name ≤ 80 chars. Emails are lowercased; duplicates → `409`.

### 4.2 API key management (session cookie only; API keys get `403`)

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/api/keys` | – | `200 {"keys":[{id,name,prefix,createdAt,lastUsedAt}]}` newest first |
| `POST` | `/api/keys` | `{name?}` | `201 {"key":{id,name,prefix,createdAt,lastUsedAt:null},"secret":"ok_…"}` — `secret` is shown only in this response |
| `DELETE` | `/api/keys/:id` | – | `200 {"ok":true}`; `404 {"error":"API key not found."}` if missing or another account's |

`prefix` is the first 10 characters of the secret. Max 20 active keys (`400` beyond that).

### 4.3 Board

#### `GET /api/board`
Returns the whole account: `{ "generatedAt": ms, "projects": [Space, …] }` ordered by creation. Includes archived tasks and full history. No pagination.

#### `POST /api/projects`
Create a space. Body: `{ "name": "Client Work", "color": "teal" }` (`name` required 1–80; `color` optional).
`201 {"project":{"id":"…","key":"CW","name":"Client Work","color":"teal","themeColors":"#0d9488","icon":"folder","createdAt":…}}`.
The response has no lanes — call `GET /api/board` to get them (`project.lanes`).

#### `PATCH /api/projects/:id`
Rename a space. Body: `{ "name": "New name" }` (required, 1–80 chars; no other field can be changed). `200 {"ok":true,"changed":true|false,"project":{"id":"…","key":"CW","name":"New name"}}`. The `key` never changes, so task `displayId`s and links stay valid. Errors: `404 Space not found.`, `400` for an invalid name.

#### `POST /api/projects/:id/archive` · `POST /api/projects/:id/restore`
Archive or restore a space. Body: `{}` or omitted. `200 {"ok":true,"changed":true|false}` (idempotent). `404 Space not found.`
- An archived space is hidden in the app and sends no reminders. Its tasks are untouched and it keeps its `key`.
- On restore, reminders whose time has already passed are cancelled; future ones still fire.

#### `DELETE /api/projects/:id`
Permanently deletes the space with all its tasks (including archived), lanes, labels, groups, and history. `200 {"ok":true}`, or `404 Space not found.` **Irreversible, with no confirmation step**: prefer archive, and only delete when the account owner explicitly asks.

#### `POST /api/projects/:id/groups` (alias: `/modules`)
Create a group in a space. Body: `{ "name": "Q1 Launch", "description": "Spring launch" }` (`name` required 1–80; `description` optional ≤ 500).
`201 {"group":{"id":"…","name":"Q1 Launch","description":"Spring launch"}}`. Errors: `404 Space not found.`, `409 A group with that name already exists in this space.`

#### `PATCH /api/groups/:id`
Rename a group. Body: `{ "name": "New name" }` (required, 1–80 chars; the description cannot be changed). `200 {"ok":true,"changed":true|false,"group":{"id":"…","name":"New name","description":"…"}}`. Task history keeps the old name. Errors: `400`, `404 Group not found.`, `409 A group with that name already exists in this space.`

#### `DELETE /api/groups/:id`
Permanently deletes the group. Its tasks, including archived ones, stay with no group, and each gets a `group` history entry. `200 {"ok":true,"ungrouped":N}` (`N` = tasks that were in it), or `404 Group not found.` **Irreversible, with no confirmation step.**

#### `POST /api/projects/:id/labels`
Create a label. Body: `{ "name": "SEO", "color": "green" }` (`name` required 1–40; `color` optional).
`201 {"label":{"id":"…","name":"SEO","color":"green"}}`. Errors: `404 Space not found.`, `409 A label with that name already exists in this space.`

#### `PATCH /api/labels/:id`
Rename a label everywhere it is used. Body: `{ "name": "New name" }` (required, 1–40 chars; color cannot be changed). `200 {"ok":true,"changed":true|false,"label":{"id":"…","name":"New name","color":"green"}}`. Task history keeps the old name. Errors: `400`, `404 Label not found.`, `409 A label with that name already exists in this space.`

#### `DELETE /api/labels/:id`
Permanently deletes the label and takes it off every task in the space, including archived ones. The tasks stay, and each gets a `labels` history entry. `200 {"ok":true,"untagged":N}` (`N` = tasks that had it), or `404 Label not found.` **Irreversible, with no confirmation step.**

#### `POST /api/projects/:id/tasks`
Create a task. Body:

| Field | Required | Notes |
|---|---|---|
| `title` | yes | 1–200 chars |
| `notes` | no | Markdown ≤ 20,000 chars, default `""` |
| `laneId` | no | Lane ID in this space; defaults to the first lane with `status: "todo"` |
| `priority` | no | default `none` |
| `groupId` | no | Group ID in this space, or `null`/omit for none (legacy `moduleId` accepted) |
| `labelIds` | no | Array of label IDs in this space; replaces the set |
| `dueDate` | no | `YYYY-MM-DD` or `null` |
| `reminder` | no | `none` (default), `due`, `1h`, or `1d` |

`201 {"task":{"id":"…","displayId":"CW-1","number":1}}`. Errors: `404 Space not found.`, `400` for invalid title/priority/date/lane/group/labels.

#### `PATCH /api/tasks/:id`
Update only the fields provided (all optional): `title`, `notes`, `laneId`, `priority`, `groupId` (or legacy `moduleId`), `labelIds`, `dueDate`, `reminder`.
- `groupId: null` clears the group; `dueDate: null` clears the due date; `labelIds: []` removes all labels; `labelIds` is a full replacement; `reminder: "none"` clears the reminder.
- Moving to a `done` lane sets `completedAt`; moving out clears it.
- **Reminders:** changing `dueDate` or `reminder` re-arms the reminder for the new date/setting (a new email is sent once at the new reminder time). Moving a card to a `done` lane cancels its pending reminder for the current due date + setting (reopening the card without changing those does not fire it; changing them re-arms it).
- If nothing actually changes: `200 {"ok":true,"changed":false}`; otherwise history entries are added and `200 {"ok":true,"changed":true}`.
- Errors: `404 Task not found.`, `400` for invalid values.

#### `PATCH /api/projects/:id/tasks`
Set or clear the group of many tasks in one space. Body: `{ "taskIds": ["…", "…"], "groupId": "<GROUP_ID>" }` (both required; 1–1000 task IDs; `groupId: null` clears the group). Only the group can be changed in bulk.
All or nothing: if any task or the group is invalid, nothing changes. `200 {"ok":true,"changed":N}`, where `N` counts tasks whose group actually changed (each gets a `group` history entry). Errors: `404` for an unknown space or any task not in it, `400` for a missing/empty `taskIds`, a missing `groupId`, or a group from another space.

#### `POST /api/tasks/:id/archive` · `POST /api/tasks/:id/restore`
Body: `{}` or omitted. `200 {"ok":true,"changed":true|false}` (idempotent). Archived tasks stay in `/api/board` with `archivedAt` set and a history entry (`archived` / `restored`).

#### `DELETE /api/tasks/:id`
Permanently deletes the task, its labels links and its history. `200 {"ok":true}`. Works on active or archived tasks. Prefer archive when unsure; deletion is irreversible.

### 4.4 Lanes (customizable per space)

| Method | Path | Body | Result |
|---|---|---|---|
| `POST` | `/api/projects/:id/lanes` | `{ "name": "Review", "status": "doing" }` | `201 {"lane":{id,name,status},"lanes":[…all lanes in order…]}` — new lane appended at the end; `status` optional, default `todo` |
| `PATCH` | `/api/lanes/:id` | any of `name`, `status`, `index` | `200 {"ok":true,"lane":{…},"lanes":[…all lanes in order…]}` |
| `DELETE` | `/api/lanes/:id` | `{ "moveToLaneId": "<lane-id>" }` (required only when the lane has cards; query `?moveTo=<lane-id>` also accepted) | `200 {"ok":true,"moved":N,"lanes":[…remaining lanes…]}` |

- **Rename**: `PATCH {"name":"Code Review"}`. **Change type**: `PATCH {"status":"done"}` (sets/clears `completedAt` on the lane's cards). **Reorder**: `PATCH {"index": 1}` moves the lane to 0-based position 1 (other lanes shift); the returned `lanes` array is the new order. Any combination works in one PATCH.
- **Delete**: fails with `400` if it is the only lane, if the lane has cards and `moveToLaneId` is missing, or if the destination is not another lane in the same space. On success all cards in the deleted lane (including archived) move to the destination, get a `status` history entry (old lane name → new lane name), and `completedAt` is set/cleared according to the destination's type.
- Errors: `404 Lane not found.` / `404 Space not found.`, `409 A lane with that name already exists in this space.`, `400` for invalid name/type/index/destination.
- Reordering/renaming/deleting a lane does **not** change any card IDs or numbers; `project.lanes` in `GET /api/board` always reflects the current order.

### 4.5 Due-date reminders & email delivery

- A task can carry one reminder: `none`, `due` (at due time), `1h` (1 hour before), or `1d` (1 day before). Due dates are date-only; the due time is **09:00 UTC on the due date** (so `1d` fires 09:00 UTC the previous day, `1h` fires 08:00 UTC on the due date).
- A periodic job processes pending reminders:
  - **Node:** in-process job every 60 s (`REMINDER_INTERVAL_MS`, default `60000`, min 1000; disable with `REMINDERS=0`).
  - **Cloudflare:** Cron Trigger `* * * * *` (every minute) iterates accounts and asks each user's Durable Object to process its reminders.
- At most **one email per task per (due date + reminder setting)**. A successful send records `reminderSentAt`; repeated job runs do not duplicate it. Failed delivery is retried on the next run (not marked sent). If no mail transport is configured the reminder is skipped and stays pending.
- **Done / archived cancels** a pending reminder for the current cycle; reopening/restoring does not resurrect it. Changing `dueDate` or `reminder` re-arms it for the new value.
- Email content: recipient = account email; subject `Reminder: <title> — <when> (<due date>)`; text + HTML body with due date, space/lane, priority, and a link `${APP_BASE_URL}/?project=<KEY>&task=<DISPLAY_ID>#/board`.
- Mail transport configuration:
  - `RESEND_API_KEY` (+ optional `REMINDER_FROM`, default `OpenKanban <onboarding@resend.dev>`) → sends via `https://api.resend.com/emails`. Works on Node and Workers.
  - Cloudflare only: an `EMAIL` `send_email` binding is used when `RESEND_API_KEY` is not set.
  - Node only: `MAIL_OUTBOX_FILE=/path/outbox.jsonl` appends JSON lines instead of sending (for tests/local development).
  - `APP_BASE_URL` sets the link host in emails.

#### Not available via the API (as of this version)
- Change a group's description, a label's color, or a space's color or key (spaces can be created/renamed/archived/restored/deleted; groups and labels can be created/renamed/deleted; lanes can be added/renamed/reordered/deleted; tasks can be assigned).
- Edit a user's name/email/password or delete an account.
- Pagination or filtered board queries — fetch `/api/board` and filter client-side.

---

## 5. Errors, limits, and conventions

Errors always have `{"error":"…"}` (validation details are human-readable messages):

| Status | When |
|---|---|
| `400` | Validation failed (bad email/password/title/priority/date/lane/group/label IDs, name too long, >20 API keys, >30 labels on a task, malformed JSON body, body not a JSON object) |
| `401` | Missing session, invalid/revoked API key, malformed `Authorization` header, wrong login |
| `403` | Cross-origin write (`Origin` host mismatch), or API key used on `/api/keys` |
| `404` | Unknown route, or a space/group/label/task/API key that doesn't exist or belongs to another account |
| `409` | Duplicate email on signup, duplicate group/label name in a space |
| `413` | Request body larger than 128 KB |
| `429` | Rate limited (login: 10/15 min per IP+email, 40/15 min per IP; signup: 20/hour per IP); includes `Retry-After` |
| `500` | Unexpected server error |

Other rules:
- Request bodies: JSON object, ≤ 128 KB.
- No pagination; boards are small and returned in full.
- Timestamps in ms; `at`/`createdAt`/`completedAt`/`archivedAt` are numbers.
- History `notes` values are truncated to ~240 chars; the task's `notes` always holds the full text.
- IDs are UUIDs; task access is scoped to the authenticated account — using another account's task/label/group IDs returns `400`/`404`.
- Special characters: send UTF-8 JSON (`Content-Type: application/json`). Titles/notes may contain any Unicode; Markdown is escaped before rendering in the UI.
- Cloudflare note: requests with no/bot-like `User-Agent` (e.g. Python `urllib`'s default) may be blocked by Cloudflare's bot protection with an **HTML** `403 Error 1010` page before reaching the API. Use a normal `User-Agent` header and parse `Content-Type` defensively.
- Local Node deployment and Cloudflare deployment expose the same API.

---

## 6. Worked example (Python, standard library only)

```python
import json, urllib.request, urllib.error

BASE = "https://openkanban.vicgupta.workers.dev"
KEY = "ok_YOUR_KEY"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {KEY}", "Accept": "application/json", "User-Agent": UA}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")

# 1. Create a space and re-read the board for its id + lanes
status, created = call("POST", "/api/projects", {"name": "Agent Space", "color": "teal"})
pid = created["project"]["id"]
status, board = call("GET", "/api/board")
space = next(p for p in board["projects"] if p["id"] == pid)
todo = next(l for l in space["lanes"] if l["status"] == "todo")
done = next(l for l in space["lanes"] if l["status"] == "done")

# 2. Create a group and a label
status, group = call("POST", f"/api/projects/{pid}/groups", {"name": "Launch", "description": "Q1 launch work"})
gid = group["group"]["id"]
status, label = call("POST", f"/api/projects/{pid}/labels", {"name": "Content", "color": "purple"})
lid = label["label"]["id"]

# 3. Create a task in To Do with group + label
status, task = call("POST", f"/api/projects/{pid}/tasks", {
    "title": "Write launch announcement",
    "notes": "**Goal:** publish the launch post.\n\n- draft\n- review",
    "laneId": todo["id"],
    "priority": "high",
    "groupId": gid,
    "labelIds": [lid],
    "dueDate": "2026-12-31",
})
tid = task["task"]["id"]

# 4. Move it to Done and bump priority
status, res = call("PATCH", f"/api/tasks/{tid}", {"laneId": done["id"], "priority": "urgent"})
assert status == 200 and res["changed"] is True

# 5. Archive (reversible) and restore
call("POST", f"/api/tasks/{tid}/archive", {})
call("POST", f"/api/tasks/{tid}/restore", {})

# 6. Read back and verify
status, board = call("GET", "/api/board")
space = next(p for p in board["projects"] if p["id"] == pid)
t = next(t for t in space["tasks"] if t["id"] == tid)
print(t["displayId"], t["status"], t["completedAt"] is not None, t["groupName"], [l["name"] for l in t["labels"]])
```

### Node / JavaScript `fetch` equivalent

```js
const BASE = 'https://openkanban.vicgupta.workers.dev';
const headers = { Authorization: `Bearer ${process.env.OPENKANBAN_KEY}`, 'Content-Type': 'application/json' };

const board = await (await fetch(`${BASE}/api/board`, { headers })).json();
const space = board.projects[0];
const todo = space.lanes.find((l) => l.status === 'todo');
const created = await (await fetch(`${BASE}/api/projects/${space.id}/tasks`, {
  method: 'POST', headers,
  body: JSON.stringify({ title: 'Agent-created task', laneId: todo.id, priority: 'high' }),
})).json();
console.log(created.task); // { id, displayId, number }
```

### Using an API key from inside the OpenKanban page (browser console)

```js
const r = await fetch('/api/board', { headers: { Authorization: 'Bearer ok_YOUR_KEY' } });
await r.json();
```

---

## 7. Agent checklist / caveats

- **Read before you write.** Fetch `/api/board` first; use real `project.id`, `lane.id`, `groupId`, `label.id`, `task.id`.
- **Lane moves** are `PATCH /api/tasks/:id` with `{ "laneId": "…" }` — there is no separate move endpoint. `status` and `completedAt` update automatically.
- **Lanes are per space**: use the IDs from `project.lanes`; add/rename/reorder/delete with the `/api/lanes` endpoints. Never delete a non-empty lane without `moveToLaneId` (the API rejects it with 400).
- **Reminders**: set `reminder` together with `dueDate`; due time is 09:00 UTC. After changing due date/reminder, the new cycle sends at most once. Finished/archived cards are skipped.
- **Archived tasks** remain in `/api/board`; filter with `t.archivedAt == null` for active work. Archive is reversible (`restore`); `DELETE` is permanent.
- **Clearing fields**: `{ "groupId": null }`, `{ "dueDate": null }`, `{ "labelIds": [] }`, `{ "reminder": "none" }`.
- **Duplicate names**: labels and groups are unique per space (case-insensitive) → create once, then reuse the returned ID; `409` means it already exists.
- **Don't invent endpoints** — use only the ones documented here. Spaces can be created, renamed, archived, restored, and deleted; groups and labels can be created, renamed, and deleted; lanes have full add/rename/reorder/delete endpoints; tasks can be created, updated, archived, restored, deleted.
- **Rate limits**: don't hammer login/signup; reuse a valid key/session. API keys are not rate-limited currently, but be reasonable (poll `/api/board` at ≥5 s intervals).
- **Secrets**: an API key is a bearer credential. Keep it out of logs, prompts, and commits; revoke compromised keys with `DELETE /api/keys/:id`.
- **API key vs session**: use API keys for automation; use the cookie session only to create/list/revoke keys.
- If a response isn't JSON, check whether Cloudflare returned an HTML error (bad User-Agent) or the deployment is temporarily unavailable.
- Full repo/agent guide (for modifying code, not just data): `AGENTS.md` in the repository.
