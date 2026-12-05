import { dayStart, dayKey, monthRange } from "./time";
import type { Filter, GroupBy } from "./metrics";

export type SP = Record<string, string | string[] | undefined>;

export function list(v: string | string[] | undefined): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : v.split(",")).map((s) => s.trim()).filter(Boolean);
}

export function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** `links` isn't a number: it adds related links to session rows (on the page and in session exports). */
export const MEASURES = ["attended", "agent", "dev", "tokens", "cost", "links"] as const;
export type Measure = (typeof MEASURES)[number];
/** Shown when a link names no measures. The cost estimate is opt-in. */
export const DEFAULT_MEASURES: Measure[] = ["attended", "agent", "dev", "tokens"];

export type ReportParams = {
  from: string;
  to: string;
  tags: string[];
  projects: string[];
  machines: string[];
  measures: Measure[];
  group: GroupBy;
  includeUnassigned: boolean;
  /** One day inside the range that the dashboard is narrowed to (clicked in the chart). */
  day?: string;
};

/** Stands for "no project" in the projects list. */
export const UNASSIGNED = "unassigned";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: string | string[] | undefined) => list(v).filter((x) => UUID.test(x));

export function currentMonth(tz: string) {
  return dayKey(Date.now(), tz).slice(0, 7);
}

/** `tokens`: the user tracks tokens (otherwise the token and cost measures don't exist). `showCost`: cost is on by default. */
export function parseReportParams(sp: SP, tz: string, opts: { tokens?: boolean; showCost?: boolean } = {}): ReportParams {
  const month = one(sp.month) || currentMonth(tz);
  const r = monthRange(month);
  const from = one(sp.from) && /^\d{4}-\d{2}-\d{2}$/.test(one(sp.from) as string) ? (one(sp.from) as string) : r.from;
  const to = one(sp.to) && /^\d{4}-\d{2}-\d{2}$/.test(one(sp.to) as string) ? (one(sp.to) as string) : r.to;
  const allowed = (m: string): m is Measure => (MEASURES as readonly string[]).includes(m) && (opts.tokens || (m !== "tokens" && m !== "cost"));
  const measures = list(sp.measures).filter(allowed);
  const g = one(sp.group);
  const day = one(sp.day);
  return {
    from,
    to,
    tags: ids(sp.tags),
    projects: list(sp.projects).filter((x) => x === UNASSIGNED || UUID.test(x)),
    machines: ids(sp.machines),
    measures: measures.length
      ? measures
      : !opts.tokens
        ? DEFAULT_MEASURES.filter(allowed)
        : opts.showCost
          ? [...DEFAULT_MEASURES, "cost"]
          : [...DEFAULT_MEASURES],
    group: g === "day" || g === "project" || g === "session" || g === "project-day" ? g : "project-day",
    includeUnassigned: list(sp.unassigned).length === 0 || list(sp.unassigned).includes("1"),
    day: day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= from && day <= to ? day : undefined,
  };
}

export function nextDay(key: string) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

export function reportFilter(userId: string, p: ReportParams, tz: string): Filter {
  const from = p.day ?? p.from;
  const to = p.day ?? p.to;
  return {
    userId,
    from: dayStart(from, tz),
    to: dayStart(nextDay(to), tz),
    tagIds: p.tags,
    projectIds: p.projects.filter((x) => x !== UNASSIGNED),
    orUnassigned: p.projects.includes(UNASSIGNED),
    machineIds: p.machines,
    assignedOnly: !p.includeUnassigned,
  };
}

export function reportQuery(p: ReportParams): string {
  const q = new URLSearchParams();
  q.set("from", p.from);
  q.set("to", p.to);
  if (p.tags.length) q.set("tags", p.tags.join(","));
  if (p.projects.length) q.set("projects", p.projects.join(","));
  if (p.machines.length) q.set("machines", p.machines.join(","));
  q.set("measures", p.measures.join(","));
  q.set("group", p.group);
  if (!p.includeUnassigned) q.set("unassigned", "0");
  if (p.day) q.set("day", p.day);
  return q.toString();
}
