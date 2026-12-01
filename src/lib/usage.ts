import zlib from "node:zlib";
import type postgres from "postgres";
import { z } from "zod";
import { sql } from "./db";
import { log } from "./log";

/**
 * Token usage, read from Claude Code transcripts.
 *
 * Every model reply in a transcript carries the API's usage block (input, output,
 * cache writes and cache reads) and the model. Usage reaches the server two ways,
 * and both land in the same table, merged per reply:
 *   - the hook reads the transcript (and its subagent transcripts) on the computer
 *     after each turn and sends just the counts, so totals stay current;
 *   - when a whole transcript is uploaded, the server reads it too. That also fills
 *     in sessions recorded before token tracking existed.
 */

/** Bump when the parser changes, so stored transcripts are read again. */
export const USAGE_PARSER_VERSION = 1;

export type UsageRecord = {
  /** The API message id (requestId or line uuid when it is missing). */
  id: string;
  ts: string;
  model: string | null;
  input: number;
  output: number;
  cache_write_5m: number;
  cache_write_1h: number;
  cache_read: number;
  subagent: boolean;
};

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** The usage of one transcript line, or null when it has none. Same logic as usageOf() in hook/hook.mjs and hook/install.mjs. */
export function usageOf(o: unknown, subagent = false): UsageRecord | null {
  if (!o || typeof o !== "object") return null;
  const e = o as Record<string, any>;
  // newer Claude Code versions also log a subagent's replies inside the main transcript
  if (e.type === "progress" && e.data?.message?.type === "assistant")
    return usageOf({ ...e.data.message, timestamp: e.data.message.timestamp ?? e.timestamp }, true);
  if (e.type !== "assistant") return null;
  const msg = e.message;
  const u = msg?.usage;
  if (!u || typeof u !== "object") return null;
  if (typeof msg.model === "string" && msg.model.startsWith("<")) return null; // "<synthetic>" replies cost nothing
  const id = [msg.id, e.requestId, e.uuid].find((x) => typeof x === "string" && x);
  const ts = typeof e.timestamp === "string" ? e.timestamp : null;
  if (!id || !ts || Number.isNaN(Date.parse(ts))) return null;
  const cwTotal = n(u.cache_creation_input_tokens);
  const cw1h = n(u.cache_creation?.ephemeral_1h_input_tokens);
  const cw5m = u.cache_creation && typeof u.cache_creation.ephemeral_5m_input_tokens === "number" ? n(u.cache_creation.ephemeral_5m_input_tokens) : Math.max(0, cwTotal - cw1h);
  const r: UsageRecord = {
    id: String(id).slice(0, 200),
    ts,
    model: typeof msg.model === "string" ? msg.model.slice(0, 200) : null,
    input: n(u.input_tokens),
    output: n(u.output_tokens),
    cache_write_5m: cw5m,
    cache_write_1h: cw1h,
    cache_read: n(u.cache_read_input_tokens),
    subagent: subagent || e.isSidechain === true,
  };
  if (!r.input && !r.output && !r.cache_write_5m && !r.cache_write_1h && !r.cache_read) return null;
  return r;
}

/** One record per reply: Claude Code repeats a reply's usage on each of its content blocks. */
export function mergeUsage(records: UsageRecord[]): UsageRecord[] {
  const by = new Map<string, UsageRecord>();
  for (const r of records) {
    const p = by.get(r.id);
    if (!p) {
      by.set(r.id, { ...r });
      continue;
    }
    p.input = Math.max(p.input, r.input);
    p.output = Math.max(p.output, r.output);
    p.cache_write_5m = Math.max(p.cache_write_5m, r.cache_write_5m);
    p.cache_write_1h = Math.max(p.cache_write_1h, r.cache_write_1h);
    p.cache_read = Math.max(p.cache_read, r.cache_read);
    p.subagent = p.subagent || r.subagent;
    p.model = p.model ?? r.model;
    if (r.ts < p.ts) p.ts = r.ts;
  }
  return [...by.values()];
}

export function parseTranscriptUsage(text: string, opts: { subagent?: boolean } = {}): UsageRecord[] {
  const out: UsageRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const r = usageOf(o, opts.subagent);
    if (r) out.push(r);
  }
  return mergeUsage(out);
}

const count = z.number().int().min(0).max(1e9);
export const UsageBody = z.object({
  session_id: z.string().min(1).max(200),
  records: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        ts: z.string().max(64),
        model: z.string().max(200).nullish(),
        input: count,
        output: count,
        cache_write_5m: count,
        cache_write_1h: count,
        cache_read: count,
        subagent: z.boolean().optional(),
      }),
    )
    .max(20_000),
});

/**
 * Store replies for a session. Safe to repeat: a reply already stored for this owner is
 * only raised to the larger counts, never moved to another session. Returns how many
 * replies were new or changed.
 */
export async function recordUsage(sessionId: string, userId: string | null, records: UsageRecord[], db: postgres.Sql = sql): Promise<number> {
  const now = Date.now();
  const rows = mergeUsage(records.filter((r) => !Number.isNaN(Date.parse(r.ts))));
  if (!rows.length) return 0;
  let changed = 0;
  for (let i = 0; i < rows.length; i += 2000) {
    const part = rows.slice(i, i + 2000);
    // a machine clock far in the future would distort reports; clamp it like events
    const ts = part.map((r) => new Date(Math.min(Date.parse(r.ts), now + 5 * 60_000)).toISOString());
    const res = await db`
      insert into token_usage (user_id, message_key, session_id, ts, model, subagent,
        input_tokens, output_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cache_read_tokens)
      select ${userId}::uuid, k, ${sessionId}::uuid, t, m, sa, i, o, w5, w1, r
      from unnest(${part.map((r) => r.id)}::text[], ${ts}::timestamptz[], ${part.map((r) => r.model ?? null)}::text[],
        ${part.map((r) => !!r.subagent)}::boolean[], ${part.map((r) => r.input)}::bigint[], ${part.map((r) => r.output)}::bigint[],
        ${part.map((r) => r.cache_write_5m)}::bigint[], ${part.map((r) => r.cache_write_1h)}::bigint[], ${part.map((r) => r.cache_read)}::bigint[])
        as x(k, t, m, sa, i, o, w5, w1, r)
      on conflict ((coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid)), message_key) do update set
        input_tokens = greatest(token_usage.input_tokens, excluded.input_tokens),
        output_tokens = greatest(token_usage.output_tokens, excluded.output_tokens),
        cache_write_5m_tokens = greatest(token_usage.cache_write_5m_tokens, excluded.cache_write_5m_tokens),
        cache_write_1h_tokens = greatest(token_usage.cache_write_1h_tokens, excluded.cache_write_1h_tokens),
        cache_read_tokens = greatest(token_usage.cache_read_tokens, excluded.cache_read_tokens),
        model = coalesce(token_usage.model, excluded.model),
        subagent = token_usage.subagent or excluded.subagent
      where excluded.input_tokens > token_usage.input_tokens or excluded.output_tokens > token_usage.output_tokens
        or excluded.cache_write_5m_tokens > token_usage.cache_write_5m_tokens or excluded.cache_write_1h_tokens > token_usage.cache_write_1h_tokens
        or excluded.cache_read_tokens > token_usage.cache_read_tokens
        or (token_usage.model is null and excluded.model is not null) or (excluded.subagent and not token_usage.subagent)
      returning 1`;
    changed += res.length;
  }
  // one touch per batch: it sends the live update to open pages
  if (changed) await db`update sessions set usage_updated_at = now() where id = ${sessionId}`;
  return changed;
}

/**
 * Token tracking is a per-user setting, off by default. While it's off nothing is stored:
 * counts the hook sends are dropped and transcripts are left unread, so turning it on
 * later fills in from the transcripts already on the server.
 * (Read here directly: settings.ts imports this file for the default prices.)
 */
export async function tracksTokens(userId: string | null, db: postgres.Sql = sql): Promise<boolean> {
  if (!userId) return false;
  const [r] = await db<{ on: boolean }[]>`select value = 'true'::jsonb as on from settings where user_id = ${userId} and key = 'trackTokens'`;
  return !!r?.on;
}

/** SQL condition: the owner of session `s` has token tracking on. */
const ownerTracks = () => sql`exists (select 1 from settings st where st.user_id = s.user_id and st.key = 'trackTokens' and st.value = 'true'::jsonb)`;

/** Read the uploaded transcript of a session and store its usage (only for owners who track tokens). */
export async function parseStoredTranscript(sessionId: string): Promise<number> {
  const [t] = await sql<{ content: Buffer; user_id: string | null }[]>`
    select t.content, s.user_id from transcripts t join sessions s on s.id = t.session_id
    where t.session_id = ${sessionId} and ${ownerTracks()}`;
  if (!t) return 0;
  let changed = 0;
  try {
    const text = zlib.gunzipSync(t.content).toString("utf8");
    changed = await recordUsage(sessionId, t.user_id, parseTranscriptUsage(text));
  } catch (e) {
    log.warn("transcript usage could not be read", { sessionId, error: e instanceof Error ? e.message : String(e) });
  }
  await sql`update transcripts set usage_parsed = ${USAGE_PARSER_VERSION} where session_id = ${sessionId}`;
  return changed;
}

/**
 * Background: read transcripts not read yet (stored before the owner turned token tracking
 * on, or by an older parser). `userId` limits it to one user, right after they turn it on.
 */
export async function backfillUsage(limit = 200, userId?: string): Promise<number> {
  const rows = await sql<{ session_id: string }[]>`
    select t.session_id from transcripts t join sessions s on s.id = t.session_id
    where t.usage_parsed is distinct from ${USAGE_PARSER_VERSION} and ${ownerTracks()}
      ${userId ? sql`and s.user_id = ${userId}` : sql``}
    order by t.uploaded_at desc limit ${limit}`;
  for (const r of rows) await parseStoredTranscript(r.session_id);
  if (rows.length) log.info("token usage read from stored transcripts", { transcripts: rows.length });
  return rows.length;
}

// ---------- prices ----------

/** US dollars per million tokens. `model` matches a model id by prefix; the longest match wins. */
export type PriceRow = { model: string; input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number };

const row = (model: string, input: number, output: number, cacheRead: number): PriceRow => ({
  model,
  input,
  output,
  cacheWrite5m: Math.round(input * 1.25 * 1000) / 1000,
  cacheWrite1h: input * 2,
  cacheRead,
});

/** Anthropic API list prices (first-party), November 2026. Editable in Settings. */
export const DEFAULT_PRICES: PriceRow[] = [
  row("claude-fable-5-2", 8, 40, 0.2),
  row("claude-mythos-5-2", 8, 40, 0.2),
  row("claude-fable-5-1", 10, 50, 0.25),
  row("claude-mythos-5-1", 10, 50, 0.25),
  row("claude-fable-5", 10, 50, 1),
  row("claude-mythos-5", 10, 50, 1),
  row("claude-opus-5-5", 4, 20, 0.2),
  row("claude-opus-5", 5, 25, 0.5),
  row("claude-opus-4-8", 5, 25, 0.5),
  row("claude-opus-4-7", 5, 25, 0.5),
  row("claude-opus-4-6", 5, 25, 0.5),
  row("claude-opus-4-5", 5, 25, 0.5),
  row("claude-opus-4-1", 15, 75, 1.5),
  row("claude-opus-4", 15, 75, 1.5),
  row("claude-sonnet-5-5", 2, 10, 0.1),
  row("claude-sonnet-5", 2, 10, 0.2),
  row("claude-sonnet-4-6", 3, 15, 0.3),
  row("claude-sonnet-4-5", 3, 15, 0.3),
  row("claude-sonnet-4", 3, 15, 0.3),
  row("claude-3-7-sonnet", 3, 15, 0.3),
  row("claude-3-5-sonnet", 3, 15, 0.3),
  row("claude-haiku-5-5", 0.1, 0.5, 0.01),
  row("claude-haiku-4-5", 1, 5, 0.1),
  row("claude-3-5-haiku", 0.8, 4, 0.08),
  row("claude-3-haiku", 0.25, 1.25, 0.03),
  row("claude-3-opus", 15, 75, 1.5),
];

/** "us.anthropic.claude-sonnet-4-5-20250929-v1:0" and "claude-opus-4-8[1m]" both come down to the plain id. */
export function normalizeModel(model: string) {
  return model
    .toLowerCase()
    .trim()
    .replace(/^(?:[a-z]{2,6}\.)?anthropic\./, "")
    .replace(/\[[^\]]*\]$/, "")
    .replace(/@.*$/, "")
    .replace(/-v\d+(?::\d+)?$/, "");
}

export function priceFor(model: string | null, table: PriceRow[]): PriceRow | null {
  if (!model) return null;
  const m = normalizeModel(model);
  let best: PriceRow | null = null;
  for (const p of table) {
    const k = normalizeModel(p.model);
    if (!k || !m.startsWith(k)) continue;
    if (!best || k.length > normalizeModel(best.model).length) best = p;
  }
  return best;
}

// ---------- totals ----------

export type TokenCounts = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number };

export type TokenTotals = TokenCounts & {
  /** Estimated API cost in US dollars of the priced replies. */
  costUsd: number;
  /** Tokens from models with no price in the table (left out of the cost). */
  unpricedTokens: number;
};

export function emptyTokens(): TokenTotals {
  return { input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, costUsd: 0, unpricedTokens: 0 };
}

export const cacheWrite = (t: TokenCounts) => t.cacheWrite5m + t.cacheWrite1h;
/** Everything the model read: fresh input plus cache writes and reads. */
export const inputAll = (t: TokenCounts) => t.input + t.cacheWrite5m + t.cacheWrite1h + t.cacheRead;
export const tokensAll = (t: TokenCounts) => inputAll(t) + t.output;

export function costOf(c: TokenCounts, p: PriceRow) {
  return (c.input * p.input + c.output * p.output + c.cacheWrite5m * p.cacheWrite5m + c.cacheWrite1h * p.cacheWrite1h + c.cacheRead * p.cacheRead) / 1e6;
}

/** Add one model's counts to a total, pricing them with the table. */
export function addUsage(into: TokenTotals, c: TokenCounts & { model: string | null }, table: PriceRow[]) {
  into.input += c.input;
  into.output += c.output;
  into.cacheWrite5m += c.cacheWrite5m;
  into.cacheWrite1h += c.cacheWrite1h;
  into.cacheRead += c.cacheRead;
  const p = priceFor(c.model, table);
  if (p) into.costUsd += costOf(c, p);
  else into.unpricedTokens += tokensAll(c);
  return into;
}

export function sumTokens(into: TokenTotals, t: TokenTotals) {
  into.input += t.input;
  into.output += t.output;
  into.cacheWrite5m += t.cacheWrite5m;
  into.cacheWrite1h += t.cacheWrite1h;
  into.cacheRead += t.cacheRead;
  into.costUsd += t.costUsd;
  into.unpricedTokens += t.unpricedTokens;
  return into;
}

export type UsageRow = TokenCounts & { sessionId: string; day: string; model: string | null; subagent: boolean };

/** Usage of these sessions inside [from, to), per session, local day, model and main/subagent. */
export async function loadUsage(userId: string, sessionIds: string[], from: number, to: number, tz: string): Promise<UsageRow[]> {
  if (!sessionIds.length) return [];
  return sql<UsageRow[]>`
    select session_id as "sessionId", to_char(ts at time zone ${tz}, 'YYYY-MM-DD') as day, model, subagent,
      sum(input_tokens)::float8 as input, sum(output_tokens)::float8 as output,
      sum(cache_write_5m_tokens)::float8 as "cacheWrite5m", sum(cache_write_1h_tokens)::float8 as "cacheWrite1h",
      sum(cache_read_tokens)::float8 as "cacheRead"
    from token_usage
    where user_id = ${userId} and session_id = any(${sessionIds}::uuid[]) and ts >= ${new Date(from)} and ts < ${new Date(to)}
    group by 1, 2, 3, 4`;
}
