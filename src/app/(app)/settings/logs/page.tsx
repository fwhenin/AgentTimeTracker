import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { one, type SP } from "@/lib/filters";
import { getSettings } from "@/lib/settings";
import { LEVELS, minLevel, type LogLevel } from "@/lib/log";
import { RANGES, flushLogs, isLogAdmin, logFacets, queryLogs, retentionDays, type LogRow, type Range } from "@/lib/log-store";
import { ensureMigrated } from "@/lib/migrate";

export const dynamic = "force-dynamic";
export const metadata = { title: "Logs" };

const RANGE_LABEL: Record<Range, string> = { "1h": "Hour", "24h": "Day", "7d": "Week", all: "All" };
const LEVEL_LABEL: Record<LogLevel, string> = { debug: "Debug and up", info: "Info and up", warn: "Warnings and errors", error: "Errors only" };
const LEVEL_BADGE: Record<LogLevel, string> = { debug: "neutral", info: "green", warn: "", error: "red" };

export default async function Logs({ searchParams }: { searchParams: Promise<SP> }) {
  await ensureMigrated();
  const sp = await searchParams;
  const user = await requireUser();
  const admin = await isLogAdmin(user.uid);
  const tz = (await getSettings(user.uid)).timezone;
  await flushLogs().catch(() => {});

  const range = (Object.keys(RANGES) as Range[]).includes(one(sp.range) as Range) ? (one(sp.range) as Range) : "24h";
  const level = (LEVELS as string[]).includes(one(sp.level) ?? "") ? (one(sp.level) as LogLevel) : "info";
  const f = {
    range,
    level,
    q: one(sp.q) ?? "",
    session: one(sp.session) ?? "",
    request: one(sp.request) ?? "",
    user: admin ? (one(sp.user) ?? "") : "",
    machine: one(sp.machine) ?? "",
    before: Number(one(sp.before)) || undefined,
  };
  const viewer = { uid: user.uid, admin };
  const [{ rows, more }, facets] = await Promise.all([queryLogs(viewer, f), logFacets(viewer)]);

  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const cur: Record<string, string | undefined> = { ...f, before: undefined, range: f.range === "24h" ? undefined : f.range, level: f.level === "info" ? undefined : f.level };
    for (const [k, v] of Object.entries({ ...cur, ...patch })) if (v) p.set(k, String(v));
    const s = p.toString();
    return `/settings/logs${s ? `?${s}` : ""}`;
  };
  const filtered = !!(f.q || f.session || f.request || f.user || f.machine);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
  const stored = retentionDays();

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link href="/settings">Settings</Link> / Logs
          </div>
          <h1>Server logs</h1>
          <p className="lede">
            What the server did and why, tagged with the computer and Claude Code session it was about. Logs keep ids and counts only:
            never prompts, transcripts or keys.
            {admin ? " You run this server, so you see everyone’s lines and the server’s own." : " You see the lines about your own computers and sessions."}
          </p>
        </div>
        <div className="seg">
          {(Object.keys(RANGES) as Range[]).map((k) => (
            <Link key={k} href={qs({ range: k === "24h" ? undefined : k })} aria-current={range === k ? "true" : undefined}>
              {RANGE_LABEL[k]}
            </Link>
          ))}
        </div>
      </div>

      <form className="card card-pad form-grid" method="get" style={{ marginBottom: 20 }}>
        {range !== "24h" && <input type="hidden" name="range" value={range} />}
        <label className="field">
          <span>Search</span>
          <input type="search" name="q" defaultValue={f.q} placeholder="Message or detail" />
        </label>
        <label className="field">
          <span>Claude session id</span>
          <input type="search" name="session" defaultValue={f.session} placeholder="Paste it, or its start" className="mono" />
        </label>
        <label className="field">
          <span>Level</span>
          <select name="level" defaultValue={level}>
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {LEVEL_LABEL[l]}
              </option>
            ))}
          </select>
        </label>
        {admin && (
          <label className="field">
            <span>User</span>
            <select name="user" defaultValue={f.user}>
              <option value="">Everyone</option>
              <option value="system">Server only (no user)</option>
              {facets.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Computer</span>
          <select name="machine" defaultValue={f.machine}>
            <option value="">All computers</option>
            {facets.machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {f.request && <input type="hidden" name="request" value={f.request} />}
        <div className="row">
          {filtered && (
            <Link className="btn ghost" href={qs({ q: undefined, session: undefined, request: undefined, user: undefined, machine: undefined })}>
              Clear
            </Link>
          )}
          <button className="btn primary" type="submit">
            Filter
          </button>
        </div>
      </form>

      {f.request && (
        <p className="small muted" style={{ margin: "-6px 0 14px" }}>
          Showing one request: <code className="mono">{f.request}</code>.{" "}
          <Link href={qs({ request: undefined })}>Show all</Link>
        </p>
      )}

      <div className="card">
        {rows.length === 0 ? (
          <div className="empty">
            <h3>No log lines match</h3>
            {filtered ? "Try a longer range or clear the filters." : "Lines appear here as computers send events and the server works on them."}
          </div>
        ) : (
          <ol className="log-list">
            {rows.map((r) => (
              <LogLine key={r.id} r={r} time={time.format(r.ts)} admin={admin} uid={user.uid} qs={qs} />
            ))}
          </ol>
        )}
        {more && (
          <div className="card-pad" style={{ borderTop: "1px solid var(--rule)" }}>
            <Link className="btn" href={qs({ before: String(rows[rows.length - 1].id) })}>
              Older lines
            </Link>
          </div>
        )}
      </div>

      <p className="small muted" style={{ marginTop: 16 }}>
        The server writes the same lines as JSON to its output, so <code className="mono">docker compose logs app</code> shows them too.
        It is logging at <strong>{minLevel()}</strong> level (set <code className="mono">LOG_LEVEL</code> to <code className="mono">debug</code> for more) and
        {stored > 0 ? ` keeps ${stored} days here (LOG_RETENTION_DAYS).` : " keeps nothing here because LOG_RETENTION_DAYS is 0."}
      </p>
    </>
  );
}

function LogLine({ r, time, admin, uid, qs }: { r: LogRow; time: string; admin: boolean; uid: string; qs: (p: Record<string, string | undefined>) => string }) {
  const data = r.data && Object.keys(r.data).length ? r.data : null;
  return (
    <li className={`log-line lv-${r.level}`}>
      <div className="log-head">
        <time className="mono tiny muted" dateTime={new Date(r.ts).toISOString()}>
          {time}
        </time>
        <span className={`badge ${LEVEL_BADGE[r.level]}`}>{r.level}</span>
        <span className="log-msg">{r.msg}</span>
      </div>
      <div className="log-meta">
        {admin && (
          <Link className="chip" href={qs({ user: r.user_id ?? "system" })} title="Only this user">
            {r.user_id ? (r.user_name ?? "Unnamed user") : "Server"}
          </Link>
        )}
        {r.machine && r.machine_id && (
          <Link className="chip" href={qs({ machine: r.machine_id })} title="Only this computer">
            {r.machine}
          </Link>
        )}
        {r.claude_session && (
          <Link className="chip mono" href={qs({ session: r.claude_session })} title={`Only Claude session ${r.claude_session}`}>
            {r.claude_session.slice(0, 8)}
          </Link>
        )}
        {r.session_id && r.user_id === uid && (
          <Link className="log-link small" href={`/sessions/${r.session_id}`}>
            {r.session_title ? `Session: ${r.session_title}` : "Open session"}
          </Link>
        )}
        {r.route && <span className="tiny muted mono">{r.route}</span>}
        {r.request_id && (
          <Link className="tiny muted mono" href={qs({ request: r.request_id })} title="Every line from this request">
            #{r.request_id}
          </Link>
        )}
      </div>
      {data && (
        <details className="log-data">
          <summary className="tiny muted">Details</summary>
          <pre className="mono">{JSON.stringify(data, null, 2)}</pre>
        </details>
      )}
    </li>
  );
}
