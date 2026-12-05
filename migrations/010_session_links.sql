-- Related links: PRs, tickets, docs and other pages a session produced or worked from
-- (src/lib/links.ts). Rows come from the transcript (origin 'transcript') or are added
-- by hand ('manual').
create table session_links (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  -- identity in the session: the canonical URL, or key:ACME-123 / num:42 for a bare key
  ref text not null,
  -- null for a bare key: the URL comes from the project's issue patterns when shown
  url text,
  label text not null,
  kind text not null check (kind in ('pr', 'issue', 'doc', 'other')),
  -- how it showed up: created, pasted, commit, branch, read, said, output, added
  how text not null,
  seen integer not null default 1,
  -- written by the summary model (or the user)
  title text,
  note text,
  origin text not null default 'transcript' check (origin in ('transcript', 'manual')),
  -- hidden as incidental: weak on its own, or left out by the summary model
  noise boolean not null default false,
  -- the summary model has judged this link
  summarized boolean not null default false,
  -- removed by the user; never shown again unless restored
  dismissed boolean not null default false,
  position integer,
  created_at timestamptz not null default now(),
  unique (session_id, ref)
);

create trigger live_session_links after insert or update or delete on session_links for each row execute function att_live_by_session();

-- Bare issue keys become links with these, e.g. [{"url": "https://acme.atlassian.net/browse/{key}", "prefixes": ["ACME"]}]
alter table projects add column issue_patterns jsonb not null default '[]';

-- Which version of the link finder last read this transcript (null: not yet).
alter table transcripts add column links_parsed integer;
