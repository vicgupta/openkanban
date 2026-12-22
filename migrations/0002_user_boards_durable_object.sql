-- OpenKanban — move board data out of the shared D1 database.
-- Each user's projects, lanes, labels, modules, tasks, and history now live in that
-- user's own SQLite-backed Durable Object (class UserBoard, binding USER_BOARD).
-- D1 keeps only accounts, sessions, rate limits, and the first-user claim flag.

DROP TABLE IF EXISTS task_history;
DROP TABLE IF EXISTS task_label;
DROP TABLE IF EXISTS task;
DROP TABLE IF EXISTS module;
DROP TABLE IF EXISTS label;
DROP TABLE IF EXISTS lane;
DROP TABLE IF EXISTS project;
