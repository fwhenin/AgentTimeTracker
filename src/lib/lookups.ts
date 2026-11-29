import { sql } from "./db";

export type ProjectLite = { id: string; name: string; color: string; archived: boolean; idle_cutoff_minutes: number | null; tag_ids: string[] };
export type TagLite = { id: string; name: string; color: string };
export type MachineLite = { id: string; name: string; hostname: string | null; os: string | null; last_seen_at: Date | null };

export async function lookups() {
  const [projects, tags, machines] = await Promise.all([
    sql<ProjectLite[]>`select p.id, p.name, p.color, p.archived_at is not null as archived, p.idle_cutoff_minutes,
      coalesce(array_agg(pt.tag_id) filter (where pt.tag_id is not null), '{}') as tag_ids
      from projects p left join project_tags pt on pt.project_id = p.id group by p.id order by p.archived_at nulls first, lower(p.name)`,
    sql<TagLite[]>`select id, name, color from tags order by lower(name)`,
    sql<MachineLite[]>`select id, name, hostname, os, last_seen_at from machines order by lower(name)`,
  ]);
  return { projects, tags, machines };
}
