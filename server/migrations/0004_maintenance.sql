-- Worker-wide periodic maintenance watermark; makes cleanup safe when isolates overlap.
CREATE TABLE maintenance (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX sessions_last_seen ON sessions(last_seen);
CREATE INDEX rooms_created_at ON rooms(created_at);
CREATE INDEX rate_limits_reset_at ON rate_limits(reset_at);
