import { TZDate } from "@date-fns/tz";
import { addDays, startOfDay } from "date-fns";

/** Half-open interval in epoch milliseconds. */
export type Interval = [number, number];

export type TimelineEvent = {
  ts: number;
  type: string;
  notificationType?: string | null;
};

export type SessionTimeline = {
  /** Spans where the agent was working on a turn (prompt → stop), minus permission waits longer than the idle cutoff. */
  active: Interval[];
  /** Spans where the person was plausibly at the desk: activity with idle gaps over the cutoff removed. */
  attended: Interval[];
};

export const DEFAULT_IDLE_CUTOFF_MINUTES = 15;

const TURN_START = new Set(["UserPromptSubmit"]);
const TURN_END = new Set(["Stop", "StopFailure"]);
const WAIT_START = new Set(["PermissionRequest"]);

function isWaitStart(e: TimelineEvent) {
  if (WAIT_START.has(e.type)) return true;
  return e.type === "Notification" && e.notificationType === "permission_prompt";
}

/** Sort, merge overlapping/adjacent intervals. */
export function union(intervals: Interval[]): Interval[] {
  const xs = intervals.filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  const out: Interval[] = [];
  for (const [a, b] of xs) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Remove `cut` intervals from `base` intervals. Both may be unsorted. */
export function subtract(base: Interval[], cut: Interval[]): Interval[] {
  const cuts = union(cut);
  const out: Interval[] = [];
  for (const [a0, b] of union(base)) {
    let a = a0;
    for (const [c, d] of cuts) {
      if (d <= a || c >= b) continue;
      if (c > a) out.push([a, c]);
      a = Math.max(a, d);
      if (a >= b) break;
    }
    if (a < b) out.push([a, b]);
  }
  return out;
}

export function clip(intervals: Interval[], from: number, to: number): Interval[] {
  const out: Interval[] = [];
  for (const [a, b] of intervals) {
    const x = Math.max(a, from);
    const y = Math.min(b, to);
    if (y > x) out.push([x, y]);
  }
  return out;
}

export function total(intervals: Interval[]): number {
  let t = 0;
  for (const [a, b] of intervals) t += b - a;
  return t;
}

/**
 * Turn raw hook events for one session into active and attended spans.
 *
 * - A turn runs from UserPromptSubmit to Stop. If a turn never gets a Stop (the
 *   person interrupted it), it ends at the last event seen before the next prompt.
 * - Time between a permission request and the next event is the agent waiting on
 *   the person, so it is not active time (it still counts as attended).
 * - Attended time joins consecutive events whose gap is at most the idle cutoff,
 *   plus every active span (a long tool call with no events is still attended).
 * - When `now` is given and the session is still live (last event within the
 *   cutoff and not ended), the open spans extend to `now`.
 */
export function computeTimeline(
  rawEvents: TimelineEvent[],
  opts: { idleCutoffMs: number; now?: number; ended?: boolean },
): SessionTimeline {
  const events = [...rawEvents].sort((a, b) => a.ts - b.ts);
  if (events.length === 0) return { active: [], attended: [] };
  const cutoff = opts.idleCutoffMs;
  const lastTs = events[events.length - 1].ts;
  const live = !opts.ended && opts.now !== undefined && opts.now - lastTs <= cutoff && opts.now >= lastTs;

  const turns: Interval[] = [];
  const waits: Interval[] = [];
  let turnStart: number | null = null;
  let prevTs: number | null = null;
  let waitStart: number | null = null;

  for (const e of events) {
    if (waitStart !== null && e.ts > waitStart) {
      waits.push([waitStart, e.ts]);
      waitStart = null;
    }
    if (TURN_START.has(e.type)) {
      if (turnStart !== null && prevTs !== null) turns.push([turnStart, prevTs]);
      turnStart = e.ts;
    } else if (TURN_END.has(e.type)) {
      if (turnStart !== null) turns.push([turnStart, e.ts]);
      turnStart = null;
      waitStart = null;
    } else if (e.type === "SessionEnd") {
      if (turnStart !== null && prevTs !== null) turns.push([turnStart, prevTs]);
      turnStart = null;
      waitStart = null;
    } else if (isWaitStart(e) && turnStart !== null) {
      waitStart = e.ts;
    }
    prevTs = e.ts;
  }
  if (turnStart !== null) {
    turns.push([turnStart, live ? (opts.now as number) : lastTs]);
  }
  if (waitStart !== null) waits.push([waitStart, live ? (opts.now as number) : lastTs]);

  // A permission wait runs from the prompt to the next event, which is usually the tool
  // finishing, so it also holds the tool's run time once approved. Hooks can't tell the
  // two apart. Short waits are mostly the tool working, so they stay agent time; only a
  // wait longer than the idle cutoff (you were away) comes out.
  const active = subtract(
    turns,
    waits.filter(([a, b]) => b - a > cutoff),
  );

  const joined: Interval[] = [];
  for (let i = 1; i < events.length; i++) {
    const a = events[i - 1].ts;
    const b = events[i].ts;
    if (b - a <= cutoff) joined.push([a, b]);
  }
  if (live) joined.push([lastTs, opts.now as number]);
  const attended = union([...joined, ...turns]);

  return { active, attended };
}

// ---------- calendar helpers ----------

/** YYYY-MM-DD for an instant in a time zone. */
export function dayKey(ms: number, tz: string): string {
  const d = new TZDate(ms, tz);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Start of the local day (epoch ms) that contains `ms`. */
export function startOfLocalDay(ms: number, tz: string): number {
  return startOfDay(new TZDate(ms, tz)).getTime();
}

/** Epoch ms of local midnight for a YYYY-MM-DD in a time zone. */
export function dayStart(key: string, tz: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new TZDate(y, m - 1, d, 0, 0, 0, tz).getTime();
}

export function nextDayStart(ms: number, tz: string): number {
  return addDays(startOfDay(new TZDate(ms, tz)), 1).getTime();
}

/** Split intervals at local midnights; returns ms per day key. */
export function perDay(intervals: Interval[], tz: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [a0, b] of intervals) {
    let a = a0;
    while (a < b) {
      const next = Math.min(nextDayStart(a, tz), b);
      const k = dayKey(a, tz);
      out.set(k, (out.get(k) ?? 0) + (next - a));
      a = next;
    }
  }
  return out;
}

/** Every YYYY-MM-DD from `from` to `to` inclusive. */
export function daysInRange(fromKey: string, toKey: string): string[] {
  const out: string[] = [];
  const [y, m, d] = fromKey.split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 400; i++) {
    const k = cur.toISOString().slice(0, 10);
    if (k > toKey) break;
    out.push(k);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

export const HOUR = 3_600_000;
export const MINUTE = 60_000;
