-- The song's service and id, so a friend can play the same song in Relay.
ALTER TABLE activity ADD COLUMN source TEXT;
ALTER TABLE activity ADD COLUMN source_id TEXT;

-- Short links and install pings are open to anyone, so they need a rate limit and an end
-- date. The limit table is small: one row per key, reset when its window is over.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- A short link is good for a month; after that the row is cleaned away.
ALTER TABLE links ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX links_expires ON links(expires_at);
