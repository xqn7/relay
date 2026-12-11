-- Songs friends sent each other: one row per send, read once, kept until cleared.
CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY,
  sender TEXT NOT NULL,
  receiver TEXT NOT NULL,
  source TEXT,
  source_id TEXT,
  title TEXT NOT NULL,
  artist TEXT,
  cover TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_receiver ON shares(receiver, id);

-- What each account listens to, per artist, so friends can see what they have in common.
-- Counts only build while sharing is on; another account reads it only through the same gate.
CREATE TABLE IF NOT EXISTS taste (
  user_id TEXT NOT NULL,
  artist TEXT NOT NULL,
  plays INTEGER NOT NULL DEFAULT 1,
  last INTEGER NOT NULL,
  PRIMARY KEY (user_id, artist)
);
