import Link from "next/link";
import { fmtDayKey, fmtTime, hm, hours, ratio } from "@/lib/format";
import { HOUR, MINUTE, clip, dayStart, nextDayStart, total, union, type Interval } from "@/lib/time";

export function Kpis({
  attendedMs,
  agentMs,
  agentMergedMs,
  devHours,
  unestimated,
  label = "this month",
}: {
  attendedMs: number;
  agentMs: number;
  agentMergedMs: number;
  devHours: number;
  unestimated: number;
  label?: string;
}) {
  return (
    <section className="kpis" aria-label={`Totals ${label}`}>
      <div className="kpi k-attended">
        <div className="kpi-label">Attended</div>
        <div className="kpi-value">
          {hours(attendedMs, 1)}
          <small>h</small>
        </div>
        <div className="kpi-note">At the desk, overlaps merged</div>
      </div>
      <div className="kpi k-agent">
        <div className="kpi-label">Agent time</div>
        <div className="kpi-value">
          {hours(agentMs, 1)}
          <small>h</small>
        </div>
        <div className="kpi-note">Summed across agents · {hours(agentMergedMs, 1)} h with any running</div>
      </div>
      <div className="kpi k-dev">
        <div className="kpi-label">Developer-equivalent</div>
        <div className="kpi-value">
          {devHours.toFixed(1)}
          <small>h</small>
        </div>
        <div className="kpi-note">{unestimated ? `${unestimated} session${unestimated === 1 ? "" : "s"} not estimated yet` : "Estimated from transcripts"}</div>
      </div>
      <div className="kpi k-ratio">
        <div className="kpi-label">Parallelism</div>
        <div className="kpi-value">
          {ratio(agentMs, attendedMs)}
          <small>×</small>
        </div>
        <div className="kpi-note">Agent hours per attended hour</div>
      </div>
    </section>
  );
}

export function MonthBars({
  days,
  selected,
  hrefFor,
}: {
  days: { key: string; attendedMs: number; agentMs: number }[];
  selected?: string;
  hrefFor: (key: string) => string;
}) {
  const max = Math.max(HOUR, ...days.map((d) => Math.max(d.attendedMs, d.agentMs)));
  const step = max > 12 * HOUR ? 4 : max > 6 * HOUR ? 2 : 1;
  const top = Math.ceil(max / HOUR / step) * step * HOUR;
  const lines = [];
  for (let h = step; h * HOUR <= top; h += step) lines.push(h);
  return (
    <div>
      <div className="bars" role="img" aria-label="Attended and agent hours per day">
        {lines.map((h) => (
          <div key={h} className="gridline" style={{ bottom: `${(h * HOUR * 100) / top}%` }}>
            <span>{h}h</span>
          </div>
        ))}
        {days.map((d) => (
          <Link
            key={d.key}
            href={hrefFor(d.key)}
            className="bar-col"
            aria-current={selected === d.key ? "true" : undefined}
            title={`${fmtDayKey(d.key)} · attended ${hm(d.attendedMs)} · agents ${hm(d.agentMs)}`}
          >
            <span className="bar att" style={{ height: `${(d.attendedMs * 100) / top}%` }} />
            <span className="bar agt" style={{ height: `${(d.agentMs * 100) / top}%` }} />
          </Link>
        ))}
      </div>
      <div className="bar-axis" aria-hidden="true">
        {days.map((d) => {
          const day = Number(d.key.slice(8));
          const dow = new Date(`${d.key}T12:00:00Z`).getUTCDay();
          return (
            <span key={d.key} className={dow === 1 ? "wk" : undefined}>
              {day === 1 || dow === 1 ? day : "·"}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export type Lane = {
  id: string;
  label: string;
  sub?: string;
  color?: string | null;
  href?: string;
  active: Interval[];
  attended: Interval[];
  live?: boolean;
};

function concurrency(intervals: Interval[][]): { a: number; b: number; n: number }[] {
  const pts: [number, number][] = [];
  for (const list of intervals) for (const [a, b] of union(list)) pts.push([a, 1], [b, -1]);
  pts.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: { a: number; b: number; n: number }[] = [];
  let n = 0;
  let last = 0;
  for (const [t, d] of pts) {
    if (n > 0 && t > last) out.push({ a: last, b: t, n });
    n += d;
    last = t;
  }
  return out;
}

export function DayTimeline({ day, tz, lanes, now = Date.now() }: { day: string; tz: string; lanes: Lane[]; now?: number }) {
  const ds = dayStart(day, tz);
  const de = nextDayStart(ds + HOUR, tz);
  const clipped = lanes
    .map((l) => ({ ...l, active: clip(l.active, ds, de), attended: clip(l.attended, ds, de) }))
    .filter((l) => l.attended.length || l.active.length);
  if (!clipped.length) {
    return (
      <div className="empty">
        <h3>No sessions on {fmtDayKey(day, { weekday: "long", month: "long", day: "numeric" })}</h3>
        Pick another day from the chart above.
      </div>
    );
  }
  const all = clipped.flatMap((l) => [...l.attended, ...l.active]);
  const first = Math.min(...all.map((i) => i[0]));
  const last = Math.max(...all.map((i) => i[1]));
  let ws = Math.max(ds, Math.floor((first - 20 * MINUTE - ds) / HOUR) * HOUR + ds);
  let we = Math.min(de, Math.ceil((last + 20 * MINUTE - ds) / HOUR) * HOUR + ds);
  if (we - ws < 4 * HOUR) {
    const pad = (4 * HOUR - (we - ws)) / 2;
    ws = Math.max(ds, ws - Math.ceil(pad / HOUR) * HOUR);
    we = Math.min(de, ws + 4 * HOUR);
  }
  const span = we - ws;
  const pct = (t: number) => `${((t - ws) * 100) / span}%`;
  const w = (a: number, b: number) => `max(2px, ${((b - a) * 100) / span}%)`;
  const hoursStep = span > 12 * HOUR ? 2 : 1;
  const ticks: number[] = [];
  for (let t = ws; t <= we; t += hoursStep * HOUR) ticks.push(t);

  const merged = union(clipped.flatMap((l) => l.attended));
  const conc = concurrency(clipped.map((l) => l.active));
  const maxConc = Math.max(1, ...conc.map((c) => c.n));
  const agentSum = clipped.reduce((s, l) => s + total(l.active), 0);
  const showNow = now > ws && now < we;

  return (
    <div className="tl">
      <div className="tl-axis">
        <span />
        <div className="tl-track">
          {ticks.map((t) => (
            <span key={t} style={{ left: pct(t) }}>
              {fmtTime(t, tz).replace(":00", "")}
            </span>
          ))}
        </div>
      </div>
      <div className="tl-lanes">
        <div className="tl-hours" aria-hidden="true">
          {ticks.map((t) => (
            <i key={t} style={{ left: pct(t) }} />
          ))}
          {showNow && <span className="tl-now" style={{ left: pct(now) }} />}
        </div>
        <div className="tl-lane summary">
          <div className="tl-label">
            <span className="dot" style={{ ["--k" as string]: "var(--attended)" }} />
            <span className="truncate">You · {hm(total(merged))}</span>
          </div>
          <div className="tl-track">
            {merged.map(([a, b]) => (
              <span key={a} className="tl-seg merged" style={{ left: pct(a), width: w(a, b) }} title={`${fmtTime(a, tz)}–${fmtTime(b, tz)}`} />
            ))}
          </div>
        </div>
        <div className="tl-lane summary">
          <div className="tl-label">
            <span className="dot" style={{ ["--k" as string]: "var(--agent)" }} />
            <span className="truncate">Agents · {hm(agentSum)}</span>
          </div>
          <div className="tl-track conc">
            {conc.map((c) => (
              <i
                key={c.a}
                style={{ left: pct(c.a), width: w(c.a, c.b), height: `${(c.n / maxConc) * 24 + 2}px` }}
                title={`${c.n} agent${c.n === 1 ? "" : "s"} running ${fmtTime(c.a, tz)}–${fmtTime(c.b, tz)}`}
              />
            ))}
          </div>
        </div>
        {clipped.map((l) => {
          const label = (
            <>
              <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${l.color || "slate"})`, padding: 0, border: 0, background: "none" }}>
                <span className="sw" />
              </span>
              <span className="truncate">
                <span className="title">{l.label}</span> {l.sub && <span className="sub">{l.sub}</span>}
              </span>
              {l.live && <span className="live" aria-label="running" />}
            </>
          );
          return (
            <div className="tl-lane" key={l.id}>
              {l.href ? (
                <Link className="tl-label" href={l.href}>
                  {label}
                </Link>
              ) : (
                <div className="tl-label">{label}</div>
              )}
              <div className="tl-track">
                {l.attended.map(([a, b]) => (
                  <span key={`t${a}`} className="tl-seg att" style={{ left: pct(a), width: w(a, b) }} />
                ))}
                {l.active.map(([a, b]) => (
                  <span key={`a${a}`} className="tl-seg act" style={{ left: pct(a), width: w(a, b) }} title={`Agent ${fmtTime(a, tz)}–${fmtTime(b, tz)} (${hm(b - a)})`} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="legend" style={{ marginTop: 12 }}>
        <span style={{ ["--k" as string]: "var(--attended)" }}>
          <i /> You at the desk (merged)
        </span>
        <span style={{ ["--k" as string]: "var(--attended-soft)" }}>
          <i /> Session attended
        </span>
        <span style={{ ["--k" as string]: "var(--agent)" }}>
          <i /> Agent working · bar height in the Agents row = how many at once
        </span>
      </div>
    </div>
  );
}

export function ProjectChip({ name, color, href }: { name: string | null; color?: string | null; href?: string }) {
  const style = { ["--swatch" as string]: name ? `var(--sw-${color || "slate"})` : "var(--rule-strong)" };
  const inner = (
    <>
      <span className="sw" />
      {name ?? "Unassigned"}
    </>
  );
  return href ? (
    <Link className="chip" style={style} href={href}>
      {inner}
    </Link>
  ) : (
    <span className="chip" style={style}>
      {inner}
    </span>
  );
}
