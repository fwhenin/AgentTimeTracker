import { HOUR, MINUTE } from "./time";

export function hours(ms: number, digits = 2) {
  return (ms / HOUR).toFixed(digits);
}

export function hm(ms: number) {
  const mins = Math.round(ms / MINUTE);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
}

export function ratio(agentMs: number, attendedMs: number) {
  if (attendedMs <= 0) return agentMs > 0 ? "∞" : "–";
  return (agentMs / attendedMs).toFixed(1);
}

export function fmtTime(d: Date | number, tz: string) {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(d);
}

export function fmtDate(d: Date | number, tz: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: tz }).format(d);
}

export function fmtDayKey(key: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function fmtMonth(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function relTime(d: Date | number | null) {
  if (!d) return "never";
  const diff = Date.now() - new Date(d).getTime();
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < 24 * HOUR) return `${Math.floor(diff / HOUR)} h ago`;
  return `${Math.floor(diff / (24 * HOUR))} d ago`;
}

export function shortPath(p: string | null) {
  if (!p) return "";
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : p;
}

export const SWATCHES = ["sage", "ochre", "clay", "slate", "plum", "teal", "rose", "olive"] as const;
export type Swatch = (typeof SWATCHES)[number];

/** Token counts, compact: 820, 12.3k, 4.1M, 1.2B. */
export function tok(n: number) {
  const a = Math.abs(n);
  const f = (v: number, unit: string) => `${v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1).replace(/\.0$/, "") : v.toFixed(2).replace(/\.?0+$/, "")}${unit}`;
  if (a < 1000) return String(Math.round(n));
  if (a < 1e6) return f(n / 1e3, "k");
  if (a < 1e9) return f(n / 1e6, "M");
  return f(n / 1e9, "B");
}

/** Whole token count with separators, for titles and exports. */
export function tokFull(n: number) {
  return Math.round(n).toLocaleString("en-US");
}

export function usd(n: number) {
  if (n > 0 && n < 0.01) return "<$0.01";
  const digits = Math.abs(n) >= 1000 ? 0 : 2;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
}
