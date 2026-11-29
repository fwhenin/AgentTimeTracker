-- Generated session titles. title_source: prompt (first prompt, from the hook),
-- generated (written by the model at session end), manual (typed by the user;
-- never overwritten automatically).
alter table sessions
  add column title_source text not null default 'prompt',
  add column title_status text,
  add column title_error text,
  add column title_updated_at timestamptz;
