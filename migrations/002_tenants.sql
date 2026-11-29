-- Each user is a tenant. Everything a user owns hangs off a user_id; events,
-- transcripts, estimates, rules and project tags are owned through their parent.
--
-- Existing data is given to the earliest user who signed in. If nobody has signed
-- in yet, it stays unowned (user_id null, invisible to everyone) and the first user
-- to sign in claims it (see claimOrphans in src/lib/auth.ts).

alter table machines add column user_id uuid references users(id) on delete cascade;
alter table sessions add column user_id uuid references users(id) on delete cascade;
alter table projects add column user_id uuid references users(id) on delete cascade;
alter table tags add column user_id uuid references users(id) on delete cascade;
alter table report_presets add column user_id uuid references users(id) on delete cascade;

do $$
declare first_user uuid;
begin
  select id into first_user from users order by created_at limit 1;
  if first_user is not null then
    update machines set user_id = first_user;
    update projects set user_id = first_user;
    update tags set user_id = first_user;
    update report_presets set user_id = first_user;
  end if;
end $$;

-- sessions belong to whoever owns the machine that reported them
update sessions s set user_id = m.user_id from machines m where m.id = s.machine_id;

create index machines_user on machines(user_id);
create index sessions_user_started on sessions(user_id, started_at);
create index projects_user on projects(user_id);

-- names only need to be unique within a tenant
alter table tags drop constraint tags_name_key;
create unique index tags_user_name on tags(user_id, name);
alter table report_presets drop constraint report_presets_name_key;
create unique index report_presets_user_name on report_presets(user_id, name);

-- A session may only point at a project of the same owner.
alter table projects add constraint projects_id_user unique (id, user_id);
alter table sessions drop constraint sessions_project_id_fkey;
alter table sessions add constraint sessions_project_same_owner
  foreign key (project_id, user_id) references projects(id, user_id) on delete set null (project_id);

-- settings become per user. With nobody signed in yet, they wait in
-- settings_unclaimed for the first sign-in.
create table settings_unclaimed (key text primary key, value jsonb not null);
alter table settings add column user_id uuid references users(id) on delete cascade;
do $$
declare first_user uuid;
begin
  select id into first_user from users order by created_at limit 1;
  if first_user is not null then
    update settings set user_id = first_user;
  else
    insert into settings_unclaimed (key, value) select key, value from settings;
    delete from settings;
  end if;
end $$;
alter table settings drop constraint settings_pkey;
alter table settings alter column user_id set not null;
alter table settings add primary key (user_id, key);
