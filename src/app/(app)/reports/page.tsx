import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { deletePresetAction, savePresetAction } from "@/app/actions";
import { ProjectChip } from "@/components/charts";
import { Icon } from "@/components/icons";
import { sql } from "@/lib/db";
import { currentMonth, parseReportParams, reportFilter, reportQuery, type Measure, type SP } from "@/lib/filters";
import { fmtDayKey, fmtMonth, hm, hours, ratio } from "@/lib/format";
import { lookups } from "@/lib/lookups";
import { buildReport, type Group } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { monthRange } from "@/lib/time";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

const MEASURE_LABEL: Record<Measure, string> = { attended: "Attended", agent: "Agent time", dev: "Developer-equivalent" };

function shift(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

function Cells({ r, measures }: { r: Pick<Group, "attendedMs" | "agentMs" | "devHours">; measures: Measure[] }) {
  return (
    <>
      {measures.includes("attended") && <td className="r">{hours(r.attendedMs)}</td>}
      {measures.includes("agent") && <td className="r">{hours(r.agentMs)}</td>}
      {measures.includes("agent") && measures.includes("attended") && <td className="r muted">{ratio(r.agentMs, r.attendedMs)}×</td>}
      {measures.includes("dev") && <td className="r">{r.devHours.toFixed(2)}</td>}
    </>
  );
}

export default async function Reports({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tz = settings.timezone;
  const p = parseReportParams(sp, tz);
  const query = reportQuery(p);
  const { projects, tags, machines } = await lookups(uid);
  const presets = await sql<{ id: string; name: string; config: { query: string } }[]>`select id, name, config from report_presets where user_id = ${uid} order by name`;
  const rep = await buildReport(reportFilter(uid, p, tz), p.group);
  const t = rep.totals;
  const m = p.measures;
  const month = currentMonth(tz);
  const quick = [
    { label: "This month", ...monthRange(month) },
    { label: fmtMonth(shift(month, -1)), ...monthRange(shift(month, -1)) },
  ];
  const withRange = (from: string, to: string) => reportQuery({ ...p, from, to });
  const measureCols = (m.includes("attended") ? 1 : 0) + (m.includes("agent") ? 1 : 0) + (m.includes("agent") && m.includes("attended") ? 1 : 0) + (m.includes("dev") ? 1 : 0);

  // project-day: group rows under each day with a subtotal
  const byDay = new Map<string, Group[]>();
  if (p.group === "project-day") for (const r of rep.rows) byDay.set(r.day as string, [...(byDay.get(r.day as string) ?? []), r]);
  const dayTotals = p.group === "project-day" ? (await buildReport(reportFilter(uid, p, tz), "day", rep)).rows : [];
  const dayTotal = new Map(dayTotals.map((r) => [r.day as string, r]));
  const sessionById = new Map(rep.sessions.map((s) => [s.id, s]));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Reports <HelpButton /></div>
          <h1>
            {fmtDayKey(p.from, { month: "short", day: "numeric", year: "numeric" })} – {fmtDayKey(p.to, { month: "short", day: "numeric", year: "numeric" })}
          </h1>
          <p className="lede">Pick what to include, then export. Attended time is merged across overlapping sessions; agent time adds up.</p>
        </div>
        <div className="row no-print">
          <a className="btn" href={`/api/reports/export?format=csv&${query}`}>
            <Icon.download /> CSV
          </a>
          <a className="btn primary" href={`/api/reports/export?format=pdf&${query}`}>
            <Icon.download /> PDF
          </a>
        </div>
      </div>

      <div className="grid-2 no-print" style={{ gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)" }}>
        <form className="card card-pad stack" method="get">
          <div className="form-grid">
            <label className="field">
              <span>From</span>
              <input type="date" name="from" defaultValue={p.from} />
            </label>
            <label className="field">
              <span>To</span>
              <input type="date" name="to" defaultValue={p.to} />
            </label>
            <div className="field">
              <span className="label">Quick range</span>
              <div className="row" style={{ gap: 6 }}>
                {quick.map((q) => (
                  <Link key={q.label} className="btn sm" href={`/reports?${withRange(q.from, q.to)}`}>
                    {q.label}
                  </Link>
                ))}
              </div>
            </div>
          </div>
          {tags.length > 0 && (
            <div className="field">
              <span className="label">Tags</span>
              <div className="pick">
                {tags.map((tg) => (
                  <label key={tg.id}>
                    <input type="checkbox" name="tags" value={tg.id} defaultChecked={p.tags.includes(tg.id)} />
                    <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${tg.color})` }}>
                      <span className="sw" />
                      {tg.name}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {projects.length > 0 && (
            <div className="field">
              <span className="label">Projects</span>
              <div className="pick">
                {projects.map((pr) => (
                  <label key={pr.id}>
                    <input type="checkbox" name="projects" value={pr.id} defaultChecked={p.projects.includes(pr.id)} />
                    <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${pr.color})` }}>
                      <span className="sw" />
                      {pr.name}
                    </span>
                  </label>
                ))}
              </div>
              <span className="hint">Nothing selected means everything.</span>
            </div>
          )}
          {machines.length > 1 && (
            <div className="field">
              <span className="label">Machines</span>
              <div className="pick">
                {machines.map((mc) => (
                  <label key={mc.id}>
                    <input type="checkbox" name="machines" value={mc.id} defaultChecked={p.machines.includes(mc.id)} />
                    <span className="chip">{mc.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="form-grid">
            <div className="field">
              <span className="label">Measures</span>
              <div className="pick">
                {(Object.keys(MEASURE_LABEL) as Measure[]).map((k) => (
                  <label key={k}>
                    <input type="checkbox" name="measures" value={k} defaultChecked={m.includes(k)} />
                    <span className="chip" style={{ ["--swatch" as string]: `var(--${k === "attended" ? "attended" : k === "agent" ? "agent" : "dev"})` }}>
                      <span className="sw" />
                      {MEASURE_LABEL[k]}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="label">Rows</span>
              <div className="seg">
                {(
                  [
                    ["project-day", "Project per day"],
                    ["day", "Day"],
                    ["project", "Project"],
                    ["session", "Session"],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v}>
                    <input type="radio" name="group" value={v} defaultChecked={p.group === v} />
                    <span>{l}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="spread">
            <label className="check small">
              <input type="hidden" name="unassigned" value="0" />
              <input type="checkbox" name="unassigned" value="1" defaultChecked={p.includeUnassigned} /> Include unassigned sessions
            </label>
            <button className="btn primary" type="submit">
              Update report
            </button>
          </div>
        </form>

        <section className="card">
          <div className="card-head">
            <h2>Saved reports</h2>
          </div>
          <div className="card-pad stack">
            {presets.length ? (
              <ul className="tasks">
                {presets.map((pr) => (
                  <li key={pr.id}>
                    <Link href={`/reports?${pr.config.query}`}>{pr.name}</Link>
                    <form action={deletePresetAction}>
                      <input type="hidden" name="presetId" value={pr.id} />
                      <button className="btn ghost sm" type="submit" aria-label={`Delete ${pr.name}`}>
                        ×
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint" style={{ margin: 0 }}>
                Save this setup to come back to it each month. Saved reports keep their filters; the dates move with “This month” if you pick it.
              </p>
            )}
            <form action={savePresetAction} className="row" style={{ alignItems: "end" }}>
              <input type="hidden" name="query" value={query.replace(/from=[^&]*&to=[^&]*&?/, "")} />
              <label className="field" style={{ flex: 1 }}>
                <span>Name</span>
                <input type="text" name="name" placeholder="STACK monthly" required />
              </label>
              <button className="btn" type="submit">
                Save
              </button>
            </form>
          </div>
        </section>
      </div>

      <section className="section kpis" aria-label="Report totals">
        {m.includes("attended") && (
          <div className="kpi k-attended">
            <div className="kpi-label">Attended</div>
            <div className="kpi-value">
              {hours(t.attendedMs)}
              <small>h</small>
            </div>
            <div className="kpi-note">{hm(t.attendedMs)} at the desk</div>
          </div>
        )}
        {m.includes("agent") && (
          <div className="kpi k-agent">
            <div className="kpi-label">Agent time</div>
            <div className="kpi-value">
              {hours(t.agentMs)}
              <small>h</small>
            </div>
            <div className="kpi-note">{hours(t.agentMergedMs)} h with at least one running</div>
          </div>
        )}
        {m.includes("dev") && (
          <div className="kpi k-dev">
            <div className="kpi-label">Developer-equivalent</div>
            <div className="kpi-value">
              {t.devHours.toFixed(2)}
              <small>h</small>
            </div>
            <div className="kpi-note">{t.unestimated ? `${t.unestimated} sessions not estimated` : "All sessions estimated"}</div>
          </div>
        )}
        <div className="kpi k-ratio">
          <div className="kpi-label">Sessions</div>
          <div className="kpi-value">{t.sessions}</div>
          <div className="kpi-note">{ratio(t.agentMs, t.attendedMs)}× agent hours per attended hour</div>
        </div>
      </section>

      <section className="section card">
        {rep.rows.length === 0 ? (
          <div className="empty">
            <h3>Nothing in this range</h3>
            Widen the dates or clear some filters.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>{p.group === "day" ? "Day" : p.group === "session" ? "Session" : "Project"}</th>
                  {m.includes("attended") && <th className="r">Attended h</th>}
                  {m.includes("agent") && <th className="r">Agent h</th>}
                  {m.includes("agent") && m.includes("attended") && <th className="r">Parallel</th>}
                  {m.includes("dev") && <th className="r">Dev-equiv. h</th>}
                </tr>
              </thead>
              {p.group === "project-day" ? (
                [...byDay.entries()].map(([day, rows]) => {
                  const dt = dayTotal.get(day);
                  return (
                    <tbody key={day}>
                      <tr className="group-row">
                        <td>{fmtDayKey(day)}</td>
                        {dt ? <Cells r={dt} measures={m} /> : <td colSpan={measureCols} />}
                      </tr>
                      {rows.map((r) => (
                        <tr key={r.key}>
                          <td style={{ paddingLeft: 26 }}>
                            <ProjectChip name={r.projectId ? (r.projectName as string) : null} color={r.projectColor} />
                          </td>
                          <Cells r={r} measures={m} />
                        </tr>
                      ))}
                    </tbody>
                  );
                })
              ) : (
                <tbody>
                  {rep.rows.map((r) => {
                    const s = p.group === "session" ? sessionById.get(r.key) : null;
                    return (
                      <tr key={r.key}>
                        <td>
                          {p.group === "day" ? (
                            fmtDayKey(r.day as string)
                          ) : s ? (
                            <Link className="row-link" href={`/sessions/${s.id}`}>
                              <div className="title truncate" style={{ maxWidth: 420 }}>
                                {s.title || "Untitled session"}
                              </div>
                              <div className="sub">{s.project_name ?? "Unassigned"}</div>
                            </Link>
                          ) : (
                            <ProjectChip name={r.projectId ? (r.projectName as string) : null} color={r.projectColor} />
                          )}
                        </td>
                        <Cells r={r} measures={m} />
                      </tr>
                    );
                  })}
                </tbody>
              )}
              <tfoot>
                <tr>
                  <td>Total</td>
                  <Cells r={t} measures={m} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
      {(p.group === "project" || p.group === "project-day") && rep.attendedSummedByProjectMs > t.attendedMs + 60_000 && (
        <p className="hint" style={{ marginTop: 10 }}>
          Some projects ran at the same time, so their attended rows add up to {hours(rep.attendedSummedByProjectMs)} h. The total counts that
          time once.
        </p>
      )}
    </>
  );
}
