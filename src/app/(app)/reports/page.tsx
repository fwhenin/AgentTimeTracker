import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { deletePresetAction, savePresetAction } from "@/app/actions";
import { BreakdownBars, MonthBars, ProjectChip, type BreakdownRow } from "@/components/charts";
import { Icon } from "@/components/icons";
import { sql } from "@/lib/db";
import { UNASSIGNED, currentMonth, one, parseReportParams, reportFilter, reportQuery, type Measure, type ReportParams, type SP } from "@/lib/filters";
import { fmtDate, fmtDayKey, fmtMonth, fmtTime, hm, hours, ratio, usd } from "@/lib/format";
import { TokenCell, TokenPanel } from "@/components/tokens";
import { loadUsage, tokensAll } from "@/lib/usage";
import { lookups } from "@/lib/lookups";
import { buildReport, querySessions, timelinesFor, type Group, type SessionRow } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { daysInRange, monthRange } from "@/lib/time";
import { HelpButton } from "@/components/help";

import { LinkChips } from "@/components/links";
import { loadLinks, type SessionLink } from "@/lib/session-links";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

const MEASURE_LABEL: Record<Measure, string> = { attended: "Attended", agent: "Agent time", dev: "Developer-equivalent", tokens: "Tokens", cost: "API cost (est.)", links: "Related links" };
const MEASURE_SWATCH: Record<Measure, string> = { attended: "attended", agent: "agent", dev: "dev", tokens: "tokens", cost: "tokens", links: "sw-slate" };
const SORTS = ["started", "attended", "agent", "dev", "tokens"] as const;
type Sort = (typeof SORTS)[number];
const GROUP_LABEL = { "project-day": "project per day", day: "day", project: "project", session: "session" } as const;

function shift(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

function toggle(list: string[], v: string) {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function Cells({ r, measures }: { r: Pick<Group, "attendedMs" | "agentMs" | "devHours" | "tokens">; measures: Measure[] }) {
  return (
    <>
      {measures.includes("attended") && <td className="r">{hours(r.attendedMs)}</td>}
      {measures.includes("agent") && <td className="r">{hours(r.agentMs)}</td>}
      {measures.includes("agent") && measures.includes("attended") && <td className="r muted">{ratio(r.agentMs, r.attendedMs)}×</td>}
      {measures.includes("dev") && <td className="r">{r.devHours.toFixed(2)}</td>}
      {measures.includes("tokens") && (
        <td className="r">
          <TokenCell t={r.tokens} />
        </td>
      )}
      {measures.includes("cost") && <td className="r">{usd(r.tokens.costUsd)}</td>}
    </>
  );
}

export default async function Reports({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tz = settings.timezone;
  const p = parseReportParams(sp, tz, { tokens: settings.trackTokens, showCost: settings.showCost });
  const sortParam = one(sp.sort);
  const sort: Sort = (SORTS as readonly string[]).includes(sortParam ?? "") ? (sortParam as Sort) : "started";
  const query = reportQuery(p);
  const { projects, tags, machines } = await lookups(uid);
  const presets = await sql<{ id: string; name: string; config: { query: string } }[]>`select id, name, config from report_presets where user_id = ${uid} order by name`;

  // Load the range once (without the click filters), then cross-filter in memory: each chart
  // ignores its own filter so you can still see, and pick, the other days / projects / tags.
  const projectTags = new Map(projects.map((x) => [x.id, x.tag_ids]));
  const all = await querySessions(reportFilter(uid, { ...p, tags: [], projects: [], day: undefined }, tz));
  const timelines = await timelinesFor(uid, all);
  const fRange = reportFilter(uid, { ...p, day: undefined }, tz);
  const usage = !settings.trackTokens ? [] : await loadUsage(uid, all.map((s) => s.id), fRange.from, fRange.to, tz);
  const hasTag = (s: SessionRow, ids: string[]) => !!s.project_id && ids.some((t) => projectTags.get(s.project_id as string)?.includes(t));
  const inProjects = (s: SessionRow) => !p.projects.length || (s.project_id ? p.projects.includes(s.project_id) : p.projects.includes(UNASSIGNED));
  const inTags = (s: SessionRow) => !p.tags.length || hasTag(s, p.tags);
  const pick = (skip: { projects?: boolean; tags?: boolean } = {}) => ({
    sessions: all.filter((s) => (skip.projects || inProjects(s)) && (skip.tags || inTags(s))),
    timelines,
    usage,
  });
  const fDay = reportFilter(uid, p, tz);
  const filtered = pick();
  const rep = await buildReport(fDay, p.group, filtered);
  const perSession = p.group === "session" ? rep : await buildReport(fDay, "session", filtered);
  const byDay = await buildReport(fRange, "day", filtered);
  const byProject = await buildReport(fDay, "project", pick({ projects: true }));
  const tagPool = pick({ tags: true }).sessions;
  const byTag = await Promise.all(
    tags.map(async (tg) => ({ tg, m: (await buildReport(fDay, "project", { sessions: tagPool.filter((s) => hasTag(s, [tg.id])), timelines, usage })).totals })),
  );
  const dayTotals = p.group === "project-day" ? (await buildReport(fDay, "day", filtered)).rows : [];

  const t = rep.totals;
  const m = p.measures;
  const month = currentMonth(tz);
  const href = (over: Partial<ReportParams>, s: Sort = sort) => `/reports?${reportQuery({ ...p, ...over })}${s === "started" ? "" : `&sort=${s}`}`;
  const quick = [
    { label: "This month", ...monthRange(month) },
    { label: fmtMonth(shift(month, -1)), ...monthRange(shift(month, -1)) },
  ];
  const measureCols =
    (m.includes("attended") ? 1 : 0) +
    (m.includes("agent") ? 1 : 0) +
    (m.includes("agent") && m.includes("attended") ? 1 : 0) +
    (m.includes("dev") ? 1 : 0) +
    (m.includes("tokens") ? 1 : 0) +
    (m.includes("cost") ? 1 : 0);
  const projectHref = (id: string | null | undefined) => href({ projects: toggle(p.projects, id ?? UNASSIGNED) });
  const dayHref = (d: string) => href({ day: p.day === d ? undefined : d });

  // charts
  const dayMap = new Map(byDay.rows.map((r) => [r.day as string, r]));
  const bars = daysInRange(p.from, p.to).map((k) => ({ key: k, attendedMs: dayMap.get(k)?.attendedMs ?? 0, agentMs: dayMap.get(k)?.agentMs ?? 0 }));
  const projectRows: BreakdownRow[] = byProject.rows.map((r) => ({
    key: r.key,
    label: r.projectId ? (r.projectName as string) : "Unassigned",
    color: r.projectColor,
    neutral: !r.projectId,
    attendedMs: r.attendedMs,
    agentMs: r.agentMs,
    devHours: r.devHours,
    sessions: r.sessions,
    href: projectHref(r.projectId),
    selected: p.projects.includes(r.projectId ?? UNASSIGNED),
  }));
  // a picked project with nothing in this range still needs a row, so it can be cleared
  for (const id of p.projects) {
    if (projectRows.some((r) => r.selected && (r.key === id || (id === UNASSIGNED && r.neutral)))) continue;
    const pr = projects.find((x) => x.id === id);
    projectRows.push({ key: id, label: pr?.name ?? "Unassigned", color: pr?.color, neutral: !pr, attendedMs: 0, agentMs: 0, devHours: 0, sessions: 0, href: projectHref(pr ? id : null), selected: true });
  }
  const tagRows: BreakdownRow[] = byTag
    .filter(({ tg, m: x }) => x.sessions > 0 || p.tags.includes(tg.id))
    .sort((a, b) => b.m.attendedMs - a.m.attendedMs)
    .map(({ tg, m: x }) => ({
      key: tg.id,
      label: tg.name,
      color: tg.color,
      attendedMs: x.attendedMs,
      agentMs: x.agentMs,
      devHours: x.devHours,
      sessions: x.sessions,
      href: href({ tags: toggle(p.tags, tg.id) }),
      selected: p.tags.includes(tg.id),
    }));

  // session list
  const sessionById = new Map(all.map((s) => [s.id, s]));
  const sessionRows = perSession.rows
    .map((r) => ({ r, s: sessionById.get(r.key) as SessionRow }))
    .filter((x) => x.s)
    .sort((a, b) =>
      sort === "attended"
        ? b.r.attendedMs - a.r.attendedMs
        : sort === "agent"
          ? b.r.agentMs - a.r.agentMs
          : sort === "dev"
            ? b.r.devHours - a.r.devHours
            : sort === "tokens"
              ? tokensAll(b.r.tokens) - tokensAll(a.r.tokens)
              : b.s.started_at.getTime() - a.s.started_at.getTime(),
    );
  const LIMIT = 25;
  const showAll = one(sp.all) === "1" || sessionRows.length <= LIMIT + 5;
  const shownRows = showAll ? sessionRows : sessionRows.slice(0, LIMIT);
  const links = m.includes("links") ? await loadLinks(uid, shownRows.map((x) => x.s.id)) : new Map<string, SessionLink[]>();
  const sessionsAttendedSum = sessionRows.reduce((n, x) => n + x.r.attendedMs, 0);
  const SortTh = ({ k, children, short }: { k: Sort; children: React.ReactNode; short?: string }) => (
    <th className={k === "started" ? "col-started" : "r"} aria-sort={sort === k ? "descending" : undefined}>
      <Link className="sort" href={href({}, k) + "#sessions"} scroll={false} aria-current={sort === k ? "true" : undefined}>
        {short ? (
          <>
            <span className="phone-hide">{children}</span>
            <span className="phone-only">{short}</span>
          </>
        ) : (
          children
        )}
        {sort === k && <span aria-hidden="true"> ↓</span>}
      </Link>
    </th>
  );

  // active filters, each removable
  const active: { label: React.ReactNode; href: string; key: string }[] = [];
  if (p.day) active.push({ key: "day", label: fmtDayKey(p.day, { weekday: "short", month: "short", day: "numeric" }), href: href({ day: undefined }) });
  for (const id of p.projects) {
    const pr = projects.find((x) => x.id === id);
    active.push({ key: `p${id}`, label: <ProjectChip name={pr ? pr.name : null} color={pr?.color} />, href: projectHref(pr ? id : null) });
  }
  for (const id of p.tags) {
    const tg = tags.find((x) => x.id === id);
    if (tg) active.push({ key: `t${id}`, label: <>Tag: {tg.name}</>, href: href({ tags: toggle(p.tags, id) }) });
  }
  for (const id of p.machines) {
    const mc = machines.find((x) => x.id === id);
    if (mc) active.push({ key: `m${id}`, label: <>On {mc.name}</>, href: href({ machines: toggle(p.machines, id) }) });
  }
  if (!p.includeUnassigned) active.push({ key: "un", label: "Assigned only", href: href({ includeUnassigned: true }) });
  const clearAll = href({ day: undefined, projects: [], tags: [], machines: [], includeUnassigned: true });
  const rangeTitle = `${fmtDayKey(p.from, { month: "short", day: "numeric", year: "numeric" })} – ${fmtDayKey(p.to, { month: "short", day: "numeric", year: "numeric" })}`;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Reports <HelpButton /></div>
          <h1>{p.day ? fmtDayKey(p.day, { weekday: "long", month: "long", day: "numeric", year: "numeric" }) : rangeTitle}</h1>
          <p className="lede">Click a day, project or tag to narrow everything on the page to it. Click it again to clear. Exports follow what you see.</p>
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

      <div className="filterbar no-print">
        <span className="filterbar-label">{p.day ? `Within ${rangeTitle}` : "Showing"}</span>
        {active.length ? (
          <>
            {active.map((a) => (
              <Link key={a.key} className="filter-pill" href={a.href} scroll={false} aria-label="Remove filter">
                {a.label}
                <span className="x" aria-hidden="true">
                  ×
                </span>
              </Link>
            ))}
            {active.length > 1 && (
              <Link className="filterbar-clear" href={clearAll} scroll={false}>
                Clear all
              </Link>
            )}
          </>
        ) : (
          <span className="muted">every session in the range</span>
        )}
        {presets.length > 0 && (
          <span className="filterbar-presets">
            <span className="filterbar-label">Saved</span>
            {presets.map((pr) => (
              <Link key={pr.id} className="btn sm" href={`/reports?${pr.config.query}`}>
                {pr.name}
              </Link>
            ))}
          </span>
        )}
      </div>

      <details className="card setup no-print">
        <summary>
          <span className="title">Dates, filters and export layout</span>
          <span className="sub">
            {fmtDayKey(p.from, { month: "short", day: "numeric" })} – {fmtDayKey(p.to, { month: "short", day: "numeric" })} · rows by {GROUP_LABEL[p.group]} ·{" "}
            {m.map((k) => MEASURE_LABEL[k].toLowerCase()).join(", ")}
          </span>
        </summary>
        <div className="grid-2 setup-body" style={{ gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)" }}>
          <form className="stack" method="get">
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
                    <Link key={q.label} className="btn sm" href={href({ from: q.from, to: q.to, day: undefined })}>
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
                  {(Object.keys(MEASURE_LABEL) as Measure[]).filter((k) => settings.trackTokens || (k !== "tokens" && k !== "cost")).map((k) => (
                    <label key={k}>
                      <input type="checkbox" name="measures" value={k} defaultChecked={m.includes(k)} />
                      <span className="chip" style={{ ["--swatch" as string]: `var(--${MEASURE_SWATCH[k]})` }}>
                        <span className="sw" />
                        {MEASURE_LABEL[k]}
                      </span>
                    </label>
                  ))}
                </div>
                <span className="hint">Related links show under each session, and in exports when the rows are sessions.</span>
              </div>
              <div className="field">
                <span className="label">Rows in the summary and export</span>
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

          <section className="stack">
            <h3 style={{ margin: 0 }}>Saved reports</h3>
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
                Save this setup to come back to it each month. Saved reports keep their filters and layout, not the dates.
              </p>
            )}
            <form action={savePresetAction} className="row" style={{ alignItems: "end" }}>
              <input type="hidden" name="query" value={reportQuery({ ...p, day: undefined }).replace(/from=[^&]*&to=[^&]*&?/, "")} />
              <label className="field" style={{ flex: 1 }}>
                <span>Name</span>
                <input type="text" name="name" placeholder="Acme monthly" required />
              </label>
              <button className="btn" type="submit">
                Save
              </button>
            </form>
          </section>
        </div>
      </details>

      <section className="section kpis" aria-label="Totals for the current filters">
        {m.includes("attended") && (
          <div className="kpi k-attended">
            <div className="kpi-label">Attended</div>
            <div className="kpi-value">
              {hours(t.attendedMs)}
              <small>h</small>
            </div>
            <div className="kpi-note">
              {m.includes("agent") && t.attendedMs > 0
                ? `Agents working for ${hm(t.agentMergedMs)} of it; the rest is you between turns`
                : `${hm(t.attendedMs)} at the desk, overlaps merged`}
            </div>
          </div>
        )}
        {m.includes("agent") && (
          <div className="kpi k-agent">
            <div className="kpi-label">Agent time</div>
            <div className="kpi-value">
              {hours(t.agentMs)}
              <small>h</small>
            </div>
            <div className="kpi-note">
              {m.includes("attended") ? `${ratio(t.agentMs, t.attendedMs)}× agent hours per attended hour` : `${hours(t.agentMergedMs)} h with at least one running`}
            </div>
          </div>
        )}
        {m.includes("dev") && (
          <div className="kpi k-dev">
            <div className="kpi-label">Developer-equivalent</div>
            <div className="kpi-value">
              {t.devHours.toFixed(2)}
              <small>h</small>
            </div>
            <div className="kpi-note">{t.unestimated ? `${t.unestimated} session${t.unestimated === 1 ? "" : "s"} not estimated` : "All sessions estimated"}</div>
          </div>
        )}
        <div className="kpi k-ratio">
          <div className="kpi-label">Sessions</div>
          <div className="kpi-value">{t.sessions}</div>
          <div className="kpi-note">
            {p.day ? "on this day" : `on ${byDay.rows.filter((r) => r.attendedMs > 0 || r.agentMs > 0).length} days`}
          </div>
        </div>
      </section>

      {(m.includes("tokens") || m.includes("cost")) && (
        <div className="section">
          <TokenPanel
            t={t.tokens}
            showCost={m.includes("cost")}
            note={p.day ? "replies on this day" : "replies inside the range"}
          />
        </div>
      )}

      <div className="section grid-2 report-charts">
        <section className="card card-pad">
          <div className="section-head">
            <h2>Day by day</h2>
            <div className="legend">
              <span style={{ ["--k" as string]: "var(--attended)" }}>
                <i /> Attended
              </span>
              <span style={{ ["--k" as string]: "var(--agent)" }}>
                <i /> Agent time
              </span>
            </div>
          </div>
          <MonthBars days={bars} selected={p.day} hrefFor={dayHref} keepScroll dimOthers />
          <p className="hint chart-hint">{p.day ? "Click the day again, or the × above, to see the whole range." : "Click a day to see only that day."}</p>
        </section>

        <section className="card card-pad">
          <div className="section-head">
            <h2>By project</h2>
            <span className="sub">attended h · developer-equivalent</span>
          </div>
          {projectRows.length ? (
            <BreakdownBars rows={projectRows} anySelected={p.projects.length > 0} label="Hours by project" />
          ) : (
            <p className="hint">No sessions here.</p>
          )}
          {tagRows.length > 0 && (
            <>
              <div className="section-head" style={{ marginTop: 22 }}>
                <h3 style={{ margin: 0 }}>By tag</h3>
                <span className="sub">a project with two tags counts in both</span>
              </div>
              <BreakdownBars rows={tagRows} anySelected={p.tags.length > 0} label="Hours by tag" />
            </>
          )}
        </section>
      </div>

      <section className="section card" id="sessions">
        <div className="card-head">
          <div>
            <h2>Sessions</h2>
            <div className="sub">
              {sessionRows.length} session{sessionRows.length === 1 ? "" : "s"}
              {active.length ? " matching the filters" : ""}. Hours are the part that falls inside {p.day ? "this day" : "the range"}.
            </div>
          </div>
        </div>
        {sessionRows.length === 0 ? (
          <div className="empty">
            <h3>Nothing matches</h3>
            Widen the dates or <Link href={clearAll}>clear the filters</Link>.
          </div>
        ) : (
          <div className="table-wrap">
            <table className={`ledger sessions-table${measureCols >= 5 ? " many" : ""}`}>
              <thead>
                <tr>
                  <SortTh k="started">Started</SortTh>
                  <th>Session</th>
                  <th className="col-project">Project</th>
                  {m.includes("attended") && <SortTh k="attended" short="Att.">Attended h</SortTh>}
                  {m.includes("agent") && <SortTh k="agent" short="Agent">Agent h</SortTh>}
                  {m.includes("dev") && <SortTh k="dev" short="Dev">Dev-equiv. h</SortTh>}
                  {m.includes("tokens") && <SortTh k="tokens" short="Tok.">Tokens</SortTh>}
                  {m.includes("cost") && <th className="r">API cost</th>}
                </tr>
              </thead>
              <tbody>
                {shownRows.map(({ r, s }) => (
                  <tr key={s.id}>
                    <td className="nowrap col-started">
                      <div>{fmtDate(s.started_at, tz, { weekday: "short", month: "short", day: "numeric" })}</div>
                      <div className="sub">{fmtTime(s.started_at, tz)}</div>
                    </td>
                    <td className="col-title">
                      <Link className="row-link" href={`/sessions/${s.id}`}>
                        <div className="title clamp-2">{s.title || "Untitled session"}</div>
                        <div className="sub">
                          <span className="phone-only">
                            {fmtDate(s.started_at, tz, { month: "short", day: "numeric" })}, {fmtTime(s.started_at, tz)} ·{" "}
                          </span>
                          {s.machine_name}
                        </div>
                      </Link>
                      {m.includes("links") && <LinkChips links={links.get(s.id) ?? []} />}
                    </td>
                    <td className="col-project">
                      <ProjectChip name={s.project_name} color={s.project_color} href={projectHref(s.project_id)} />
                    </td>
                    {m.includes("attended") && <td className="r">{hours(r.attendedMs)}</td>}
                    {m.includes("agent") && <td className="r">{hours(r.agentMs)}</td>}
                    {m.includes("dev") && <td className="r">{s.est_hours == null ? <span className="muted" title="Not estimated yet">–</span> : r.devHours.toFixed(2)}</td>}
                    {m.includes("tokens") && (
                      <td className="r">
                        <TokenCell t={r.tokens} />
                      </td>
                    )}
                    {m.includes("cost") && <td className="r">{usd(r.tokens.costUsd)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="col-started">Total</td>
                  <td>
                    <span className="phone-only">Total</span>
                  </td>
                  <td className="col-project" />
                  {m.includes("attended") && <td className="r">{hours(t.attendedMs)}</td>}
                  {m.includes("agent") && <td className="r">{hours(t.agentMs)}</td>}
                  {m.includes("dev") && <td className="r">{t.devHours.toFixed(2)}</td>}
                  {m.includes("tokens") && (
                    <td className="r">
                      <TokenCell t={t.tokens} />
                    </td>
                  )}
                  {m.includes("cost") && <td className="r">{usd(t.tokens.costUsd)}</td>}
                </tr>
              </tfoot>
            </table>
            {!showAll && (
              <div className="more-row">
                <Link href={`${href({})}&all=1#sessions`} scroll={false}>
                  Show all {sessionRows.length} sessions
                </Link>{" "}
                <span className="muted">· the total already counts every one</span>
              </div>
            )}
          </div>
        )}
      </section>
      {m.includes("attended") && sessionsAttendedSum > t.attendedMs + 60_000 && (
        <p className="hint" style={{ marginTop: 10 }}>
          Some sessions ran at the same time, so their attended hours add up to {hours(sessionsAttendedSum)} h. The total counts that time once.
        </p>
      )}

      {p.group !== "session" && rep.rows.length > 0 && (
        <details className="section card setup summary-card" open={rep.rows.length <= 12}>
          <summary>
            <span className="title">Summary by {GROUP_LABEL[p.group]}</span>
            <span className="sub">
              {rep.rows.length} row{rep.rows.length === 1 ? "" : "s"}, the same as the export. Change the layout under “Dates, filters and export layout”.
            </span>
          </summary>
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>{p.group === "day" ? "Day" : "Project"}</th>
                  {m.includes("attended") && <th className="r">Attended h</th>}
                  {m.includes("agent") && <th className="r">Agent h</th>}
                  {m.includes("agent") && m.includes("attended") && <th className="r">Agent ÷ att.</th>}
                  {m.includes("dev") && <th className="r">Dev-equiv. h</th>}
                  {m.includes("tokens") && <th className="r">Tokens</th>}
                  {m.includes("cost") && <th className="r">API cost</th>}
                </tr>
              </thead>
              {p.group === "project-day" ? (
                dayTotals.map((dt) => {
                  const day = dt.day as string;
                  const rows = rep.rows.filter((r) => r.day === day);
                  return (
                    <tbody key={day}>
                      <tr className="group-row">
                        <td>
                          <Link href={dayHref(day)} scroll={false}>
                            {fmtDayKey(day)}
                          </Link>
                        </td>
                        {rows.length ? <Cells r={dt} measures={m} /> : <td colSpan={measureCols} />}
                      </tr>
                      {rows.map((r) => (
                        <tr key={r.key}>
                          <td style={{ paddingLeft: 26 }}>
                            <ProjectChip name={r.projectId ? (r.projectName as string) : null} color={r.projectColor} href={projectHref(r.projectId)} />
                          </td>
                          <Cells r={r} measures={m} />
                        </tr>
                      ))}
                    </tbody>
                  );
                })
              ) : (
                <tbody>
                  {rep.rows.map((r) => (
                    <tr key={r.key}>
                      <td>
                        {p.group === "day" ? (
                          <Link href={dayHref(r.day as string)} scroll={false}>
                            {fmtDayKey(r.day as string)}
                          </Link>
                        ) : (
                          <ProjectChip name={r.projectId ? (r.projectName as string) : null} color={r.projectColor} href={projectHref(r.projectId)} />
                        )}
                      </td>
                      <Cells r={r} measures={m} />
                    </tr>
                  ))}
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
          {(p.group === "project" || p.group === "project-day") && rep.attendedSummedByProjectMs > t.attendedMs + 60_000 && (
            <p className="hint card-pad" style={{ margin: 0 }}>
              Some projects ran at the same time, so their attended rows add up to {hours(rep.attendedSummedByProjectMs)} h. The total counts that time once.
            </p>
          )}
        </details>
      )}

      {m.includes("agent") && m.includes("attended") && (
        <p className="hint" style={{ marginTop: 14 }}>
          <strong>Agent ÷ attended</strong> is agent hours for each hour you were at the desk. Under 1× means the agents worked for part of that time and you
          spent the rest reading, typing or reviewing. Agent time can only pass attended time when sessions overlap, so with one session at a time it stays under 1×.
        </p>
      )}
    </>
  );
}
