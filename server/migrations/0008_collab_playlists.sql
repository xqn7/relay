-- Playlists friends build together: one row per link, either side may change it, and the
-- other hears about the change on their live push.
CREATE TABLE IF NOT EXISTS collab_playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  collaborator TEXT NOT NULL,
  title TEXT NOT NULL,
  tracks TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS collab_owner ON collab_playlists(owner, updated_at);
CREATE INDEX IF NOT EXISTS collab_other ON collab_playlists(collaborator, updated_at);
