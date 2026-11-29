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

export const MEASURES = ["attended", "agent", "dev"] as const;
export type Measure = (typeof MEASURES)[number];

export type ReportParams = {
  from: string;
  to: string;
  tags: string[];
  projects: string[];
  machines: string[];
  measures: Measure[];
  group: GroupBy;
  includeUnassigned: boolean;
};

export function currentMonth(tz: string) {
  return dayKey(Date.now(), tz).slice(0, 7);
}

export function parseReportParams(sp: SP, tz: string): ReportParams {
  const month = one(sp.month) || currentMonth(tz);
  const r = monthRange(month);
  const from = one(sp.from) && /^\d{4}-\d{2}-\d{2}$/.test(one(sp.from) as string) ? (one(sp.from) as string) : r.from;
  const to = one(sp.to) && /^\d{4}-\d{2}-\d{2}$/.test(one(sp.to) as string) ? (one(sp.to) as string) : r.to;
  const measures = list(sp.measures).filter((m): m is Measure => (MEASURES as readonly string[]).includes(m));
  const g = one(sp.group);
  return {
    from,
    to,
    tags: list(sp.tags),
    projects: list(sp.projects),
    machines: list(sp.machines),
    measures: measures.length ? measures : [...MEASURES],
    group: g === "day" || g === "project" || g === "session" || g === "project-day" ? g : "project-day",
    includeUnassigned: list(sp.unassigned).length === 0 || list(sp.unassigned).includes("1"),
  };
}

export function reportFilter(userId: string, p: ReportParams, tz: string): Filter {
  const [y, m, d] = p.to.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return {
    userId,
    from: dayStart(p.from, tz),
    to: dayStart(next, tz),
    tagIds: p.tags,
    projectIds: p.projects,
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
  return q.toString();
}
