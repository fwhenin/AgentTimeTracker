import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { ProjectChip } from "@/components/charts";
import { list, one, type SP } from "@/lib/filters";
import { fmtDate, fmtTime, hm, shortPath, tok, tokFull } from "@/lib/format";
import { lookups } from "@/lib/lookups";
import { querySessions, timelinesFor } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { HOUR, dayKey, dayStart } from "@/lib/time";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sessions" };

const RANGES: Record<string, { label: string; days: number }> = {
  "7d": { label: "7 days", days: 7 },
  "30d": { label: "30 days", days: 30 },
  "90d": { label: "90 days", days: 90 },
};

export default async function Sessions({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tokensOn = settings.trackTokens;
  const costOn = tokensOn && settings.showCost;
  const tz = settings.timezone;
  const range = RANGES[one(sp.range) ?? ""] ? (one(sp.range) as string) : "30d";
  const to = Date.now() + HOUR;
  const from = dayStart(dayKey(Date.now() - (RANGES[range].days - 1) * 24 * HOUR, tz), tz);
  const projectIds = list(sp.project);
  const tagIds = list(sp.tag);
  const machineIds = list(sp.machine);
  const q = one(sp.q) ?? "";
  const showExcluded = one(sp.excluded) === "1";
  const { projects, tags, machines } = await lookups(uid);
  const sessions = (await querySessions({ userId: uid,  from, to, projectIds, tagIds, machineIds, search: q, includeExcluded: showExcluded })).slice(0, 300);
  const tls = await timelinesFor(uid, sessions);

  const qs = (patch: Record<string, string>) => {
    const p = new URLSearchParams();
    p.set("range", range);
    if (projectIds[0]) p.set("project", projectIds[0]);
    if (tagIds[0]) p.set("tag", tagIds[0]);
    if (machineIds[0]) p.set("machine", machineIds[0]);
    if (q) p.set("q", q);
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    return `/sessions?${p}`;
  };

  // group by local day
  const groups = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const k = dayKey(s.started_at.getTime(), tz);
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Sessions <HelpButton /></div>
          <h1>Every agent session</h1>
          <p className="lede">Open a session to see its timeline, assign it to a project, or review the developer-time estimate.</p>
        </div>
        <div className="seg">
          {Object.entries(RANGES).map(([k, r]) => (
            <Link key={k} href={qs({ range: k })} aria-current={range === k ? "true" : undefined}>
              {r.label}
            </Link>
          ))}
        </div>
      </div>

      <form className="card card-pad form-grid" method="get" style={{ marginBottom: 20 }}>
        <input type="hidden" name="range" value={range} />
        <label className="field">
          <span>Search</span>
          <input type="search" name="q" defaultValue={q} placeholder="Prompt, folder or repo" />
        </label>
        <label className="field">
          <span>Project</span>
          <select name="project" defaultValue={projectIds[0] ?? ""}>
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Tag</span>
          <select name="tag" defaultValue={tagIds[0] ?? ""}>
            <option value="">All tags</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Machine</span>
          <select name="machine" defaultValue={machineIds[0] ?? ""}>
            <option value="">All machines</option>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <label className="check small">
            <input type="checkbox" name="excluded" value="1" defaultChecked={showExcluded} /> Show excluded
          </label>
          <button className="btn primary" type="submit">
            Filter
          </button>
        </div>
      </form>

      <div className="card">
        {sessions.length === 0 ? (
          <div className="empty">
            <h3>No sessions match</h3>
            Try a longer range or clear the filters.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Project</th>
                  <th className="r">Attended</th>
                  <th className="r">Agent</th>
                  <th className="r">Dev-equiv.</th>
                  {tokensOn && <th className="r">Tokens</th>}
                </tr>
              </thead>
              {[...groups.entries()].map(([day, list]) => (
                <tbody key={day}>
                  <tr className="group-row">
                    <td colSpan={tokensOn ? 6 : 5}>{fmtDate(dayStart(day, tz) + HOUR * 12, tz, { weekday: "long", month: "long", day: "numeric" })}</td>
                  </tr>
                  {list.map((s) => {
                    const tl = tls.get(s.id);
                    return (
                      <tr key={s.id} style={s.excluded ? { opacity: 0.55 } : undefined}>
                        <td style={{ maxWidth: 460 }}>
                          <Link className="row-link" href={`/sessions/${s.id}`}>
                            <div className="title truncate">{s.title || <span className="muted">No prompt recorded</span>}</div>
                            <div className="sub truncate">
                              {fmtTime(s.started_at, tz)} · {s.machine_name} · {shortPath(s.cwd)}
                              {tl?.live && (
                                <>
                                  {" "}
                                  · <span className="live">running</span>
                                </>
                              )}
                              {s.excluded && " · excluded"}
                            </div>
                          </Link>
                        </td>
                        <td>
                          <ProjectChip name={s.project_name} color={s.project_color} />
                        </td>
                        <td className="r">{hm(tl?.attendedMs ?? 0)}</td>
                        <td className="r">{hm(tl?.activeMs ?? 0)}</td>
                        <td className="r">
                          {s.est_hours != null ? (
                            <>
                              {Number(s.est_hours).toFixed(2)} h{s.est_edited && <span className="muted tiny"> edited</span>}
                            </>
                          ) : (
                            <span className="muted small">{s.est_status === "error" ? "failed" : s.est_status ?? "—"}</span>
                          )}
                        </td>
                        {tokensOn && (
                          <td className="r">
                            {s.tok_in + s.tok_out > 0 ? (
                              <span title={`${tokFull(s.tok_in)} read (input and cache), ${tokFull(s.tok_out)} output`}>{tok(s.tok_in + s.tok_out)}</span>
                            ) : (
                              <span className="muted">–</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </div>
    </>
  );
}
