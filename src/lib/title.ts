import zlib from "node:zlib";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { sql } from "./db";
import { condenseTranscript } from "./estimate";
import { getSettings, sessionOwner, sessionOwnerSettings } from "./settings";
import { anthropicFor } from "./api-keys";
import { errorInfo, log, withLogContext } from "./log";
import { sessionLogContext } from "./log-store";

/**
 * Session titles, kept apart from estimates: both run when a session ends, and
 * each can be run again on its own. They run where estimates run (on the
 * server, or through Claude Code on the machine). A title the user typed is
 * never replaced automatically.
 */

export const TitleSchema = z.object({ title: z.string().describe("Short title for the session") });
export const TITLE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title"],
  properties: { title: { type: "string" } },
};

export function cleanTitle(raw: string): string {
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/^(title:\s*)/i, "").replace(/^["'“‘`]+|["'”’`]+$/g, "").replace(/\.$/, "").trim();
  if (t.length > 90) t = `${t.slice(0, 87).trimEnd()}…`;
  return t;
}

export async function buildTitlePrompt(sessionId: string): Promise<{ system: string; user: string } | null> {
  const [s] = await sql<{ content: Buffer | null; project_name: string | null; git_remote_norm: string | null; cwd: string | null }[]>`
    select t.content, p.name as project_name, s.git_remote_norm, s.cwd
    from sessions s left join projects p on p.id = s.project_id left join transcripts t on t.session_id = s.id
    where s.id = ${sessionId}`;
  if (!s?.content) return null;
  const log = condenseTranscript(zlib.gunzipSync(s.content).toString("utf8"), 40_000);
  const system =
    "You name coding sessions for a time-tracking report. Read the log of a session in which a person worked with an AI coding agent, " +
    "and write a title that says what was done, like a good commit subject: 3 to 8 words, at most 70 characters, sentence case, " +
    "no quotes, no trailing period, no project or repository name. Prefer the outcome over the first request when they differ.";
  const user = [
    `Project: ${s.project_name ?? "unassigned"}  Repository: ${s.git_remote_norm ?? s.cwd ?? "?"}`,
    "<session_log>",
    log,
    "</session_log>",
    'Return JSON: {"title": "..."}',
  ].join("\n");
  return { system, user };
}

export async function saveTitle(sessionId: string, raw: string) {
  const title = cleanTitle(raw);
  if (!title) throw new Error("empty title");
  await sql`update sessions set title = ${title}, title_source = 'generated', title_status = 'done', title_error = null, title_updated_at = now()
    where id = ${sessionId} and title_source <> 'manual'`;
}

export async function markTitle(sessionId: string, status: "pending" | "running" | "error", error?: string) {
  await sql`update sessions set title_status = ${status}, title_error = ${error ?? null}, title_updated_at = now() where id = ${sessionId}`;
}

/** Parse a title a machine produced with Claude Code. */
export function parseLocalTitle(raw: unknown): string {
  let v = raw;
  if (typeof v === "string") {
    const m = v.match(/\{[\s\S]*\}/);
    v = m ? JSON.parse(m[0]) : { title: v };
  }
  return TitleSchema.parse(v).title;
}

// ---------- server-side ----------

const queue: string[] = [];
let running = false;

export function queueServerTitle(sessionId: string) {
  if (!queue.includes(sessionId)) queue.push(sessionId);
  void drain();
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift() as string;
      const ctx = await sessionLogContext(id).catch(() => ({ sessionId: id }));
      await withLogContext({ ...ctx, route: "server title" }, async () => {
        const started = Date.now();
        try {
          const r = await runServerTitle(id);
          log.info("title saved", { source: "server", ms: Date.now() - started, ...r });
        } catch (e) {
          log.error("title failed on the server", { source: "server", ms: Date.now() - started, error: errorInfo(e) });
          await markTitle(id, "error", e instanceof Error ? e.message : String(e)).catch(() => {});
        }
      });
    }
  } finally {
    running = false;
  }
}

async function runServerTitle(sessionId: string) {
  const owner = await sessionOwner(sessionId);
  const client = await anthropicFor(owner);
  const settings = await getSettings(owner);
  const prompt = await buildTitlePrompt(sessionId);
  if (!prompt) throw new Error("No transcript uploaded for this session yet");
  await markTitle(sessionId, "running");
  const res = await client.beta.messages.parse({
    model: settings.estimateModel || "claude-opus-5-5",
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: prompt.system,
    messages: [{ role: "user", content: prompt.user }],
    output_config: { effort: "low", format: betaZodOutputFormat(TitleSchema) },
  });
  const parsed = res.parsed_output;
  if (!parsed) throw new Error(`Could not read a title (stop reason: ${res.stop_reason})`);
  await saveTitle(sessionId, parsed.title);
  return { model: res.model, input_tokens: res.usage?.input_tokens, output_tokens: res.usage?.output_tokens };
}

/**
 * Give a finished session a title if it still has the first-prompt one.
 * `force` (the "Generate title" action) also replaces generated and typed titles.
 */
export async function maybeQueueTitle(sessionId: string, opts: { force?: boolean } = {}) {
  const settings = await sessionOwnerSettings(sessionId);
  if (settings.estimateMode === "off") return false;
  const [r] = await sql<{ ended: boolean; has_transcript: boolean; title_source: string; title_status: string | null }[]>`
    select s.ended_at is not null as ended, t.session_id is not null as has_transcript, s.title_source, s.title_status
    from sessions s left join transcripts t on t.session_id = s.id where s.id = ${sessionId}`;
  if (!r || !r.has_transcript) return false;
  if (!opts.force) {
    if (!r.ended || r.title_source !== "prompt") return false;
    if (r.title_status === "running" || r.title_status === "error") return false;
  }
  if (opts.force && r.title_source === "manual") await sql`update sessions set title_source = 'prompt' where id = ${sessionId}`;
  if (settings.estimateMode === "server") {
    await markTitle(sessionId, "pending");
    queueServerTitle(sessionId);
  } else await markTitle(sessionId, "pending");
  return true;
}
