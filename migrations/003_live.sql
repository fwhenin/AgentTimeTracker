-- Live updates: any change to a user's data sends a NOTIFY on channel att_live
-- with the owner and what changed. The app relays it over Server-Sent Events to
-- that user's open browser tabs only (src/lib/live.ts).
-- Payload: {"u": user_id, "t": table, "s": session_id or null}

create function att_live_notify(uid uuid, tbl text, sid uuid) returns void language plpgsql as $$
begin
  if uid is not null then
    perform pg_notify('att_live', json_build_object('u', uid, 't', tbl, 's', sid)::text);
  end if;
end $$;

-- tables that carry user_id themselves
create function att_live_owned() returns trigger language plpgsql as $$
declare r record;
begin
  r := coalesce(new, old);
  perform att_live_notify(r.user_id, tg_table_name, case when tg_table_name = 'sessions' then (to_jsonb(r) ->> 'id')::uuid end);
  return null;
end $$;

-- tables owned through their session
create function att_live_by_session() returns trigger language plpgsql as $$
declare r record;
begin
  r := coalesce(new, old);
  perform att_live_notify((select user_id from sessions where id = r.session_id), tg_table_name, r.session_id);
  return null;
end $$;

-- tables owned through their project
create function att_live_by_project() returns trigger language plpgsql as $$
declare r record;
begin
  r := coalesce(new, old);
  perform att_live_notify((select user_id from projects where id = r.project_id), tg_table_name, null);
  return null;
end $$;

create function att_live_by_machine() returns trigger language plpgsql as $$
declare r record;
begin
  r := coalesce(new, old);
  perform att_live_notify((select user_id from machines where id = r.machine_id), tg_table_name, null);
  return null;
end $$;

create trigger live_sessions after insert or update or delete on sessions for each row execute function att_live_owned();
create trigger live_projects after insert or update or delete on projects for each row execute function att_live_owned();
create trigger live_tags after insert or update or delete on tags for each row execute function att_live_owned();
create trigger live_presets after insert or update or delete on report_presets for each row execute function att_live_owned();
create trigger live_settings after insert or update or delete on settings for each row execute function att_live_owned();
-- machines.last_seen_at changes on every hook call; that alone isn't worth a refresh
create trigger live_machines after insert or delete or update of name, user_id on machines for each row execute function att_live_owned();

create trigger live_estimates after insert or update or delete on estimates for each row execute function att_live_by_session();
create trigger live_transcripts after insert or update on transcripts for each row execute function att_live_by_session();

create trigger live_rules after insert or update or delete on project_rules for each row execute function att_live_by_project();
create trigger live_project_tags after insert or delete on project_tags for each row execute function att_live_by_project();

create trigger live_keys after insert or update of revoked_at on api_keys for each row execute function att_live_by_machine();
