-- `count` now means clicks by people; requests from bots and link-preview
-- fetchers are tallied separately. `uniques` counts distinct visitors per day.
ALTER TABLE visits ADD COLUMN uniques INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visits ADD COLUMN bots INTEGER NOT NULL DEFAULT 0;

-- Which visitors have already been counted today. `hash` is a one-way
-- fingerprint salted with that day's random salt. Both tables are emptied of
-- past days by the scheduled cleanup, after which the hashes cannot be linked
-- to anyone or to another day.
CREATE TABLE visitors (
  host TEXT NOT NULL,
  slug TEXT NOT NULL,
  day TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (host, slug, day, hash)
) WITHOUT ROWID;

CREATE TABLE salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
) WITHOUT ROWID;

-- Daily totals per link broken down by one dimension: `kind` is 'country',
-- 'referrer' (referring site's hostname) or 'path' (path passed through a
-- fallback). Totals only; no per-visitor rows.
CREATE TABLE visit_dims (
  host TEXT NOT NULL,
  slug TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (host, slug, day, kind, value)
) WITHOUT ROWID;
