import { sql } from "./db";
import { ensureMigrated } from "./migrate";
import { getSettings, priceTable } from "./settings";
import { addUsage, emptyTokens, loadUsage, sumTokens, type TokenTotals, type UsageRow } from "./usage";
import { MINUTE, clip, computeTimeline, dayKey, nextDayStart, total, union, type Interval } from "./time";

export type SessionRow = {
  id: string;
  session_key: string;
  machine_id: string;
  machine_name: string;
  cwd: string | null;
  git_remote_norm: string | null;
  git_branch: string | null;
  project_id: string | null;
  project_name: string | null;
  project_color: string | null;
  idle_cutoff_minutes: number | null;
  assignment: string;
  started_at: Date;
  last_event_at: Date;
  ended_at: Date | null;
  end_reason: string | null;
  title: string | null;
  prompt_count: number;
  tool_count: number;
  excluded: boolean;
  est_hours: number | null;
  est_status: string | null;
  est_source: string | null;
  est_edited: boolean | null;
  /** The whole session's tokens (not limited to a date range): everything read, and output. */
  tok_in: number;
  tok_out: number;
};

export type Filter = {
  /** The tenant. Every query is limited to this user's sessions. */
  userId: string;
  from: number;
  to: number;
  projectIds?: string[];
  /** With projectIds: also keep sessions that have no project. Alone: only those. */
  orUnassigned?: boolean;
  tagIds?: string[];
  machineIds?: string[];
  unassigned?: boolean;
  assignedOnly?: boolean;
  includeExcluded?: boolean;
  search?: string;
};

export async function querySessions(f: Filter): Promise<SessionRow[]> {
  await ensureMigrated();
  const projectIds = f.projectIds?.length ? f.projectIds : null;
  const tagIds = f.tagIds?.length ? f.tagIds : null;
  const machineIds = f.machineIds?.length ? f.machineIds : null;
  const search = f.search?.trim() ? `%${f.search.trim()}%` : null;
  return sql<SessionRow[]>`
    select s.id, s.session_key, s.machine_id, m.name as machine_name, s.cwd, s.git_remote_norm, s.git_branch,
      s.project_id, p.name as project_name, p.color as project_color, p.idle_cutoff_minutes, s.assignment,
      s.started_at, s.last_event_at, s.ended_at, s.end_reason, s.title, s.prompt_count, s.tool_count, s.excluded,
      e.hours as est_hours, e.status as est_status, e.source as est_source, e.edited as est_edited,
      coalesce(u.tok_in, 0) as tok_in, coalesce(u.tok_out, 0) as tok_out
    from sessions s
    join machines m on m.id = s.machine_id
    left join projects p on p.id = s.project_id
    left join estimates e on e.session_id = s.id
    left join lateral (
      select sum(input_tokens + cache_write_5m_tokens + cache_write_1h_tokens + cache_read_tokens)::float8 as tok_in,
        sum(output_tokens)::float8 as tok_out
      from token_usage where session_id = s.id
    ) u on true
    where s.user_id = ${f.userId} and s.started_at < ${new Date(f.to)} and s.last_event_at >= ${new Date(f.from)}
      ${f.includeExcluded ? sql`` : sql`and s.excluded = false`}
      ${f.unassigned ? sql`and s.project_id is null` : sql``}
      ${f.assignedOnly ? sql`and s.project_id is not null` : sql``}
      ${
        projectIds || f.orUnassigned
          ? sql`and (s.project_id = any(${projectIds ?? []}::uuid[]) ${f.orUnassigned ? sql`or s.project_id is null` : sql``})`
          : sql``
      }
      ${machineIds ? sql`and s.machine_id = any(${machineIds}::uuid[])` : sql``}
      ${tagIds ? sql`and s.project_id in (select project_id from project_tags where tag_id = any(${tagIds}::uuid[]))` : sql``}
      ${search ? sql`and (s.title ilike ${search} or s.cwd ilike ${search} or s.git_remote_norm ilike ${search})` : sql``}
    order by s.started_at desc`;
}

export type Timeline = {
  sessionId: string;
  active: Interval[];
  attended: Interval[];
  activeMs: number;
  attendedMs: number;
  live: boolean;
};

type EvRow = { session_id: string; type: string; ts: Date; notification_type: string | null; tool_name: string | null };

async function loadEvents(ids: string[]) {
  const byId = new Map<string, EvRow[]>();
  if (!ids.length) return byId;
  const rows = await sql<EvRow[]>`
    select session_id, type, ts, data->>'notification_type' as notification_type, tool_name
    from events where session_id = any(${ids}::uuid[]) order by ts`;
  for (const r of rows) {
    const list = byId.get(r.session_id) ?? [];
    list.push(r);
    byId.set(r.session_id, list);
  }
  return byId;
}

export async function timelinesFor(
  userId: string,
  sessions: Pick<SessionRow, "id" | "idle_cutoff_minutes" | "ended_at">[],
): Promise<Map<string, Timeline>> {
  const settings = await getSettings(userId);
  const events = await loadEvents(sessions.map((s) => s.id));
  const now = Date.now();
  const out = new Map<string, Timeline>();
  for (const s of sessions) {
    const cutoff = (s.idle_cutoff_minutes ?? settings.idleCutoffMinutes) * MINUTE;
    const ev = (events.get(s.id) ?? []).map((e) => ({ ts: e.ts.getTime(), type: e.type, notificationType: e.notification_type, tool: e.tool_name }));
    const tl = computeTimeline(ev, { idleCutoffMs: cutoff, now, ended: !!s.ended_at });
    const last = ev.length ? ev[ev.length - 1].ts : 0;
    out.set(s.id, {
      sessionId: s.id,
      ...tl,
      activeMs: total(tl.active),
      attendedMs: total(tl.attended),
      live: !s.ended_at && now - last <= cutoff,
    });
  }
  return out;
}

export async function loadSessionTimelines(userId: string, ids: string[]): Promise<Timeline[]> {
  if (!ids.length) return [];
  const rows = await sql<{ id: string; idle_cutoff_minutes: number | null; ended_at: Date | null }[]>`
    select s.id, p.idle_cutoff_minutes, s.ended_at from sessions s left join projects p on p.id = s.project_id
    where s.id = any(${ids}::uuid[]) and s.user_id = ${userId}`;
  const map = await timelinesFor(userId, rows);
  return ids.map((id) => map.get(id)).filter(Boolean) as Timeline[];
}

// ---------- aggregation ----------

export type Measures = {
  /** Wall clock at the desk, merged across overlapping sessions. */
  attendedMs: number;
  /** Agent working time, summed across sessions (parallel agents add up). */
  agentMs: number;
  /** Agent working time with overlaps merged (how long at least one agent was running). */
  agentMergedMs: number;
  /** Developer-equivalent hours from estimates, spread across days by active time. */
  devHours: number;
  /** Sessions in the estimate total that have no estimate yet. */
  unestimated: number;
  sessions: number;
  /** Tokens of the replies that fall inside the range, with the estimated API cost. */
  tokens: TokenTotals;
};

export type Group = Measures & {
  key: string;
  day?: string;
  projectId?: string | null;
  projectName?: string;
  projectColor?: string | null;
};

export type Report = {
  rows: Group[];
  totals: Measures;
  /** Attended time if each project's attended time were added up (double counts overlap). */
  attendedSummedByProjectMs: number;
  timezone: string;
};

export type GroupBy = "day" | "project" | "project-day" | "session";

type Piece = {
  session: SessionRow;
  active: Interval[];
  attended: Interval[];
  /** Share of the session's estimate that lands in this piece. */
  devHours: number;
  day?: string;
};

function emptyMeasures(): Measures {
  return { attendedMs: 0, agentMs: 0, agentMergedMs: 0, devHours: 0, unestimated: 0, sessions: 0, tokens: emptyTokens() };
}

function measure(pieces: Piece[]): Measures {
  const m = emptyMeasures();
  const att: Interval[] = [];
  const act: Interval[] = [];
  const seen = new Set<string>();
  for (const p of pieces) {
    att.push(...p.attended);
    act.push(...p.active);
    m.agentMs += total(p.active);
    m.devHours += p.devHours;
    if (!seen.has(p.session.id)) {
      seen.add(p.session.id);
      if (p.session.est_hours == null) m.unestimated++;
    }
  }
  m.sessions = seen.size;
  m.attendedMs = total(union(att));
  m.agentMergedMs = total(union(act));
  return m;
}

function splitByDay(intervals: Interval[], tz: string): Map<string, Interval[]> {
  const out = new Map<string, Interval[]>();
  for (const [a, b] of intervals) {
    let x = a;
    while (x < b) {
      const y = Math.min(nextDayStart(x, tz), b);
      const k = dayKey(x, tz);
      const list = out.get(k) ?? [];
      list.push([x, y]);
      out.set(k, list);
      x = y;
    }
  }
  return out;
}

export type Prepared = { sessions: SessionRow[]; timelines: Map<string, Timeline>; usage?: UsageRow[] };

export async function buildReport(
  f: Filter,
  groupBy: GroupBy,
  pre?: Prepared,
): Promise<Report & { sessions: SessionRow[]; timelines: Map<string, Timeline>; usage: UsageRow[] }> {
  const settings = await getSettings(f.userId);
  const tz = settings.timezone;
  const prices = priceTable(settings);
  const sessions = pre?.sessions ?? (await querySessions(f));
  const timelines = pre?.timelines ?? (await timelinesFor(f.userId, sessions));
  // Usage loaded for a wider range (the reports page loads once and cross-filters) is cut
  // to this filter's days, which line up with its from/to.
  const ids = new Set(sessions.map((s) => s.id));
  const firstDay = dayKey(f.from, tz);
  const lastDay = dayKey(f.to - 1, tz);
  const usage = (!settings.trackTokens ? [] : (pre?.usage ?? (await loadUsage(f.userId, [...ids], f.from, f.to, tz)))).filter(
    (u) => ids.has(u.sessionId) && u.day >= firstDay && u.day <= lastDay,
  );

  const pieces: Piece[] = [];
  for (const s of sessions) {
    const tl = timelines.get(s.id);
    if (!tl) continue;
    const active = clip(tl.active, f.from, f.to);
    const attended = clip(tl.attended, f.from, f.to);
    // no time inside the range (a day filter, or a session with a single event): leave it out
    if (!active.length && !attended.length) continue;
    const est = s.est_hours ?? 0;
    const inRangeShare = tl.activeMs > 0 ? total(active) / tl.activeMs : tl.attendedMs > 0 ? total(attended) / tl.attendedMs : 1;
    if (groupBy === "day" || groupBy === "project-day") {
      const actByDay = splitByDay(active, tz);
      const attByDay = splitByDay(attended, tz);
      const days = new Set([...actByDay.keys(), ...attByDay.keys()]);
      const activeTotal = total(active);
      const attendedTotal = total(attended);
      for (const day of days) {
        const a = actByDay.get(day) ?? [];
        const t = attByDay.get(day) ?? [];
        const share = activeTotal > 0 ? total(a) / activeTotal : attendedTotal > 0 ? total(t) / attendedTotal : 0;
        pieces.push({ session: s, active: a, attended: t, devHours: est * inRangeShare * share, day });
      }
    } else {
      pieces.push({ session: s, active, attended, devHours: est * inRangeShare });
    }
  }

  const groups = new Map<string, Piece[]>();
  const keyOf = (p: Piece) => {
    const proj = p.session.project_id ?? "unassigned";
    if (groupBy === "day") return p.day as string;
    if (groupBy === "project") return proj;
    if (groupBy === "session") return p.session.id;
    return `${p.day}|${proj}`;
  };
  for (const p of pieces) {
    const k = keyOf(p);
    const list = groups.get(k) ?? [];
    list.push(p);
    groups.set(k, list);
  }

  const rows: Group[] = [];
  const rowByKey = new Map<string, Group>();
  for (const [key, list] of groups) {
    const s = list[0].session;
    const g: Group = {
      key,
      day: list[0].day,
      projectId: s.project_id,
      projectName: s.project_name ?? "Unassigned",
      projectColor: s.project_color,
      ...measure(list),
    };
    rows.push(g);
    rowByKey.set(key, g);
  }

  // tokens go to the day each reply was written
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const totalTokens = emptyTokens();
  for (const u of usage) {
    const s = byId.get(u.sessionId) as SessionRow;
    const proj = s.project_id ?? "unassigned";
    const key = groupBy === "day" ? u.day : groupBy === "project" ? proj : groupBy === "session" ? s.id : `${u.day}|${proj}`;
    let g = rowByKey.get(key);
    if (!g) {
      // replies on a day the session had no tracked time (rare: the reply ended right at midnight)
      g = {
        key,
        day: groupBy === "day" || groupBy === "project-day" ? u.day : undefined,
        projectId: s.project_id,
        projectName: s.project_name ?? "Unassigned",
        projectColor: s.project_color,
        ...emptyMeasures(),
      };
      rows.push(g);
      rowByKey.set(key, g);
    }
    addUsage(g.tokens, u, prices);
    addUsage(totalTokens, u, prices);
  }
  rows.sort((a, b) => {
    if (groupBy === "day") return (a.day as string).localeCompare(b.day as string);
    if (groupBy === "project-day")
      return (a.day as string).localeCompare(b.day as string) || (a.projectName ?? "").localeCompare(b.projectName ?? "");
    return b.attendedMs - a.attendedMs;
  });

  // per-project attended, summed: shows how much overlap between projects there was
  const byProject = new Map<string, Interval[]>();
  for (const p of pieces) {
    const k = p.session.project_id ?? "unassigned";
    byProject.set(k, [...(byProject.get(k) ?? []), ...p.attended]);
  }
  let attendedSummedByProjectMs = 0;
  for (const v of byProject.values()) attendedSummedByProjectMs += total(union(v));

  const totals = measure(pieces);
  sumTokens(totals.tokens, totalTokens);
  return { rows, totals, attendedSummedByProjectMs, timezone: tz, sessions, timelines, usage };
}
