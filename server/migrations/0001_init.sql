-- Relay Online: accounts by unique username, friends, what friends listen to, shared playlist
-- links, rooms for listening together, and anonymous install counts. Libraries for sync are
-- not here: they're encrypted blobs in KV that only their owner can open.

CREATE TABLE users (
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

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One row per pair (a < b). Pending until the other one accepts.
CREATE TABLE friends (
  a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted INTEGER NOT NULL DEFAULT 0,
  requested_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX friends_b ON friends(b);

CREATE TABLE activity (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  cover TEXT,
  link TEXT,
  playing INTEGER NOT NULL,
  -- When the song started (ms) and how long it is, so "listening now" needs no heartbeat.
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  -- A listen-together room friends may join.
  room TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE links (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  user_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  host_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

-- Anonymous: a random id per install, nothing else about the person.
CREATE TABLE installs (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
