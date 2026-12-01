import type postgres from "postgres";
import { z } from "zod";
import { sql } from "./db";
import { maybeQueueEstimate } from "./estimate";
import { maybeQueueTitle } from "./title";
import { matchRule, normalizeRemote } from "./match";
import { loadRules } from "./projects";
import { appUrl, getSettings } from "./settings";
import { LATEST_HOOK_VERSION, hookOutdated } from "./hook-version";
import { commandFor, updateCommands } from "./commands";
import { log } from "./log";

export const HookEvent = z.object({
  session_id: z.string().min(1).max(200),
  event: z.string().min(1).max(64),
  ts: z.string(),
  cwd: z.string().max(2000).nullish(),
  git: z
    .object({ remote: z.string().max(1000).nullish(), branch: z.string().max(300).nullish(), head: z.string().max(100).nullish() })
    .nullish(),
  host: z.object({ hostname: z.string().max(300).nullish(), os: z.string().max(100).nullish() }).nullish(),
  tool_name: z.string().max(200).nullish(),
  prompt: z.string().max(4000).nullish(),
  source: z.string().max(64).nullish(),
  reason: z.string().max(200).nullish(),
  notification_type: z.string().max(100).nullish(),
  model: z.string().max(200).nullish(),
  agent_type: z.string().max(200).nullish(),
});
export type HookEvent = z.infer<typeof HookEvent>;

export const IngestBody = z.object({ events: z.array(HookEvent).min(1).max(500) });

function title(prompt: string | null | undefined) {
  if (!prompt) return null;
  const t = prompt.replace(/\s+/g, " ").trim();
  if (!t || t.startsWith("<")) return null;
  return t.length > 140 ? `${t.slice(0, 137)}…` : t;
}

/** `userId` is the owner of the machine whose key sent the events; every session it creates belongs to them. */
export async function ingestEvents(
  machineId: string,
  userId: string | null,
  events: HookEvent[],
  opts: { db?: postgres.Sql; queueEstimates?: boolean } = {},
) {
  const db = opts.db ?? sql;
  const sorted = [...events].sort((a, b) => a.ts.localeCompare(b.ts));
  const touched = new Set<string>();
  const ended = new Set<string>();
  const newOrMoved = new Set<string>();
  const now = Date.now();

  for (const e of sorted) {
    let ts = new Date(e.ts);
    if (Number.isNaN(ts.getTime())) continue;
    // A machine clock far in the future would distort reports; clamp it.
    if (ts.getTime() > now + 5 * 60_000) ts = new Date(now);

    const remote = e.git?.remote ?? null;
    const remoteNorm = normalizeRemote(remote);
    const isPrompt = e.event === "UserPromptSubmit";
    const isEnd = e.event === "SessionEnd";
    const isRestart = e.event === "SessionStart" || isPrompt;

    const [row] = await db<{ id: string; project_id: string | null; assignment: string; inserted: boolean }[]>`
      insert into sessions (user_id, machine_id, session_key, cwd, git_remote, git_remote_norm, git_branch, git_head_start,
        started_at, last_event_at, title, model, prompt_count, tool_count, ended_at, end_reason)
      values (${userId}, ${machineId}, ${e.session_id}, ${e.cwd ?? null}, ${remote}, ${remoteNorm}, ${e.git?.branch ?? null}, ${e.git?.head ?? null},
        ${ts}, ${ts}, ${isPrompt ? title(e.prompt) : null}, ${e.model ?? null}, ${isPrompt ? 1 : 0},
        ${e.event === "PostToolUse" ? 1 : 0}, ${isEnd ? ts : null}, ${isEnd ? (e.reason ?? null) : null})
      on conflict (machine_id, session_key) do update set
        cwd = coalesce(sessions.cwd, excluded.cwd),
        git_remote = coalesce(excluded.git_remote, sessions.git_remote),
        git_remote_norm = coalesce(excluded.git_remote_norm, sessions.git_remote_norm),
        git_branch = coalesce(excluded.git_branch, sessions.git_branch),
        git_head_start = coalesce(sessions.git_head_start, excluded.git_head_start),
        git_head_end = coalesce(${e.git?.head ?? null}, sessions.git_head_end),
        started_at = least(sessions.started_at, excluded.started_at),
        last_event_at = greatest(sessions.last_event_at, excluded.last_event_at),
        title = coalesce(sessions.title, excluded.title),
        model = coalesce(excluded.model, sessions.model),
        prompt_count = sessions.prompt_count + excluded.prompt_count,
        tool_count = sessions.tool_count + excluded.tool_count,
        ended_at = case
          when ${isEnd} then greatest(coalesce(sessions.ended_at, excluded.ended_at), excluded.ended_at)
          when ${isRestart} and sessions.ended_at is not null and excluded.last_event_at > sessions.ended_at then null
          else sessions.ended_at end,
        end_reason = case when ${isEnd} then excluded.end_reason
          when ${isRestart} and sessions.ended_at is not null and excluded.last_event_at > sessions.ended_at then null
          else sessions.end_reason end
      returning id, project_id, assignment, (xmax = 0) as inserted`;
    if (row.inserted)
      log.info("session started", { claudeSession: e.session_id, sessionId: row.id, event: e.event, source: e.source, model: e.model });
    if (isEnd) log.info("session ended", { claudeSession: e.session_id, sessionId: row.id, reason: e.reason });

    const data: Record<string, unknown> = {};
    if (e.source) data.source = e.source;
    if (e.reason) data.reason = e.reason;
    if (e.notification_type) data.notification_type = e.notification_type;
    if (isPrompt && e.prompt) data.prompt = e.prompt.slice(0, 500);
    if (e.agent_type) data.agent_type = e.agent_type;
    await db`insert into events (session_id, type, ts, tool_name, data)
      values (${row.id}, ${e.event}, ${ts}, ${e.tool_name ?? null}, ${Object.keys(data).length ? db.json(data as never) : null})`;

    touched.add(row.id);
    if (row.assignment === "none") newOrMoved.add(row.id);
    if (isEnd) ended.add(row.id);

    if (e.host?.hostname || e.host?.os) {
      await db`update machines set hostname = coalesce(${e.host?.hostname ?? null}, hostname), os = coalesce(${e.host?.os ?? null}, os)
        where id = ${machineId}`;
    }
  }

  if (newOrMoved.size) {
    const rules = userId ? await loadRules(userId) : [];
    const rows = await db<{ id: string; machine_id: string; cwd: string | null; git_remote_norm: string | null }[]>`
      select id, machine_id, cwd, git_remote_norm from sessions where id = any(${[...newOrMoved]}::uuid[]) and assignment <> 'manual'`;
    for (const s of rows) {
      const rule = matchRule(rules, { machineId: s.machine_id, cwd: s.cwd, gitRemoteNorm: s.git_remote_norm });
      if (rule) {
        await db`update sessions set project_id = ${rule.projectId}, assignment = 'auto' where id = ${s.id}`;
        log.info("session matched to a project", { sessionId: s.id, project_id: rule.projectId, rule: rule.kind });
      } else log.debug("session matched no project rule", { sessionId: s.id, has_remote: !!s.git_remote_norm });
    }
  }
  if (opts.queueEstimates !== false)
    for (const id of ended) {
      await maybeQueueTitle(id);
      await maybeQueueEstimate(id);
    }
  return { sessions: touched.size };
}

/** What the hook needs to know after each call. */
/** Only the hook's own events route calls this, so installer and import requests don't count. */
export async function recordHookVersion(machineId: string, version: string | null) {
  const [row] = await sql<{ previous: string | null; seen: boolean }[]>`
    with prev as (select hook_version, hook_version_at from machines where id = ${machineId})
    update machines set hook_version = ${version}, hook_version_at = now()
    where id = ${machineId} and (hook_version is distinct from ${version} or hook_version_at is null or hook_version_at < now() - interval '1 hour')
    returning (select hook_version from prev) as previous, (select hook_version_at is not null from prev) as seen`;
  if (row && (row.previous !== version || !row.seen))
    log.info("hook version changed", { from: row.seen ? (row.previous ?? "none") : "unknown", to: version ?? "none", outdated: hookOutdated(version) });
}

/** What the hook needs to tell the person when it is out of date (it prints this when a session starts). */
export function hookUpdateInfo(version: string | null, os: string | null) {
  if (!hookOutdated(version)) return null;
  const command = commandFor(updateCommands(appUrl()), os);
  return {
    current: version,
    latest: LATEST_HOOK_VERSION,
    command,
    message: `Agent Time Tracker: the hook on this computer is out of date (${version ?? "unknown version"}, latest ${LATEST_HOOK_VERSION}). Update it with: ${command}`,
  };
}

export async function hookConfig(machineId: string, userId: string | null, version: string | null = LATEST_HOOK_VERSION) {
  const [mc] = await sql<{ os: string | null }[]>`select os from machines where id = ${machineId}`;
  const settings = await getSettings(userId);
  const pendingTitles =
    settings.estimateMode === "local"
      ? (
          await sql<{ session_key: string }[]>`
            select session_key from sessions
            where machine_id = ${machineId} and title_source <> 'manual'
              and (title_status = 'pending' or (title_status = 'running' and title_updated_at < now() - interval '30 minutes'))
            order by ended_at desc nulls last limit 10`
        ).map((r) => r.session_key)
      : [];
  const pending =
    settings.estimateMode === "local"
      ? (
          await sql<{ session_key: string }[]>`
            select s.session_key from estimates e join sessions s on s.id = e.session_id
            where s.machine_id = ${machineId} and e.source = 'local' and e.edited = false
              and (e.status = 'pending' or (e.status = 'running' and e.updated_at < now() - interval '30 minutes'))
            order by s.ended_at desc limit 5`
        ).map((r) => r.session_key)
      : [];
  return {
    uploadTranscripts: settings.uploadTranscripts,
    trackTokens: settings.trackTokens,
    estimateMode: settings.estimateMode,
    localModel: settings.localClaudeModel || null,
    pendingEstimates: pending,
    pendingTitles,
    hookUpdate: hookUpdateInfo(version, mc?.os ?? null),
  };
}

export async function sessionForKey(machineId: string, key: string) {
  const [row] = await sql<{ id: string }[]>`select id from sessions where machine_id = ${machineId} and session_key = ${key}`;
  return row?.id ?? null;
}

/** Close sessions that went quiet without a SessionEnd (terminal closed, machine slept). */
export async function sweepStaleSessions() {
  // Each owner has their own "close after" setting.
  const owners = await sql<{ user_id: string | null }[]>`select distinct user_id from sessions where ended_at is null`;
  let closed = 0;
  for (const { user_id } of owners) {
    const settings = await getSettings(user_id);
    const rows = await sql<{ id: string; session_key: string; machine_id: string }[]>`
      update sessions set ended_at = last_event_at, end_reason = 'inactive'
      where ended_at is null and user_id is not distinct from ${user_id}
        and last_event_at < now() - make_interval(mins => ${settings.staleAfterMinutes})
      returning id, session_key, machine_id`;
    for (const r of rows) {
      log.info("session closed after going quiet", { userId: user_id, machineId: r.machine_id, claudeSession: r.session_key, sessionId: r.id, after_minutes: settings.staleAfterMinutes });
      await maybeQueueTitle(r.id);
      await maybeQueueEstimate(r.id);
    }
    closed += rows.length;
  }
  return closed;
}
