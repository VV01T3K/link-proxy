-- One row per visit by a person, so the admin page can show when a link was
-- opened. Holds the time, country, referring hostname and (for fallbacks) the
-- path; nothing that identifies the visitor. Rows older than the retention
-- period are removed by the scheduled cleanup.
CREATE TABLE visit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  slug TEXT NOT NULL,
  at TEXT NOT NULL,
  country TEXT,
  referrer TEXT NOT NULL,
  path TEXT,
  -- 1 when this was the visitor's first visit to the link that day.
  new_visitor INTEGER NOT NULL
);
CREATE INDEX visit_log_by_link ON visit_log (host, slug, id);
