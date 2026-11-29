-- Server log lines kept for the Logs page (they also go to stdout). They hold ids and counts, never content.
-- No foreign keys: a log line must never fail to write, and old lines are pruned by age.
create table app_logs (
  id bigserial primary key,
  ts timestamptz not null default now(),
  level text not null,
  msg text not null,
  user_id uuid,
  machine_id uuid,
  machine text,
  claude_session text,
  session_id uuid,
  request_id text,
  route text,
  data jsonb
);
create index app_logs_ts on app_logs (ts desc, id desc);
create index app_logs_user on app_logs (user_id, ts desc);
create index app_logs_claude_session on app_logs (claude_session, ts desc) where claude_session is not null;
create index app_logs_session on app_logs (session_id, ts desc) where session_id is not null;
create index app_logs_request on app_logs (request_id) where request_id is not null;
