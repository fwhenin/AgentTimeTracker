/**
 * Structured server logs.
 *
 * Every line is one JSON object on stdout (so `docker logs` and any log shipper can read it) and is also kept in
 * the app_logs table for the Logs page. Lines carry who and what they are about: the user, the computer, the
 * Claude Code session id and the request. They never carry transcripts, prompts, keys or other secrets: fields
 * whose names look sensitive are dropped, and long strings are cut.
 *
 *   LOG_LEVEL           debug | info (default) | warn | error
 *   LOG_RETENTION_DAYS  how long the Logs page keeps lines (default 14, 0 keeps nothing in the database)
 */
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

type Sink = (e: LogEntry) => void;
export type LogLevel = "debug" | "info" | "warn" | "error";
export const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];
const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogContext = {
  requestId?: string;
  userId?: string | null;
  machineId?: string | null;
  machineName?: string | null;
  /** Claude Code's own session id. */
  claudeSession?: string | null;
  /** This app's id for the session. */
  sessionId?: string | null;
  route?: string;
};

export type LogEntry = {
  ts: string;
  level: LogLevel;
  msg: string;
  user_id?: string;
  machine_id?: string;
  machine?: string;
  claude_session?: string;
  session_id?: string;
  request_id?: string;
  route?: string;
  data?: Record<string, unknown>;
};

// Next.js may load this module more than once (instrumentation and each route bundle), so the context store and
// the database sink live on globalThis to be shared by every copy.
const g = globalThis as unknown as { __attLogStore?: AsyncLocalStorage<LogContext>; __attLogSink?: Sink | null };
const store = (g.__attLogStore ??= new AsyncLocalStorage<LogContext>());

export function minLevel(): LogLevel {
  const v = (process.env.LOG_LEVEL || "").trim().toLowerCase();
  return (LEVELS as string[]).includes(v) ? (v as LogLevel) : "info";
}

export function enabled(level: LogLevel) {
  return RANK[level] >= RANK[minLevel()];
}

export function newRequestId() {
  return crypto.randomBytes(6).toString("base64url");
}

/** Run `fn` with a fresh context. Work it starts (even fire-and-forget) inherits it. */
export function withLogContext<T>(ctx: LogContext, fn: () => T): T {
  return store.run({ ...ctx }, fn);
}

/** Add to the current context, e.g. once a route knows which session a request is about. */
export function addLogContext(ctx: Partial<LogContext>) {
  const cur = store.getStore();
  if (cur) Object.assign(cur, ctx);
}

export function currentLogContext(): LogContext {
  return { ...(store.getStore() ?? {}) };
}

// ---------- keeping private data out ----------

/** Field names that may hold content or credentials. Their values are never written. */
const SENSITIVE = /(key|secret|token|password|passwd|authorization|cookie|prompt|transcript|content|message_body|body|email|cwd|path|diff)/i;
/** Names allowed even though they match SENSITIVE: they only ever hold counts, ids or kinds. */
const ALLOWED = new Set(["key_source", "prompt_count", "transcript_bytes", "input_tokens", "output_tokens", "has_key"]);
const MAX_STRING = 300;
const MAX_DEPTH = 3;

export function scrub(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    const v = redactText(value);
    return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v;
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return errorInfo(value);
  if (depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (SENSITIVE.test(k) && !ALLOWED.has(k)) continue;
      out[k] = scrub(v, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, MAX_STRING);
}

/** Anthropic keys and our machine keys, in case one ever shows up inside an error message. */
const SECRET_IN_TEXT = /(sk-ant-[A-Za-z0-9_-]+|att_[A-Za-z0-9_-]{8,}|Bearer\s+\S+)/g;

export function redactText(s: string) {
  return s.replace(SECRET_IN_TEXT, "[redacted]");
}

export function errorInfo(e: unknown): Record<string, unknown> {
  if (!(e instanceof Error)) return { message: redactText(String(e)).slice(0, MAX_STRING) };
  const out: Record<string, unknown> = { name: e.name, message: redactText(e.message).slice(0, MAX_STRING) };
  const status = (e as { status?: unknown }).status;
  if (typeof status === "number") out.status = status;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") out.code = code;
  // A few frames say where it happened without dumping data.
  if (e.stack) out.stack = e.stack.split("\n").slice(1, 6).map((l) => l.trim());
  return out;
}

// ---------- writing ----------

/** The database sink registers itself once the app has a database (see log-store.ts). */
export function setDbSink(s: Sink | null) {
  g.__attLogSink = s;
}

export function buildEntry(level: LogLevel, msg: string, fields: Record<string, unknown> | undefined, ctx: LogContext): LogEntry {
  const data = fields ? (scrub(fields) as Record<string, unknown>) : undefined;
  const e: LogEntry = { ts: new Date().toISOString(), level, msg };
  if (ctx.userId) e.user_id = ctx.userId;
  if (ctx.machineId) e.machine_id = ctx.machineId;
  if (ctx.machineName) e.machine = ctx.machineName;
  if (ctx.claudeSession) e.claude_session = ctx.claudeSession;
  if (ctx.sessionId) e.session_id = ctx.sessionId;
  if (ctx.requestId) e.request_id = ctx.requestId;
  if (ctx.route) e.route = ctx.route;
  if (data && Object.keys(data).length) e.data = data;
  return e;
}

function write(level: LogLevel, msg: string, fields?: Record<string, unknown>) {
  if (!enabled(level)) return;
  // Fields named after context keys override the context for this one line (e.g. a sweep naming a session).
  const ctx = currentLogContext();
  let rest = fields;
  if (fields) {
    rest = { ...fields };
    for (const k of ["userId", "machineId", "machineName", "claudeSession", "sessionId"] as const) {
      if (k in rest) {
        (ctx as Record<string, unknown>)[k] = rest[k];
        delete rest[k];
      }
    }
  }
  const entry = buildEntry(level, msg, rest, ctx);
  const line = JSON.stringify(entry);
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
  try {
    g.__attLogSink?.(entry);
  } catch {
    /* logging must never break the request */
  }
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => write("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => write("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => write("error", msg, fields),
};
