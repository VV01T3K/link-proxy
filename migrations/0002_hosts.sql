-- Links now belong to a hostname, so several hostnames can each have their own
-- set. Everything created before this migration lived on go.wsiwiec.com.

CREATE TABLE redirects_new (
  host TEXT NOT NULL,
  slug TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (host, slug)
) WITHOUT ROWID;
INSERT INTO redirects_new (host, slug, destination_url, status_code, enabled, updated_at)
  SELECT 'go.wsiwiec.com', slug, destination_url, status_code, enabled, updated_at FROM redirects;
DROP TABLE redirects;
ALTER TABLE redirects_new RENAME TO redirects;

CREATE TABLE visits_new (
  host TEXT NOT NULL,
  slug TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (host, slug, day)
) WITHOUT ROWID;
INSERT INTO visits_new (host, slug, day, count)
  SELECT 'go.wsiwiec.com', slug, day, count FROM visits;
DROP TABLE visits;
ALTER TABLE visits_new RENAME TO visits;

ALTER TABLE audit ADD COLUMN host TEXT NOT NULL DEFAULT 'go.wsiwiec.com';
