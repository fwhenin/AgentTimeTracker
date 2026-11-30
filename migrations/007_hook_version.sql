-- The hook version each computer last reported on its events (null: it sent none,
-- which counts as out of date).
alter table machines
  add column hook_version text,
  add column hook_version_at timestamptz;
