-- OpenBoard Web — initial D1 schema (Cloudflare Workers)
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

CREATE TABLE IF NOT EXISTS rate_limit (
    key TEXT NOT NULL,
    at INTEGER NOT NULL
  );

CREATE INDEX IF NOT EXISTS rate_limit_by_key ON rate_limit(key, at);

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
