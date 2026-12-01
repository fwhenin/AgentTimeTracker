#!/usr/bin/env node
// Agent Time Tracker hook for Claude Code.
//
// Claude Code runs this script (asynchronously, so it never blocks the agent) for
// each hook event and passes the event as JSON on stdin. The script forwards a
// small summary to the Agent Time Tracker server, uploads the transcript at the
// end of a session, and, in "local" estimate mode, asks Claude Code on this
// machine for the developer-time estimate.
//
// No dependencies; Node 18+. Works on Windows, macOS and Linux.
// It always exits 0 and never writes to stderr, so it cannot disturb Claude Code. The only
// thing it ever prints is, on SessionStart, a one-line notice (as hook JSON) when the server
// says this hook is out of date.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const VERSION = "0.3.0";
const DIR = process.env.ATT_HOME || path.join(os.homedir(), ".agent-time-tracker");
const STATE = path.join(DIR, "state");
const USAGE = path.join(DIR, "usage");
const SPOOL = path.join(DIR, "spool.jsonl");
const LOG = path.join(DIR, "hook.log");
const SELF = fileURLToPath(import.meta.url);
const UPLOAD_EVERY_MS = 10 * 60_000;
// The installer registers these synchronously (Claude Code waits for them), so keep them short.
const SYNC_EVENTS = new Set(["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"]);

function log(...args) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    try {
      if (fs.statSync(LOG).size > 1_000_000) fs.renameSync(LOG, LOG + ".1");
    } catch {}
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${args.map((a) => (a instanceof Error ? a.stack : typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`);
  } catch {}
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

function config() {
  const c = readJson(path.join(DIR, "config.json"), null);
  if (!c || !c.server || !c.key) throw new Error(`not configured: ${path.join(DIR, "config.json")}`);
  return { ...c, server: String(c.server).replace(/\/$/, "") };
}

async function api(cfg, method, route, body, { timeoutMs = 8000, raw = false } = {}) {
  const headers = { authorization: `Bearer ${cfg.key}`, "user-agent": `agent-time-tracker-hook/${VERSION}`, "x-att-hook-version": VERSION };
  let payload;
  if (body !== undefined) {
    if (raw) {
      headers["content-type"] = "application/gzip";
      payload = body;
    } else {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(cfg.server + route, { method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const err = new Error(`${method} ${route} -> ${res.status} ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function git(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch {
    return null;
  }
}

function gitInfo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top) return null;
  return {
    remote: git(cwd, ["config", "--get", "remote.origin.url"]) || firstRemote(cwd),
    branch: git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    head: git(cwd, ["rev-parse", "HEAD"]),
  };
}

function firstRemote(cwd) {
  const names = git(cwd, ["remote"]);
  const first = names && names.split(/\r?\n/)[0];
  return first ? git(cwd, ["config", "--get", `remote.${first}.url`]) : null;
}

function safeName(id) {
  return String(id).replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120);
}

function sessionState(id) {
  return readJson(path.join(STATE, `${safeName(id)}.json`), {});
}

function saveSessionState(id, s) {
  writeJson(path.join(STATE, `${safeName(id)}.json`), s);
}

function cleanupState() {
  const cutoff = Date.now() - 14 * 86400_000;
  for (const dir of [STATE, USAGE]) {
    try {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
      }
    } catch {}
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
    setTimeout(() => resolve(data), 5000).unref();
  });
}

function spool(events) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(SPOOL, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  } catch (e) {
    log("spool failed", e);
  }
}

function takeSpool() {
  try {
    const taken = `${SPOOL}.${process.pid}`;
    fs.renameSync(SPOOL, taken);
    const lines = fs.readFileSync(taken, "utf8").split("\n").filter(Boolean);
    fs.rmSync(taken, { force: true });
    return lines.map((l) => JSON.parse(l)).slice(-5000);
  } catch {
    return [];
  }
}

function spawnWorker(task) {
  try {
    const child = spawn(process.execPath, [SELF, "--worker", JSON.stringify(task)], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, ATT_HOOK_DISABLED: "1" },
    });
    child.unref();
  } catch (e) {
    log("spawn worker failed", e);
  }
}

// ---------------- token usage ----------------
// Same logic as usageOf() in src/lib/usage.ts (and hook/install.mjs); a test keeps them equal.

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

export function usageOf(o, subagent = false) {
  if (!o || typeof o !== "object") return null;
  if (o.type === "progress" && o.data && o.data.message && o.data.message.type === "assistant")
    return usageOf({ ...o.data.message, timestamp: o.data.message.timestamp || o.timestamp }, true);
  if (o.type !== "assistant") return null;
  const msg = o.message;
  const u = msg && msg.usage;
  if (!u || typeof u !== "object") return null;
  if (typeof msg.model === "string" && msg.model.startsWith("<")) return null;
  const id = [msg.id, o.requestId, o.uuid].find((x) => typeof x === "string" && x);
  const ts = typeof o.timestamp === "string" ? o.timestamp : null;
  if (!id || !ts || Number.isNaN(Date.parse(ts))) return null;
  const cc = u.cache_creation && typeof u.cache_creation === "object" ? u.cache_creation : null;
  const cwTotal = num(u.cache_creation_input_tokens);
  const cw1h = num(cc && cc.ephemeral_1h_input_tokens);
  const cw5m = cc && typeof cc.ephemeral_5m_input_tokens === "number" ? num(cc.ephemeral_5m_input_tokens) : Math.max(0, cwTotal - cw1h);
  const r = {
    id: String(id).slice(0, 200),
    ts,
    model: typeof msg.model === "string" ? msg.model.slice(0, 200) : null,
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cache_write_5m: cw5m,
    cache_write_1h: cw1h,
    cache_read: num(u.cache_read_input_tokens),
    subagent: subagent || o.isSidechain === true,
  };
  if (!r.input && !r.output && !r.cache_write_5m && !r.cache_write_1h && !r.cache_read) return null;
  return r;
}

export function usageFromText(text, subagent = false) {
  const by = new Map();
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const r = usageOf(o, subagent);
    if (!r) continue;
    const p = by.get(r.id);
    if (!p) {
      by.set(r.id, r);
      continue;
    }
    for (const k of ["input", "output", "cache_write_5m", "cache_write_1h", "cache_read"]) p[k] = Math.max(p[k], r[k]);
    p.subagent = p.subagent || r.subagent;
    p.model = p.model || r.model;
    if (r.ts < p.ts) p.ts = r.ts;
  }
  return [...by.values()];
}

/** The session's transcript and its subagent transcripts (<session>/subagents/*.jsonl next to it). */
export function usageFiles(transcript) {
  const files = [{ file: transcript, subagent: false }];
  const dir = path.join(path.dirname(transcript), path.basename(transcript, ".jsonl"), "subagents");
  try {
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".jsonl")) files.push({ file: path.join(dir, f), subagent: true });
  } catch {}
  return files;
}

/**
 * Send the token counts written since the last call. Only whole lines are read, and the
 * read position is saved only after the server took them, so nothing is lost or counted
 * twice (the server keeps one row per reply either way).
 */
async function sendUsage(cfg, t) {
  if (!t.transcript || !fs.existsSync(t.transcript)) return;
  const stateFile = path.join(USAGE, `${safeName(t.session_id)}.json`);
  const st = readJson(stateFile, {});
  const next = {};
  const records = [];
  for (const { file, subagent } of usageFiles(t.transcript)) {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      continue;
    }
    let from = st[file] || 0;
    if (from > size) from = 0; // rewritten
    next[file] = from;
    if (size === from) continue;
    const buf = Buffer.alloc(size - from);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, buf.length, from);
    } finally {
      fs.closeSync(fd);
    }
    const end = buf.lastIndexOf(10); // up to the last complete line
    if (end < 0) continue;
    records.push(...usageFromText(buf.subarray(0, end + 1).toString("utf8"), subagent));
    next[file] = from + end + 1;
  }
  for (let i = 0; i < records.length; i += 5000) {
    await api(cfg, "POST", "/api/ingest/usage", { session_id: t.session_id, records: records.slice(i, i + 5000) }, { timeoutMs: 30_000 });
  }
  writeJson(stateFile, next);
}

// ---------------- hook mode ----------------

async function hookMain() {
  if (process.env.ATT_HOOK_DISABLED) return;
  const raw = await readStdin();
  if (!raw.trim()) return;
  const input = JSON.parse(raw);
  const cfg = config();
  const id = input.session_id;
  const name = input.hook_event_name;
  if (!id || !name) return;

  const st = sessionState(id);
  const cwd = input.cwd || st.cwd || process.cwd();
  if (!st.git || name === "SessionStart" || name === "SessionEnd" || st.cwd !== cwd) {
    const g = gitInfo(cwd);
    st.git = g;
    if (g && g.head && !st.headStart) st.headStart = g.head;
    st.gitRoot = g ? git(cwd, ["rev-parse", "--show-toplevel"]) : null;
  }
  st.cwd = cwd;
  if (input.transcript_path) st.transcript = input.transcript_path;

  const event = {
    session_id: id,
    event: name,
    ts: new Date().toISOString(),
    cwd,
    git: st.git || null,
    host: { hostname: os.hostname(), os: `${process.platform} ${os.release()}` },
    tool_name: input.tool_name || null,
    prompt: name === "UserPromptSubmit" && typeof input.prompt === "string" ? input.prompt.slice(0, 4000) : null,
    source: input.source || null,
    reason: input.reason || null,
    notification_type: input.notification_type || null,
    model: typeof input.model === "string" ? input.model : input.model && input.model.id ? input.model.id : null,
    agent_type: input.agent_type || null,
  };

  const batch = [...takeSpool(), event];
  let res = null;
  try {
    for (let i = 0; i < batch.length; i += 500) {
      res = await api(cfg, "POST", "/api/ingest/events", { events: batch.slice(i, i + 500) }, { timeoutMs: SYNC_EVENTS.has(name) ? 2500 : 5000 });
    }
  } catch (e) {
    if (e.status === 400) {
      log("server rejected events", e.message);
    } else {
      log("send failed, spooled", e.message);
      spool(batch);
    }
  }
  const c = (res && res.config) || st.config || {};
  if (res && res.config) st.config = res.config;

  const now = Date.now();
  const tasks = [];
  // token counts after every turn, when the user tracks tokens (numbers only, so they go even when transcripts don't)
  if (c.trackTokens === true && st.transcript && (name === "Stop" || name === "StopFailure" || name === "SubagentStop" || name === "SessionEnd"))
    tasks.push({ kind: "usage", session_id: id, transcript: st.transcript });
  const wantsUpload = c.uploadTranscripts !== false && st.transcript;
  if (wantsUpload && (name === "SessionEnd" || (name === "Stop" && now - (st.lastUpload || 0) > UPLOAD_EVERY_MS))) {
    tasks.push({ kind: "upload", session_id: id, transcript: st.transcript, cwd: st.gitRoot || cwd, headStart: st.headStart || null });
    st.lastUpload = now;
  }
  if (c.estimateMode === "local") {
    if (name === "SessionEnd") tasks.push({ kind: "title", session_id: id }, { kind: "estimate", session_id: id });
    if (name === "SessionStart" || name === "SessionEnd") {
      for (const k of c.pendingTitles || []) if (k !== id) tasks.push({ kind: "title", session_id: k });
      for (const k of c.pendingEstimates || []) if (k !== id) tasks.push({ kind: "estimate", session_id: k });
    }
  }
  saveSessionState(id, st);
  if (tasks.length) spawnWorker({ tasks, model: c.localModel || null });
  if (name === "SessionEnd") cleanupState();
  // Out of date: tell the person once per session. systemMessage is shown to them, not the model.
  if (name === "SessionStart" && res && res.config && res.config.hookUpdate && res.config.hookUpdate.message) {
    await writeStdout(JSON.stringify({ systemMessage: String(res.config.hookUpdate.message).slice(0, 1000) }) + "\n");
  }
}

function writeStdout(text) {
  // wait for the write: on Windows, stdout to a pipe is asynchronous and exit would cut it off
  return new Promise((resolve) => {
    try {
      process.stdout.write(text, () => resolve());
    } catch {
      resolve();
    }
  });
}

// ---------------- worker mode ----------------

function diffStats(cwd, base) {
  if (!cwd || !base) return null;
  const numstat = git(cwd, ["diff", "--numstat", base]);
  if (numstat === null) return null;
  const files = [];
  let ins = 0;
  let del = 0;
  for (const line of numstat.split(/\r?\n/).filter(Boolean)) {
    const [a, d, ...rest] = line.split("\t");
    const added = a === "-" ? 0 : Number(a) || 0;
    const removed = d === "-" ? 0 : Number(d) || 0;
    ins += added;
    del += removed;
    files.push({ path: rest.join("\t"), added, removed });
  }
  const untracked = (git(cwd, ["ls-files", "--others", "--exclude-standard"]) || "").split(/\r?\n/).filter(Boolean).slice(0, 200);
  for (const f of untracked) {
    let lines = 0;
    try {
      const p = path.join(cwd, f);
      if (fs.statSync(p).size < 1_000_000) lines = fs.readFileSync(p, "utf8").split("\n").length;
    } catch {}
    ins += lines;
    files.push({ path: f, added: lines, removed: 0 });
  }
  const commits = Number(git(cwd, ["rev-list", "--count", `${base}..HEAD`]) || 0);
  return { files_changed: files.length, insertions: ins, deletions: del, commits, files: files.slice(0, 500) };
}

async function upload(cfg, t) {
  if (!t.transcript || !fs.existsSync(t.transcript)) return;
  const gz = zlib.gzipSync(fs.readFileSync(t.transcript));
  await api(cfg, "POST", `/api/ingest/transcript?session_id=${encodeURIComponent(t.session_id)}`, gz, { raw: true, timeoutMs: 120_000 });
  const diff = diffStats(t.cwd, t.headStart);
  if (diff) await api(cfg, "POST", "/api/ingest/diff", { session_id: t.session_id, diff });
}

function runClaude(cfg, prompt, schema, model) {
  return new Promise((resolve, reject) => {
    const bin = cfg.claudePath || "claude";
    const viaShell = process.platform === "win32" && !/\.exe$/i.test(bin);
    const args = ["-p", "--output-format", "json", "--no-session-persistence"];
    if (model) args.push("--model", model);
    if (schema && !viaShell) args.push("--json-schema", JSON.stringify(schema));
    const child = spawn(viaShell ? `"${bin}"` : bin, args, {
      shell: viaShell,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ATT_HOOK_DISABLED: "1" },
      cwd: os.tmpdir(),
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !out) return reject(new Error(`claude exited ${code}: ${err.slice(0, 500)}`));
      resolve({ out, err, code });
    });
    child.stdin.end(prompt);
  });
}

async function estimate(cfg, sessionKey, model) {
  let p;
  try {
    p = await api(cfg, "GET", `/api/ingest/estimate-prompt?session_id=${encodeURIComponent(sessionKey)}`, undefined, { timeoutMs: 60_000 });
  } catch (e) {
    log("estimate prompt unavailable", sessionKey, e.message);
    return;
  }
  const prompt = `${p.system}\n\n${p.user}\n\nRespond with only the JSON object, no other text.`;
  try {
    let r = await runClaude(cfg, prompt, p.schema, model);
    let parsed = parseClaudeOutput(r.out);
    if (!parsed && /json-schema|unknown option/i.test(r.err)) {
      r = await runClaude(cfg, prompt, null, model);
      parsed = parseClaudeOutput(r.out);
    }
    if (!parsed) throw new Error(`no usable output: ${(r.out || r.err).slice(0, 500)}`);
    await api(cfg, "POST", "/api/ingest/estimate", { session_id: sessionKey, result: parsed.result, model: parsed.model });
  } catch (e) {
    log("local estimate failed", sessionKey, e);
    await api(cfg, "POST", "/api/ingest/estimate", { session_id: sessionKey, error: String(e.message || e).slice(0, 2000) }).catch(() => {});
  }
}

/** A short session title, generated the same way as the estimate (separate prompt and result). */
async function title(cfg, sessionKey, model) {
  let p;
  try {
    p = await api(cfg, "GET", `/api/ingest/title-prompt?session_id=${encodeURIComponent(sessionKey)}`, undefined, { timeoutMs: 60_000 });
  } catch (e) {
    if (e.status !== 409) log("title prompt unavailable", sessionKey, e.message);
    return;
  }
  const prompt = `${p.system}\n\n${p.user}\n\nRespond with only the JSON object, no other text.`;
  try {
    let r = await runClaude(cfg, prompt, p.schema, model);
    let parsed = parseClaudeOutput(r.out);
    if (!parsed && /json-schema|unknown option/i.test(r.err)) {
      r = await runClaude(cfg, prompt, null, model);
      parsed = parseClaudeOutput(r.out);
    }
    if (!parsed) throw new Error(`no usable output: ${(r.out || r.err).slice(0, 500)}`);
    await api(cfg, "POST", "/api/ingest/title", { session_id: sessionKey, result: parsed.result });
  } catch (e) {
    log("local title failed", sessionKey, e);
    await api(cfg, "POST", "/api/ingest/title", { session_id: sessionKey, error: String(e.message || e).slice(0, 2000) }).catch(() => {});
  }
}

function parseClaudeOutput(out) {
  let j;
  try {
    j = JSON.parse(out.trim());
  } catch {
    const m = out.match(/\{[\s\S]*\}\s*$/);
    if (!m) return null;
    try {
      j = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  if (j && j.is_error) throw new Error(`claude reported an error: ${String(j.result || "").slice(0, 500)}`);
  const model = j && j.modelUsage ? Object.keys(j.modelUsage)[0] || null : null;
  if (j && j.structured_output) return { result: j.structured_output, model };
  if (j && typeof j.result === "string") return { result: j.result, model };
  if (j && typeof j.hours === "number") return { result: j, model };
  if (j && typeof j.title === "string") return { result: j, model };
  return null;
}

function withLock(name, fn) {
  const lock = path.join(DIR, `${name}.lock`);
  try {
    const st = fs.statSync(lock);
    if (Date.now() - st.mtimeMs < 20 * 60_000) return Promise.resolve(false);
  } catch {}
  fs.writeFileSync(lock, String(process.pid));
  return Promise.resolve(fn()).finally(() => fs.rmSync(lock, { force: true }));
}

async function workerMain(arg) {
  // "@file" carries a task list too long for a command line (history import)
  let task;
  if (arg.startsWith("@")) {
    task = JSON.parse(fs.readFileSync(arg.slice(1), "utf8"));
    fs.rmSync(arg.slice(1), { force: true });
  } else task = JSON.parse(arg);
  const cfg = config();
  const uploads = task.tasks.filter((t) => t.kind === "upload");
  const usage = [...new Map(task.tasks.filter((t) => t.kind === "usage").map((t) => [t.session_id, t])).values()];
  for (const t of usage) {
    try {
      await sendUsage(cfg, t);
    } catch (e) {
      log("usage send failed", t.session_id, e.message);
    }
  }
  const estimates = [...new Set(task.tasks.filter((t) => t.kind === "estimate").map((t) => t.session_id))];
  const titles = [...new Set(task.tasks.filter((t) => t.kind === "title").map((t) => t.session_id))];
  for (const t of uploads) {
    try {
      await upload(cfg, t);
    } catch (e) {
      log("upload failed", t.session_id, e.message);
    }
  }
  if (titles.length || estimates.length) {
    // titles first: they're quick and show up in the list right away
    await withLock("estimate", async () => {
      for (const k of titles) await title(cfg, k, task.model);
      for (const k of estimates) await estimate(cfg, k, task.model);
    });
  }
}

// ---------------- entry ----------------

// tests import usageOf without running the hook
if (!process.env.ATT_HOOK_NO_MAIN) {
  const argv = process.argv.slice(2);
  const run = argv[0] === "--worker" ? workerMain(argv[1]) : hookMain();
  run
    .catch((e) => log("error", e))
    .finally(() => process.exit(0));
}
