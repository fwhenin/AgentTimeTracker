import zlib from "node:zlib";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { sql } from "./db";
import { getSettings, sessionOwner, sessionOwnerSettings } from "./settings";
import { anthropicFor } from "./api-keys";
import { errorInfo, log, withLogContext } from "./log";
import { sessionLogContext } from "./log-store";
import { HOUR } from "./time";
import { loadSessionTimelines } from "./metrics";
import { LINKS_INSTRUCTIONS, LINK_KINDS, extractLinks, linksForPrompt } from "./links";
import { saveSummaryLinks } from "./session-links";

const LinkSchema = z.object({
  ref: z.string().describe("The link's ref exactly as listed among the candidates"),
  type: z.enum(["pr", "issue", "doc", "other"]).describe("pr, issue, doc or other"),
  title: z.string().describe("Short title from the log, or empty"),
  note: z.string().describe("One line on how the link relates to the work"),
});

export const EstimateSchema = z.object({
  hours: z.number().describe("Best estimate of developer hours for the work done in this session"),
  low_hours: z.number().describe("Optimistic end of the range"),
  high_hours: z.number().describe("Pessimistic end of the range"),
  confidence: z.enum(["low", "medium", "high"]),
  summary: z.string().describe("One or two sentences on what was accomplished"),
  tasks: z
    .array(z.object({ task: z.string(), hours: z.number(), notes: z.string() }))
    .describe("Breakdown of the work into tasks a developer would do, with hours each"),
  rationale: z.string().describe("Why this estimate: what drives it up or down"),
  links: z.array(LinkSchema).describe("Related links picked from the candidates, most important first"),
});
export type Estimate = z.infer<typeof EstimateSchema>;

export const ESTIMATE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["hours", "low_hours", "high_hours", "confidence", "summary", "tasks", "rationale", "links"],
  properties: {
    hours: { type: "number" },
    low_hours: { type: "number" },
    high_hours: { type: "number" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    summary: { type: "string" },
    tasks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["task", "hours", "notes"],
        properties: { task: { type: "string" }, hours: { type: "number" }, notes: { type: "string" } },
      },
    },
    rationale: { type: "string" },
    links: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "type", "title", "note"],
        properties: {
          ref: { type: "string" },
          type: { type: "string", enum: LINK_KINDS },
          title: { type: "string" },
          note: { type: "string" },
        },
      },
    },
  },
};

/** Estimates from older prompts (or a model that skipped the field) have no links. */
const LocalEstimateSchema = EstimateSchema.extend({ links: z.array(LinkSchema).optional().default([]) });

export const DEFAULT_GUIDANCE =
  "Estimate for an experienced professional developer who knows the language and framework and is already deeply familiar with this codebase. " +
  "Include the time they would realistically spend reading code, designing, writing, debugging, testing and reviewing their own changes. " +
  "Do not include meetings or waiting on other people.";

// ---------- transcript condensing ----------

type Block = { type?: string; text?: string; name?: string; input?: Record<string, unknown>; content?: unknown; is_error?: boolean };

function clipText(s: string, n: number) {
  const t = s.replace(/\s+\n/g, "\n").trim();
  return t.length > n ? `${t.slice(0, n)} […${t.length - n} more chars]` : t;
}

function toolLine(b: Block): string {
  const i = b.input || {};
  const pick = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : "");
  const detail =
    pick("command") || pick("file_path") || pick("path") || pick("pattern") || pick("url") || pick("description") || pick("prompt");
  return `TOOL ${b.name ?? "?"}${detail ? `: ${clipText(detail, 240)}` : ""}`;
}

/**
 * Turn a Claude Code JSONL transcript into a compact, readable log for the model.
 * The transcript format is internal to Claude Code, so this parser is defensive:
 * it only relies on `type`, `message.role` and `message.content`.
 */
export function condenseTranscript(jsonl: string, budget = 120_000): string {
  const lines: { text: string; important: boolean }[] = [];
  for (const raw of jsonl.split("\n")) {
    if (!raw.trim()) continue;
    let e: { type?: string; isMeta?: boolean; message?: { role?: string; content?: unknown }; summary?: string };
    try {
      e = JSON.parse(raw);
    } catch {
      continue;
    }
    if (e.type === "summary" && e.summary) {
      lines.push({ text: `SUMMARY: ${clipText(e.summary, 1000)}`, important: true });
      continue;
    }
    if (e.isMeta || !e.message) continue;
    const role = e.message.role ?? e.type;
    const content = e.message.content;
    if (typeof content === "string") {
      if (role === "user") lines.push({ text: `USER: ${clipText(content, 3000)}`, important: true });
      else lines.push({ text: `ASSISTANT: ${clipText(content, 1500)}`, important: false });
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const b of content as Block[]) {
      if (b.type === "text" && b.text) {
        if (role === "user") lines.push({ text: `USER: ${clipText(b.text, 3000)}`, important: true });
        else lines.push({ text: `ASSISTANT: ${clipText(b.text, 1500)}`, important: false });
      } else if (b.type === "tool_use") {
        lines.push({ text: toolLine(b), important: false });
      } else if (b.type === "tool_result" && b.is_error) {
        const c = typeof b.content === "string" ? b.content : "";
        lines.push({ text: `TOOL ERROR: ${clipText(c, 300)}`, important: false });
      }
    }
  }
  const joined = lines.map((l) => l.text).join("\n");
  if (joined.length <= budget) return joined;
  // Keep every user message; keep the start and end of everything else.
  const imp = lines.filter((l) => l.important).reduce((n, l) => n + l.text.length + 1, 0);
  const room = Math.max(budget - imp, budget / 3);
  const others = lines.map((l, i) => (l.important ? -1 : i)).filter((i) => i >= 0);
  const keep = new Set<number>();
  let lo = 0;
  let hi = others.length - 1;
  let used = 0;
  while (lo <= hi && used < room) {
    keep.add(others[lo]);
    used += lines[others[lo]].text.length + 1;
    lo++;
    if (lo <= hi && used < room) {
      keep.add(others[hi]);
      used += lines[others[hi]].text.length + 1;
      hi--;
    }
  }
  const out: string[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (l.important || keep.has(i)) {
      if (skipped) out.push(`[… ${skipped} tool calls and messages omitted …]`);
      skipped = 0;
      out.push(l.text);
    } else skipped++;
  });
  if (skipped) out.push(`[… ${skipped} tool calls and messages omitted …]`);
  return out.join("\n");
}

// ---------- prompt ----------

export type DiffStats = {
  files_changed?: number;
  insertions?: number;
  deletions?: number;
  commits?: number;
  files?: { path: string; added: number; removed: number }[];
};

export async function buildEstimatePrompt(sessionId: string): Promise<{ system: string; user: string } | null> {
  const settings = await sessionOwnerSettings(sessionId);
  const rows = await sql<
    {
      id: string;
      cwd: string | null;
      git_remote_norm: string | null;
      git_branch: string | null;
      diff_stats: DiffStats | null;
      project_name: string | null;
      started_at: Date;
      ended_at: Date | null;
      content: Buffer | null;
      user_id: string;
      project_guidance: string | null;
    }[]
  >`select s.id, s.user_id, p.estimate_guidance as project_guidance, s.cwd, s.git_remote_norm, s.git_branch, s.diff_stats, p.name as project_name, s.started_at, s.ended_at, t.content
    from sessions s left join projects p on p.id = s.project_id left join transcripts t on t.session_id = s.id
    where s.id = ${sessionId}`;
  const s = rows[0];
  if (!s || !s.content) return null;
  const jsonl = zlib.gunzipSync(s.content).toString("utf8");
  const log = condenseTranscript(jsonl);
  const candidates = linksForPrompt(extractLinks(jsonl, { branch: s.git_branch, remote: s.git_remote_norm }));
  const [tl] = await loadSessionTimelines(s.user_id, [sessionId]);
  const activeH = tl ? (tl.activeMs / HOUR).toFixed(2) : "?";
  const attendedH = tl ? (tl.attendedMs / HOUR).toFixed(2) : "?";
  const d = s.diff_stats;
  const files = (d?.files ?? []).slice(0, 120).map((f) => `  ${f.path} +${f.added} -${f.removed}`).join("\n");

  const system =
    "You estimate software development effort. Given a log of a coding session in which an AI agent did the work, " +
    "estimate how long the same work would take a human developer working without an AI agent. " +
    "Judge the work by what was actually achieved (the final changes), not by how many attempts the agent made. " +
    "Be realistic rather than generous: small edits are minutes, not hours. Express all numbers in hours (0.25 = 15 minutes). " +
    "Developer profile: " +
    (s.project_guidance || settings.estimateGuidance || DEFAULT_GUIDANCE);

  const user = [
    `Project: ${s.project_name ?? "unassigned"}`,
    `Repository: ${s.git_remote_norm ?? "none"}  Branch: ${s.git_branch ?? "?"}`,
    `Folder: ${s.cwd ?? "?"}`,
    `Agent active time: ${activeH} h. Wall-clock attended time: ${attendedH} h.`,
    d
      ? `Git changes during the session: ${d.files_changed ?? 0} files, +${d.insertions ?? 0} -${d.deletions ?? 0} lines, ${d.commits ?? 0} commits.\n${files}`
      : "Git changes: not available.",
    "",
    "Session log (USER = the person, ASSISTANT = the agent, TOOL = actions the agent took):",
    "<session_log>",
    log,
    "</session_log>",
    "",
    "Candidate links found in the session (ref | type guess | how it appeared | where it appeared):",
    "<candidate_links>",
    candidates || "(none)",
    "</candidate_links>",
    LINKS_INSTRUCTIONS,
    "",
    "Return the estimate as JSON with: hours, low_hours, high_hours, confidence (low|medium|high), summary, tasks (task, hours, notes), rationale, links (ref, type, title, note).",
  ].join("\n");
  return { system, user };
}

// ---------- persistence ----------

export async function saveEstimate(sessionId: string, est: Estimate, source: "server" | "local", model: string | null) {
  // the links are saved whether or not the user has edited the hours
  if (est.links) await saveSummaryLinks(sessionId, est.links);
  await sql`insert into estimates (session_id, status, source, hours, low_hours, high_hours, confidence, summary, tasks, rationale, model, error, updated_at)
    values (${sessionId}, 'done', ${source}, ${est.hours}, ${est.low_hours}, ${est.high_hours}, ${est.confidence}, ${est.summary},
      ${sql.json(est.tasks)}, ${est.rationale}, ${model}, null, now())
    on conflict (session_id) do update set status = 'done', source = excluded.source, hours = excluded.hours,
      low_hours = excluded.low_hours, high_hours = excluded.high_hours, confidence = excluded.confidence,
      summary = excluded.summary, tasks = excluded.tasks, rationale = excluded.rationale, model = excluded.model,
      error = null, edited = false, original_hours = null, updated_at = now()
    where estimates.edited = false or estimates.status <> 'done'`;
}

export async function markEstimate(sessionId: string, status: "pending" | "running" | "error", source: string | null, error?: string) {
  await sql`insert into estimates (session_id, status, source, error, updated_at) values (${sessionId}, ${status}, ${source}, ${error ?? null}, now())
    on conflict (session_id) do update set status = excluded.status, source = coalesce(excluded.source, estimates.source),
      error = excluded.error, updated_at = now()
    where estimates.edited = false`;
}

// ---------- server-side estimator ----------

const queue: string[] = [];
let running = false;

export function queueServerEstimate(sessionId: string) {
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
      await withLogContext({ ...ctx, route: "server estimate" }, async () => {
        const started = Date.now();
        log.info("estimate started on the server", { source: "server" });
        try {
          const r = await runServerEstimate(id);
          log.info("estimate saved", { source: "server", ms: Date.now() - started, ...r });
        } catch (e) {
          log.error("estimate failed on the server", { source: "server", ms: Date.now() - started, error: errorInfo(e) });
          await markEstimate(id, "error", "server", e instanceof Error ? e.message : String(e)).catch(() => {});
        }
      });
    }
  } finally {
    running = false;
  }
}

async function runServerEstimate(sessionId: string) {
  const owner = await sessionOwner(sessionId);
  const client = await anthropicFor(owner);
  const settings = await getSettings(owner);
  const prompt = await buildEstimatePrompt(sessionId);
  if (!prompt) throw new Error("No transcript uploaded for this session yet");
  await markEstimate(sessionId, "running", "server");
  const model = settings.estimateModel || "claude-opus-5-5";
  const res = await client.beta.messages.parse({
    model,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: prompt.system,
    messages: [{ role: "user", content: prompt.user }],
    output_config: { effort: "medium", format: betaZodOutputFormat(EstimateSchema) },
  });
  if (res.stop_reason === "refusal") throw new Error("The model declined to estimate this session");
  const parsed = res.parsed_output;
  if (!parsed) throw new Error(`Could not parse the estimate (stop reason: ${res.stop_reason})`);
  await saveEstimate(sessionId, parsed, "server", res.model);
  return { model: res.model, hours: parsed.hours, input_tokens: res.usage?.input_tokens, output_tokens: res.usage?.output_tokens };
}

/** Parse an estimate that a machine produced with Claude Code (local mode). */
export function parseLocalEstimate(raw: unknown): Estimate {
  let v = raw;
  if (typeof v === "string") {
    const m = v.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("no JSON object in output");
    v = JSON.parse(m[0]);
  }
  return LocalEstimateSchema.parse(v);
}

/**
 * Decide whether a finished session should get an estimate now. Server mode runs it
 * here; local mode leaves a pending row that the machine picks up on its next hook call.
 */
export async function maybeQueueEstimate(sessionId: string) {
  const settings = await sessionOwnerSettings(sessionId);
  if (settings.estimateMode === "off") return;
  const rows = await sql<{ ended: boolean; has_transcript: boolean; status: string | null; edited: boolean | null; stale: boolean }[]>`
    select s.ended_at is not null as ended, t.session_id is not null as has_transcript, e.status, e.edited,
      (e.updated_at is not null and t.uploaded_at > e.updated_at) as stale
    from sessions s left join transcripts t on t.session_id = s.id left join estimates e on e.session_id = s.id
    where s.id = ${sessionId}`;
  const r = rows[0];
  if (!r || !r.ended || !r.has_transcript || r.edited) return;
  if (r.status === "running") return;
  if (r.status === "done" && !r.stale) return;
  if (r.status === "error" && !r.stale) return;
  log.debug("estimate queued", { sessionId, mode: settings.estimateMode });
  if (settings.estimateMode === "server") queueServerEstimate(sessionId);
  else await markEstimate(sessionId, "pending", "local");
}
