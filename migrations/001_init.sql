create extension if not exists pgcrypto;

create table users (
  id uuid primary key default gen_random_uuid(),
  sub text not null unique,
  email text,
  name text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table machines (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  hostname text,
  os text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references machines(id) on delete cascade,
  prefix text not null,
  hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default 'sage',
  created_at timestamptz not null default now()
);

create table projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  color text not null default 'sage',
  idle_cutoff_minutes integer check (idle_cutoff_minutes is null or idle_cutoff_minutes between 1 and 480),
  notes text,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create table project_tags (
  project_id uuid not null references projects(id) on delete cascade,
  tag_id uuid not null references tags(id) on delete cascade,
  primary key (project_id, tag_id)
);

create table project_rules (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null check (kind in ('remote', 'path')),
  pattern text not null,
  machine_id uuid references machines(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index project_rules_kind on project_rules(kind);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references machines(id) on delete cascade,
  session_key text not null,
  cwd text,
  git_remote text,
  git_remote_norm text,
  git_branch text,
  git_head_start text,
  git_head_end text,
  project_id uuid references projects(id) on delete set null,
  assignment text not null default 'none' check (assignment in ('auto', 'manual', 'none')),
  started_at timestamptz not null,
  last_event_at timestamptz not null,
  ended_at timestamptz,
  end_reason text,
  title text,
  model text,
  prompt_count integer not null default 0,
  tool_count integer not null default 0,
  diff_stats jsonb,
  excluded boolean not null default false,
  created_at timestamptz not null default now(),
  unique (machine_id, session_key)
);
create index sessions_started on sessions(started_at);
create index sessions_last_event on sessions(last_event_at);
create index sessions_project on sessions(project_id);

create table events (
  id bigserial primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  type text not null,
  ts timestamptz not null,
  tool_name text,
  data jsonb,
  received_at timestamptz not null default now()
);
create index events_session_ts on events(session_id, ts);

create table transcripts (
  session_id uuid primary key references sessions(id) on delete cascade,
  content bytea not null,
  bytes integer not null,
  uploaded_at timestamptz not null default now()
);

create table estimates (
  session_id uuid primary key references sessions(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'error')),
  source text check (source in ('server', 'local', 'manual')),
  hours numeric(8, 2),
  low_hours numeric(8, 2),
  high_hours numeric(8, 2),
  confidence text,
  summary text,
  tasks jsonb,
  rationale text,
  model text,
  error text,
  edited boolean not null default false,
  original_hours numeric(8, 2),
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table report_presets (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  config jsonb not null,
  created_at timestamptz not null default now()
);

create table settings (
  key text primary key,
  value jsonb not null
);
