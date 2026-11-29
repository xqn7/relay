-- Sharing what you play starts switched off, so the default in the table is 0. Databases that
-- already ran the first migration have 1 there, and SQLite can't change a column's default,
-- so the table is rebuilt.
--
-- Dropping a table takes the rows that point at it with it, so they are kept aside first and
-- put back afterwards. The ids don't change, so they still fit their references.
CREATE TABLE sessions_keep AS SELECT * FROM sessions;
CREATE TABLE friends_keep AS SELECT * FROM friends;
CREATE TABLE activity_keep AS SELECT * FROM activity;
CREATE TABLE rooms_keep AS SELECT * FROM rooms;

CREATE TABLE users_new (
  id TEXT PRIMARY KEY,
  -- Lower-case, unique: what friends type to add each other.
  username TEXT NOT NULL UNIQUE,
  -- As the user wrote it, for showing.
  display TEXT NOT NULL,
  -- SHA-256 of the key Relay derives from the password (Argon2, on the user's PC).
  auth_hash TEXT NOT NULL,
  -- Sharing what you play is off until the user turns it on.
  activity_on INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

INSERT INTO users_new (id, username, display, auth_hash, activity_on, failed_logins, locked_until, created_at)
  SELECT id, username, display, auth_hash, activity_on, failed_logins, locked_until, created_at FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

INSERT INTO sessions SELECT * FROM sessions_keep;
INSERT INTO friends SELECT * FROM friends_keep;
INSERT INTO activity SELECT * FROM activity_keep;
INSERT INTO rooms SELECT * FROM rooms_keep;
DROP TABLE sessions_keep;
DROP TABLE friends_keep;
DROP TABLE activity_keep;
DROP TABLE rooms_keep;
