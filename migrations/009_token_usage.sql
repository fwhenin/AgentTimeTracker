-- Token usage: one row per model reply (API message), read from Claude Code transcripts.
-- Claude Code writes a reply's usage on several transcript lines (one per content block),
-- and a resumed session's transcript can repeat earlier replies, so a reply is stored once
-- per owner (message_key is the API message id) and merged by taking the larger value of
-- each count. The session that first reported a reply keeps it.
create table token_usage (
  user_id uuid references users(id) on delete cascade,
  message_key text not null,
  session_id uuid not null references sessions(id) on delete cascade,
  ts timestamptz not null,
  model text,
  -- true for subagent (Task) replies
  subagent boolean not null default false,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_write_5m_tokens bigint not null default 0,
  cache_write_1h_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0
);
create unique index token_usage_owner_message on token_usage ((coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid)), message_key);
create index token_usage_session_ts on token_usage (session_id, ts);
create index token_usage_user_ts on token_usage (user_id, ts);

-- When the usage of a session last changed (touching it also sends the live update).
alter table sessions add column usage_updated_at timestamptz;

-- Which version of the transcript parser last read this transcript (null: not yet).
-- The server reads older transcripts again in the background when this is behind.
alter table transcripts add column usage_parsed integer;
