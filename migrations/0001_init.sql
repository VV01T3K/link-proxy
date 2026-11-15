CREATE TABLE redirects (
  slug TEXT PRIMARY KEY,
  destination_url TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

-- One row per link per UTC day. Nothing about the visitor is stored.
CREATE TABLE visits (
  slug TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (slug, day)
) WITHOUT ROWID;

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  slug TEXT NOT NULL,
  actor TEXT NOT NULL,
  previous TEXT,
  current TEXT
);
