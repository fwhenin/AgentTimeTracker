import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { DayTimeline, Kpis, MonthBars, ProjectChip, type Lane } from "@/components/charts";
import { Icon } from "@/components/icons";
import { currentMonth, one, type SP } from "@/lib/filters";
import { fmtDayKey, fmtMonth, hm, hours, ratio, shortPath, tok, usd } from "@/lib/format";
import { TokenCell, TokenPanel } from "@/components/tokens";
import { tokensAll } from "@/lib/usage";
import { buildReport } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { dayKey, dayStart, daysInRange, monthRange } from "@/lib/time";
import { sql } from "@/lib/db";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tokensOn = settings.trackTokens;
  const costOn = tokensOn && settings.showCost;
  const tz = settings.timezone;
  const thisMonth = currentMonth(tz);
  const month = /^\d{4}-\d{2}$/.test(one(sp.month) ?? "") ? (one(sp.month) as string) : thisMonth;
  const { from, to } = monthRange(month);
  const filter = { userId: uid, from: dayStart(from, tz), to: dayStart(shiftMonth(month, 1) + "-01", tz) };

  const byDay = await buildReport(filter, "day");
  const byProject = await buildReport(filter, "project", byDay);
  const [{ machines }] = await sql<{ machines: number }[]>`select count(*)::int as machines from machines where user_id = ${uid}`;

  const today = dayKey(Date.now(), tz);
  const allDays = daysInRange(from, to);
  const dayMap = new Map(byDay.rows.map((r) => [r.day as string, r]));
  const bars = allDays.map((k) => ({ key: k, attendedMs: dayMap.get(k)?.attendedMs ?? 0, agentMs: dayMap.get(k)?.agentMs ?? 0 }));
  const activeDays = byDay.rows.filter((r) => r.attendedMs > 0 || r.agentMs > 0).map((r) => r.day as string);
  const requested = one(sp.day);
  const selected =
    requested && requested.startsWith(month)
      ? requested
      : activeDays.includes(today)
        ? today
        : (activeDays[activeDays.length - 1] ?? (today.startsWith(month) ? today : from));

  const lanes: Lane[] = byDay.sessions.map((s) => {
    const tl = byDay.timelines.get(s.id);
    return {
      id: s.id,
      label: s.project_name ?? "Unassigned",
      sub: s.title ?? shortPath(s.cwd),
      color: s.project_color,
      href: `/sessions/${s.id}`,
      active: tl?.active ?? [],
      attended: tl?.attended ?? [],
      live: tl?.live,
    };
  });
  lanes.sort((a, b) => (a.attended[0]?.[0] ?? 0) - (b.attended[0]?.[0] ?? 0));
  const sel = dayMap.get(selected);
  const liveCount = byDay.sessions.filter((s) => byDay.timelines.get(s.id)?.live).length;
  const t = byDay.totals;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Dashboard <HelpButton /></div>
          <h1>{fmtMonth(month)}</h1>
          <p className="lede">
            {t.sessions ? (
              <>
                {t.sessions} sessions across {byProject.rows.length} project{byProject.rows.length === 1 ? "" : "s"}.{" "}
                {liveCount > 0 && <span className="live">{liveCount} running now</span>}
              </>
            ) : (
              "No agent sessions recorded this month yet."
            )}
          </p>
        </div>
        <div className="row">
          <div className="seg">
            <Link href={`/?month=${shiftMonth(month, -1)}`} aria-label="Previous month">
              <Icon.chevronL width={15} height={15} />
            </Link>
            <Link href="/" aria-current={month === thisMonth ? "true" : undefined}>
              This month
            </Link>
            <Link href={`/?month=${shiftMonth(month, 1)}`} aria-label="Next month">
              <Icon.chevronR width={15} height={15} />
            </Link>
          </div>
          <Link className="btn" href={`/reports?from=${from}&to=${to}`}>
            <Icon.reports /> Build report
          </Link>
        </div>
      </div>

      {machines === 0 && (
        <div className="callout" style={{ marginBottom: 22 }}>
          <strong>Connect your first computer.</strong> Create a key in <Link href="/settings">Settings</Link> and run the install command on each
          machine that runs Claude Code.
        </div>
      )}

      <Kpis {...t} />

      {tokensOn && (
        <div className="section">
          <TokenPanel t={t.tokens} showCost={costOn} note="input, output and cache, from the transcripts" />
        </div>
      )}

      <section className="section card card-pad">
        <div className="section-head">
          <h2>Day by day</h2>
          <div className="legend">
            <span style={{ ["--k" as string]: "var(--attended)" }}>
              <i /> Attended
            </span>
            <span style={{ ["--k" as string]: "var(--agent)" }}>
              <i /> Agent time (summed)
            </span>
          </div>
        </div>
        <MonthBars days={bars} selected={selected} hrefFor={(k) => `/?month=${month}&day=${k}#day`} />
      </section>

      <section className="section card" id="day">
        <div className="card-head">
          <div>
            <h2>{fmtDayKey(selected, { weekday: "long", month: "long", day: "numeric" })}</h2>
            {sel && (
              <div className="sub">
                {hm(sel.attendedMs)} attended · {hm(sel.agentMs)} of agent time · {ratio(sel.agentMs, sel.attendedMs)}× parallel ·{" "}
                {sel.devHours.toFixed(1)} h developer-equivalent
                {tokensOn && tokensAll(sel.tokens) > 0 && <> · {tok(tokensAll(sel.tokens))} tokens{costOn && ` (${usd(sel.tokens.costUsd)})`}</>}
              </div>
            )}
          </div>
        </div>
        <div className="card-pad">
          <DayTimeline day={selected} tz={tz} lanes={lanes} />
        </div>
      </section>

      <section className="section card">
        <div className="card-head">
          <h2>By project</h2>
          {byProject.attendedSummedByProjectMs > t.attendedMs + 60_000 && (
            <span className="sub">
              Projects overlapped for {hm(byProject.attendedSummedByProjectMs - t.attendedMs)}, so project rows add up to more than the total.
            </span>
          )}
        </div>
        {byProject.rows.length ? (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Project</th>
                  <th className="r">Sessions</th>
                  <th className="r">Attended</th>
                  <th className="r">Agent</th>
                  <th className="r">Parallel</th>
                  <th className="r">Dev-equiv.</th>
                  {tokensOn && <th className="r">Tokens</th>}
                  {costOn && <th className="r">API cost</th>}
                </tr>
              </thead>
              <tbody>
                {byProject.rows.map((r) => (
                  <tr key={r.key}>
                    <td>
                      <ProjectChip name={r.projectId ? (r.projectName as string) : null} color={r.projectColor} href={r.projectId ? `/projects/${r.projectId}` : "/unassigned"} />
                    </td>
                    <td className="r">{r.sessions}</td>
                    <td className="r">{hours(r.attendedMs)}</td>
                    <td className="r">{hours(r.agentMs)}</td>
                    <td className="r">{ratio(r.agentMs, r.attendedMs)}×</td>
                    <td className="r">
                      {r.devHours.toFixed(2)}
                      {r.unestimated > 0 && <span className="muted tiny"> +{r.unestimated}?</span>}
                    </td>
                    {tokensOn && (
                      <td className="r">
                        <TokenCell t={r.tokens} />
                      </td>
                    )}
                    {costOn && <td className="r">{usd(r.tokens.costUsd)}</td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="r">{t.sessions}</td>
                  <td className="r">{hours(t.attendedMs)}</td>
                  <td className="r">{hours(t.agentMs)}</td>
                  <td className="r">{ratio(t.agentMs, t.attendedMs)}×</td>
                  <td className="r">{t.devHours.toFixed(2)}</td>
                  {tokensOn && (
                    <td className="r">
                      <TokenCell t={t.tokens} />
                    </td>
                  )}
                  {costOn && <td className="r">{usd(t.tokens.costUsd)}</td>}
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="empty">Nothing yet this month.</div>
        )}
      </section>
    </>
  );
}
