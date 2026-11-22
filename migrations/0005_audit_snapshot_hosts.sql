-- Changes recorded before 0002_hosts stored their before/after snapshots without a
-- hostname. Every link then lived on the hostname the audit row already names, so
-- copy it into the snapshots and every stored record has the same shape.
UPDATE audit SET previous = json_set(previous, '$.host', host)
  WHERE previous IS NOT NULL AND json_extract(previous, '$.host') IS NULL;
UPDATE audit SET current = json_set(current, '$.host', host)
  WHERE current IS NOT NULL AND json_extract(current, '$.host') IS NULL;
