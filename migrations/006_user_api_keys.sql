-- Each user's own Anthropic API key for server-side estimates and titles.
-- The key is stored encrypted (AES-256-GCM, bound to the user id); only the
-- last four characters are kept in the clear so the UI can show which key it is.
create table user_api_keys (
  user_id uuid primary key references users(id) on delete cascade,
  provider text not null default 'anthropic',
  ciphertext text not null,
  hint text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  checked_at timestamptz,
  check_error text
);

create trigger live_user_api_keys after insert or update or delete on user_api_keys for each row execute function att_live_owned();
