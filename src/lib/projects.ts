import { sql } from "./db";
import { matchRule, normalizePath, normalizeRemote, type Rule } from "./match";

export async function loadRules(userId: string): Promise<Rule[]> {
  const rows = await sql<{ id: string; project_id: string; kind: "remote" | "path"; pattern: string; machine_id: string | null }[]>`
    select r.id, r.project_id, r.kind, r.pattern, r.machine_id from project_rules r
    join projects p on p.id = r.project_id where p.archived_at is null and p.user_id = ${userId}`;
  return rows.map((r) => ({ id: r.id, projectId: r.project_id, kind: r.kind, pattern: r.pattern, machineId: r.machine_id }));
}

/** Re-run matching for sessions that were not assigned by hand. Returns how many changed. */
export async function rematchSessions(userId: string, opts: { onlyUnassigned?: boolean; sessionIds?: string[] } = {}) {
  const rules = await loadRules(userId);
  const rows = await sql<{ id: string; machine_id: string; cwd: string | null; git_remote_norm: string | null; project_id: string | null }[]>`
    select id, machine_id, cwd, git_remote_norm, project_id from sessions
    where assignment <> 'manual' and user_id = ${userId}
      ${opts.onlyUnassigned ? sql`and project_id is null` : sql``}
      ${opts.sessionIds ? sql`and id = any(${opts.sessionIds}::uuid[])` : sql``}`;
  let changed = 0;
  for (const s of rows) {
    const rule = matchRule(rules, { machineId: s.machine_id, cwd: s.cwd, gitRemoteNorm: s.git_remote_norm });
    const pid = rule?.projectId ?? null;
    if (pid !== s.project_id) {
      await sql`update sessions set project_id = ${pid}, assignment = ${pid ? "auto" : "none"} where id = ${s.id}`;
      changed++;
    }
  }
  return changed;
}

/**
 * Assign a session to a project and create the rule that will catch the same
 * work next time: the git remote when there is one, otherwise the folder on that machine.
 */
export async function assignWithRule(userId: string, sessionId: string, projectId: string, ruleKind: "remote" | "path" | "none") {
  const [s] = await sql<{ machine_id: string; cwd: string | null; git_remote_norm: string | null }[]>`
    select machine_id, cwd, git_remote_norm from sessions where id = ${sessionId} and user_id = ${userId}`;
  if (!s) return;
  const [p] = await sql`select 1 from projects where id = ${projectId} and user_id = ${userId}`;
  if (!p) return;
  if (ruleKind === "remote" && s.git_remote_norm) {
    await addRule(projectId, "remote", s.git_remote_norm, null);
  } else if (ruleKind === "path" && s.cwd) {
    await addRule(projectId, "path", normalizePath(s.cwd) as string, s.machine_id);
  }
  if (ruleKind === "none") {
    await sql`update sessions set project_id = ${projectId}, assignment = 'manual' where id = ${sessionId}`;
  } else {
    await sql`update sessions set project_id = ${projectId}, assignment = 'auto' where id = ${sessionId}`;
    await rematchSessions(userId, { onlyUnassigned: true });
  }
}

/** Callers check that the project (and machine, if any) belong to the signed-in user. */
export async function addRule(projectId: string, kind: "remote" | "path", pattern: string, machineId: string | null) {
  const norm = kind === "remote" ? (normalizeRemote(pattern.replace(/\*/g, "__STAR__"))?.replace(/__star__/g, "*") ?? pattern) : (normalizePath(pattern) ?? pattern);
  const exists = await sql`select 1 from project_rules where project_id = ${projectId} and kind = ${kind} and pattern = ${norm}
    and machine_id is not distinct from ${machineId}`;
  if (exists.length) return;
  await sql`insert into project_rules (project_id, kind, pattern, machine_id) values (${projectId}, ${kind}, ${norm}, ${machineId})`;
}
