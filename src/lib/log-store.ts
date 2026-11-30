/** Keeps log lines in Postgres for the Logs page, and reads them back. */
import { sql } from "./db";
import { LEVELS, newRequestId, setDbSink, type LogEntry, type LogLevel } from "./log";

const BATCH = 100;
const FLUSH_MS = 2000;
const MAX_BUFFER = 5000;

// Shared by every copy of this module Next.js loads, so any of them can flush what another buffered.
type State = { buffer: LogEntry[]; timer: ReturnType<typeof setTimeout> | null; flushing: Promise<void> | null; lastFailure: number };
const st: State = ((globalThis as unknown as { __attLogBuf?: State }).__attLogBuf ??= { buffer: [], timer: null, flushing: null, lastFailure: 0 });

export function retentionDays() {
  const n = Number(process.env.LOG_RETENTION_DAYS ?? 14);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 14;
}

/** Start keeping log lines in the database. Called once the schema is in place. */
export function startLogStore() {
  if (retentionDays() === 0) return;
  setDbSink((e) => {
    if (st.buffer.length >= MAX_BUFFER) st.buffer.shift();
    st.buffer.push(e);
    if (st.buffer.length >= BATCH) void flushLogs();
    else if (!st.timer) {
      st.timer = setTimeout(() => void flushLogs(), FLUSH_MS);
      st.timer.unref?.();
    }
  });
}

export function stopLogStore() {
  setDbSink(null);
}

export async function flushLogs(): Promise<void> {
  if (st.timer) {
    clearTimeout(st.timer);
    st.timer = null;
  }
  if (st.flushing) await st.flushing;
  if (!st.buffer.length) return;
  const batch = st.buffer;
  st.buffer = [];
  st.flushing = (async () => {
    try {
      const rows = batch.map((e) => ({
        ts: e.ts,
        level: e.level,
        msg: e.msg,
        user_id: e.user_id ?? null,
        machine_id: e.machine_id ?? null,
        machine: e.machine ?? null,
        claude_session: e.claude_session ?? null,
        session_id: e.session_id ?? null,
        request_id: e.request_id ?? null,
        route: e.route ?? null,
        data: e.data ? sql.json(e.data as never) : null,
      }));
      await sql`insert into app_logs ${sql(rows, "ts", "level", "msg", "user_id", "machine_id", "machine", "claude_session", "session_id", "request_id", "route", "data")}`;
    } catch (err) {
      // Never log this through the logger (it would loop). Say so at most once a minute.
      if (Date.now() - st.lastFailure > 60_000) {
        st.lastFailure = Date.now();
        process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "warn", msg: "could not store log lines", dropped: batch.length, error: String((err as Error)?.message ?? err).slice(0, 200) }) + "\n");
      }
    } finally {
      st.flushing = null;
    }
  })();
  await st.flushing;
}

export async function pruneLogs() {
  const days = retentionDays();
  const rows = await sql`delete from app_logs where ts < now() - make_interval(days => ${days}) returning 1`;
  return rows.length;
}

// ---------- reading ----------

/** The first person to sign in runs the server: they see everyone's lines and the server's own. */
export async function isLogAdmin(uid: string) {
  const [first] = await sql<{ id: string }[]>`select id from users order by created_at, id limit 1`;
  return first?.id === uid;
}

export const RANGES = { "1h": 1, "24h": 24, "7d": 24 * 7, all: null } as const;
export type Range = keyof typeof RANGES;

export type LogQuery = {
  level?: LogLevel;
  q?: string;
  session?: string;
  request?: string;
  user?: string;
  machine?: string;
  range?: Range;
  before?: number;
  limit?: number;
};

export type LogRow = {
  id: number;
  ts: Date;
  level: LogLevel;
  msg: string;
  user_id: string | null;
  user_name: string | null;
  machine_id: string | null;
  machine: string | null;
  claude_session: string | null;
  session_id: string | null;
  session_title: string | null;
  request_id: string | null;
  route: string | null;
  data: Record<string, unknown> | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lines the viewer may see, newest first. An admin sees everything and may filter by user ("system" for lines
 * with no user); anyone else sees only lines about themselves.
 */
export async function queryLogs(viewer: { uid: string; admin: boolean }, f: LogQuery) {
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
  const levels = f.level ? LEVELS.slice(LEVELS.indexOf(f.level)) : LEVELS;
  const hours = f.range ? RANGES[f.range] : RANGES["24h"];
  const conds = [sql`l.level = any(${levels})`];
  if (!viewer.admin) conds.push(sql`l.user_id = ${viewer.uid}`);
  else if (f.user === "system") conds.push(sql`l.user_id is null`);
  else if (f.user && UUID.test(f.user)) conds.push(sql`l.user_id = ${f.user}`);
  if (hours != null) conds.push(sql`l.ts > now() - make_interval(hours => ${hours})`);
  if (f.session) {
    const s = f.session.trim();
    conds.push(UUID.test(s) ? sql`(l.session_id = ${s} or l.claude_session = ${s})` : sql`l.claude_session like ${s.replace(/[\\%_]/g, "\\$&") + "%"}`);
  }
  if (f.request) conds.push(sql`l.request_id = ${f.request.trim()}`);
  if (f.machine && UUID.test(f.machine)) conds.push(sql`l.machine_id = ${f.machine}`);
  if (f.q?.trim()) {
    const like = `%${f.q.trim().replace(/[\\%_]/g, "\\$&")}%`;
    conds.push(sql`(l.msg ilike ${like} or l.route ilike ${like} or l.machine ilike ${like} or l.data::text ilike ${like})`);
  }
  if (f.before) conds.push(sql`l.id < ${f.before}`);
  const where = conds.reduce((a, c) => sql`${a} and ${c}`);
  const rows = await sql<LogRow[]>`
    select l.id::int as id, l.ts, l.level, l.msg, l.user_id, coalesce(u.name, u.email) as user_name, l.machine_id, l.machine,
      l.claude_session, l.session_id, s.title as session_title, l.request_id, l.route, l.data
    from app_logs l
    left join users u on u.id = l.user_id
    left join sessions s on s.id = l.session_id and s.user_id = ${viewer.uid}
    where ${where}
    order by l.id desc
    limit ${limit + 1}`;
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/** People and computers that appear in the viewer's logs, for the filter menus. */
export async function logFacets(viewer: { uid: string; admin: boolean }) {
  const users = viewer.admin
    ? await sql<{ id: string; name: string }[]>`select id, coalesce(name, email, 'Unnamed user') as name from users order by lower(coalesce(name, email, ''))`
    : [];
  const machines = await sql<{ id: string; name: string }[]>`
    select id, name from machines where ${viewer.admin ? sql`true` : sql`user_id = ${viewer.uid}`} order by lower(name)`;
  return { users, machines };
}

/** Log context for background work about one session (it runs outside the request that queued it). */
export async function sessionLogContext(sessionId: string) {
  const [s] = await sql<{ user_id: string | null; machine_id: string; machine: string; session_key: string }[]>`
    select s.user_id, s.machine_id, m.name as machine, s.session_key from sessions s join machines m on m.id = s.machine_id where s.id = ${sessionId}`;
  return {
    requestId: newRequestId(),
    sessionId,
    userId: s?.user_id ?? null,
    machineId: s?.machine_id ?? null,
    machineName: s?.machine ?? null,
    claudeSession: s?.session_key ?? null,
  };
}
