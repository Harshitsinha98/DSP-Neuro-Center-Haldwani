-- Staff mobile becomes optional (login is by username since 0007).
-- SQLite can't drop NOT NULL in place, so the table is rebuilt with the same rows and ids.
PRAGMA defer_foreign_keys = true;

-- Copy aside, drop, recreate under the same name, copy back. Re-inserting into
-- "users" itself is what satisfies the deferred foreign keys of other tables.
CREATE TABLE users_copy AS SELECT * FROM users;
CREATE TABLE sessions_copy AS SELECT * FROM sessions;
DROP TABLE users;

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  username      TEXT NOT NULL,
  phone         TEXT UNIQUE,                 -- optional contact number, 91XXXXXXXXXX
  email         TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','doctor','staff')),
  staff_type    TEXT,
  permissions   TEXT NOT NULL DEFAULT '[]',
  active        INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_login_at TEXT,
  departments   TEXT NOT NULL DEFAULT '[]'
);
INSERT INTO users (id, name, username, phone, email, password_hash, role, staff_type, permissions, active, must_change_password, created_by, created_at, updated_at, last_login_at, departments)
  SELECT id, name, username, phone, email, password_hash, role, staff_type, permissions, active, must_change_password, created_by, created_at, updated_at, last_login_at, departments FROM users_copy;
-- DROP TABLE removed sessions through ON DELETE CASCADE; put them back so nobody is logged out.
INSERT OR IGNORE INTO sessions SELECT * FROM sessions_copy;
DROP TABLE users_copy;
DROP TABLE sessions_copy;
CREATE UNIQUE INDEX idx_users_username ON users(username);
