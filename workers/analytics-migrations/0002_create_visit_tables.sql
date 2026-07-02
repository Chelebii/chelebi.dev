PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS visit_sessions (
  session_id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_host TEXT NOT NULL DEFAULT '',
  landing_path TEXT NOT NULL,
  landing_title TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visit_pageviews (
  page_view_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  page_path TEXT NOT NULL,
  page_title TEXT NOT NULL,
  entered_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  active_ms INTEGER NOT NULL DEFAULT 0,
  max_scroll_percent INTEGER NOT NULL DEFAULT 0,
  exit_type TEXT NOT NULL DEFAULT 'unknown',
  exit_target_type TEXT NOT NULL DEFAULT '',
  exit_target_value TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (session_id) REFERENCES visit_sessions(session_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS visit_clicks (
  click_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  page_view_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_title TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_value TEXT NOT NULL,
  link_label TEXT NOT NULL DEFAULT '',
  clicked_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES visit_sessions(session_id) ON DELETE CASCADE,
  FOREIGN KEY (page_view_id) REFERENCES visit_pageviews(page_view_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_visit_sessions_started_at
  ON visit_sessions (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_visit_sessions_last_seen_at
  ON visit_sessions (last_seen_at);

CREATE INDEX IF NOT EXISTS idx_visit_pageviews_session_entered
  ON visit_pageviews (session_id, entered_at);

CREATE INDEX IF NOT EXISTS idx_visit_pageviews_entered_at
  ON visit_pageviews (entered_at DESC);

CREATE INDEX IF NOT EXISTS idx_visit_clicks_session_clicked
  ON visit_clicks (session_id, clicked_at);

CREATE INDEX IF NOT EXISTS idx_visit_clicks_clicked_at
  ON visit_clicks (clicked_at DESC);
