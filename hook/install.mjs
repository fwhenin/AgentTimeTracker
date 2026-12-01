#!/usr/bin/env node
// Agent Time Tracker installer for Claude Code hooks (Windows, macOS, Linux).
//
//   node install.mjs --key att_xxx [--server https://att.example.com] [--claude-dir ~/.claude]
//   node install.mjs --update        (refresh the hook, keep the key already saved here)
//   node install.mjs --import [--since 2026-11-01] [--until 2026-11-30] [--dry-run]
//                                    (add past sessions from ~/.claude/projects; safe to re-run)
//   node install.mjs --uninstall
//
// What it does:
//   1. Checks the key against the server.
//   2. Downloads the hook script to ~/.agent-time-tracker/hook.mjs and saves the key there.
//   3. Adds hook entries to your user-level Claude Code settings (~/.claude/settings.json),
//      keeping everything else in that file and writing a backup first.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const DEFAULT_SERVER = "__ATT_SERVER_URL__";
const DIR = process.env.ATT_HOME || path.join(os.homedir(), ".agent-time-tracker");
const MARK = "agent-time-tracker";
const EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Notification",
  "SubagentStop",
  "PreCompact",
  "Stop",
  "StopFailure",
  "SessionEnd",
];
// Run synchronously so they aren't lost when Claude Code exits right after them.
const SYNC_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    out[k] = v;
  }
  return out;
}

function fail(msg) {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
}

function ok(msg) {
  console.log(`  ✓ ${msg}`);
}

function expandHome(p) {
  return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

function settingsPath(args) {
  const dir = args["claude-dir"] ? expandHome(String(args["claude-dir"])) : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return path.join(dir, "settings.json");
}

function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${file} is not valid JSON (${e.message}). Fix it and run the installer again.`);
  }
}

function isOurs(handler) {
  const s = JSON.stringify(handler || {});
  // the default folder name, or a custom ATT_HOME's hook path
  return s.includes(MARK) || s.includes(path.join(DIR, "hook.mjs").replace(/\\/g, "/"));
}

function stripOurs(settings) {
  const hooks = settings.hooks || {};
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev]
      .map((group) => ({ ...group, hooks: (group.hooks || []).filter((h) => !isOurs(h)) }))
      .filter((group) => group.hooks.length > 0);
    if (hooks[ev].length === 0) delete hooks[ev];
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  else settings.hooks = hooks;
  return settings;
}

function writeSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const backup = `${file}.att-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
    ok(`Backed up your settings to ${backup}`);
  }
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

function findClaude() {
  const cmd = process.platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(cmd, ["claude"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\r?\n/);
    // On Windows prefer the real executable over .cmd shims
    return out.find((p) => /\.exe$/i.test(p)) || out[0] || null;
  } catch {
    const guesses = [path.join(os.homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude")];
    return guesses.find((p) => fs.existsSync(p)) || null;
  }
}


// ---------------- history import ----------------

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

/** A message the person typed (not a tool result, slash-command echo or system note). */
function isPrompt(o) {
  if (o.type !== "user" || o.isSidechain || o.isMeta || !o.message) return false;
  const c = o.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) return false;
  const t = textOf(c).trim();
  if (!t) return false;
  if (/^<(command-|local-command|bash-|user-memory|system-reminder)/.test(t)) return false;
  if (/^Caveat: The messages below were generated/.test(t)) return false;
  if (/^\[Request interrupted by user/.test(t)) return false;
  return true;
}

/**
 * Rebuild the hook events of one session from its transcript lines, using the
 * timestamps Claude Code wrote. `seen` holds message uuids from transcripts
 * already read, so history copied into a resumed session isn't counted twice.
 */
export function transcriptToEvents(lines, { seen = new Set(), host = null } = {}) {
  const entries = [];
  let sessionId = null;
  let cwd = null;
  let branch = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o || typeof o !== "object") continue;
    if (o.sessionId && !sessionId) sessionId = o.sessionId;
    if (o.cwd && !cwd) cwd = o.cwd;
    if (o.gitBranch && o.gitBranch !== "HEAD") branch = o.gitBranch;
    if (o.type !== "user" && o.type !== "assistant") continue;
    if (!o.timestamp || Number.isNaN(Date.parse(o.timestamp))) continue;
    if (o.uuid) {
      if (seen.has(o.uuid)) continue;
      seen.add(o.uuid);
    }
    entries.push(o);
  }
  entries.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  if (!sessionId || !entries.some(isPrompt)) return null;

  const base = { session_id: sessionId, cwd, host };
  const events = [];
  const push = (event, ts, extra = {}) => events.push({ ...base, event, ts, ...extra });
  let inTurn = false;
  let last = null;
  let model = null;
  push("SessionStart", entries[0].timestamp, { source: "import" });
  for (const o of entries) {
    const ts = o.timestamp;
    if (isPrompt(o)) {
      if (inTurn && last) push("Stop", last);
      push("UserPromptSubmit", ts, { prompt: textOf(o.message.content).slice(0, 4000), model });
      inTurn = true;
    } else if (o.type === "assistant" && !o.isSidechain && o.message) {
      if (typeof o.message.model === "string" && !o.message.model.startsWith("<")) model = o.message.model;
      for (const b of Array.isArray(o.message.content) ? o.message.content : []) {
        if (b && b.type === "tool_use") push("PreToolUse", ts, { tool_name: String(b.name || "").slice(0, 200) || null });
      }
    } else if (o.type === "user" && !o.isSidechain && Array.isArray(o.message?.content)) {
      for (const b of o.message.content) if (b && b.type === "tool_result") push("PostToolUse", ts);
    } else {
      continue; // slash-command echoes and notes don't extend the agent's turn
    }
    last = ts;
  }
  if (inTurn) push("Stop", last);
  const end = entries[entries.length - 1].timestamp;
  push("SessionEnd", end, { reason: "imported" });
  return { sessionId, cwd, branch, start: entries[0].timestamp, end, events };
}

// ---------------- token usage ----------------
// A copy of the functions in hook.mjs (the installer runs on its own); a test keeps them equal.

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

function transcriptFiles(claudeDir) {
  const root = path.join(claudeDir, "projects");
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  const out = [];
  for (const d of dirs) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(root, d.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".jsonl") || f.name.startsWith("agent-")) continue;
      const file = path.join(root, d.name, f.name);
      out.push({ file, mtime: fs.statSync(file).mtimeMs });
    }
  }
  // oldest first, so a resumed session's copied history is credited to the original
  return out.sort((a, b) => a.mtime - b.mtime);
}

function remoteOf(cwd, cache) {
  if (!cwd) return null;
  if (cache.has(cwd)) return cache.get(cwd);
  let r = null;
  try {
    if (fs.existsSync(cwd)) {
      r = execFileSync("git", ["-C", cwd, "config", "--get", "remote.origin.url"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    }
  } catch {}
  cache.set(cwd, r);
  return r;
}

function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function importHistory(args, server, key) {
  const claudeDir = args["claude-dir"] ? expandHome(String(args["claude-dir"])) : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const since = typeof args.since === "string" ? args.since : null;
  const until = typeof args.until === "string" ? args.until : null;
  for (const [k, v] of [["since", since], ["until", until]]) if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(`--${k} must look like 2026-11-01`);
  const dry = !!args["dry-run"];
  const files = transcriptFiles(claudeDir);
  console.log(`  Found ${files.length} session transcripts in ${path.join(claudeDir, "projects")}${dry ? " (dry run, nothing is sent)" : ""}\n`);

  const host = { hostname: os.hostname(), os: `${process.platform} ${os.release()}` };
  const seen = new Set();
  const remotes = new Map();
  const counts = { created: 0, exists: 0, skipped: 0, recent: 0, failed: 0 };
  const toEstimate = [];
  let cfg = {};
  for (const { file, mtime } of files) {
    let s;
    try {
      s = transcriptToEvents(fs.readFileSync(file, "utf8").split("\n"), { seen, host });
    } catch (e) {
      counts.failed++;
      console.log(`  ! ${file}: ${e.message}`);
      continue;
    }
    if (!s) {
      counts.skipped++;
      continue;
    }
    const day = localDay(s.start);
    if ((since && day < since) || (until && day > until)) {
      counts.skipped++;
      continue;
    }
    // possibly still open; the hook (or the next import) will pick it up
    if (Date.now() - mtime < 10 * 60_000) {
      counts.recent++;
      continue;
    }
    const git = { remote: remoteOf(s.cwd, remotes), branch: s.branch, head: null };
    for (const e of s.events) e.git = git;
    const label = `${day}  ${path.basename(s.cwd || "?")}  ${s.sessionId.slice(0, 8)}`;
    if (dry) {
      console.log(`  · ${label}  (${s.events.length} events)`);
      counts.created++;
      continue;
    }
    try {
      const r = await post(server, key, "/api/ingest/import", { session_id: s.sessionId, events: s.events });
      cfg = r.config || cfg;
      counts[r.status === "created" ? "created" : "exists"]++;
      if (r.status === "created") console.log(`  + ${label}`);
      // token counts, also for sessions the tracker already has (they may predate token tracking)
      const usage = cfg.trackTokens !== true ? [] : usageFiles(file).flatMap(({ file: f, subagent }) => {
        try {
          return usageFromText(fs.readFileSync(f, "utf8"), subagent);
        } catch {
          return [];
        }
      });
      for (let i = 0; i < usage.length; i += 5000) {
        await post(server, key, "/api/ingest/usage", { session_id: s.sessionId, records: usage.slice(i, i + 5000) }).catch((e) =>
          console.log(`  ! token counts for ${label} not sent (${e.message})`),
        );
      }
      if (r.needsTranscript && cfg.uploadTranscripts !== false) {
        const gz = zlib.gzipSync(fs.readFileSync(file));
        const up = await fetch(`${server}/api/ingest/transcript?session_id=${encodeURIComponent(s.sessionId)}`, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/gzip" },
          body: gz,
        });
        if (!up.ok) console.log(`  ! transcript for ${label} not uploaded (${up.status})`);
        else if (cfg.estimateMode === "local") toEstimate.push(s.sessionId);
      }
    } catch (e) {
      counts.failed++;
      console.log(`  ! ${label}: ${e.message}`);
    }
  }

  console.log(
    `\n  ${dry ? "Would add" : "Added"} ${counts.created} sessions. ` +
      `${counts.exists} were already in the tracker, ${counts.skipped} were empty or outside the dates` +
      (counts.recent ? `, ${counts.recent} changed in the last 10 minutes and were left for later` : "") +
      (counts.failed ? `, ${counts.failed} failed (run again to retry)` : "") +
      ".",
  );
  if (toEstimate.length) await startLocalEstimates(server, toEstimate, cfg);
  else if (counts.created && cfg.estimateMode === "server") console.log("  Titles and developer estimates are being written on the server.");
}

async function post(server, key, route, body) {
  const res = await fetch(`${server}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401) fail("The saved key was rejected (it may have been revoked). Create a new key in Settings.");
  if (!res.ok) throw new Error(`server answered ${res.status}`);
  return res.json();
}

/** Local estimate mode: hand the new sessions to the hook's background worker, which runs them through Claude Code. */
async function startLocalEstimates(server, ids, cfg) {
  const hookPath = path.join(DIR, "hook.mjs");
  if (!fs.existsSync(hookPath)) return console.log("  ! Hook not installed here, so local estimates can't run. Run the installer first.");
  // the worker needs a hook new enough to read a task file
  const res = await fetch(`${server}/api/hook/hook.mjs`).catch(() => null);
  if (res && res.ok) fs.writeFileSync(hookPath, await res.text());
  const taskFile = path.join(DIR, `import-estimates-${Date.now()}.json`);
  const tasks = ids.flatMap((id) => [
    { kind: "title", session_id: id },
    { kind: "estimate", session_id: id },
  ]);
  fs.writeFileSync(taskFile, JSON.stringify({ tasks, model: cfg.localModel || null }));
  const child = spawn(process.execPath, [hookPath, "--worker", `@${taskFile}`], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  console.log(`  Writing titles and developer estimates for ${ids.length} sessions in the background with Claude Code. They appear in the tracker as they finish.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = settingsPath(args);

  if (args.uninstall) {
    const s = stripOurs(readSettings(file));
    writeSettings(file, s);
    ok(`Removed Agent Time Tracker hooks from ${file}`);
    if (args.purge) {
      fs.rmSync(DIR, { recursive: true, force: true });
      ok(`Deleted ${DIR}`);
    } else {
      console.log(`  Your key is still in ${DIR}. Run with --uninstall --purge to delete it.`);
    }
    return;
  }

  const [major] = process.versions.node.split(".").map(Number);
  if (major < 18) fail(`Node 18 or newer is required (found ${process.versions.node}).`);

  const cfgFile = path.join(DIR, "config.json");
  // --update: reuse what an earlier install saved, unless --key/--server say otherwise
  let saved = {};
  if ((args.update || args.import) && !args.key) {
    try {
      saved = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
    } catch {
      saved = {};
    }
    if (!saved.key)
      fail(
        `No saved key on this computer (looked for ${cfgFile}).\n` +
          "    Create a key under Settings → Computers in the tracker and run the install command it shows.",
      );
  }

  let server = String(args.server || saved.server || process.env.ATT_SERVER || DEFAULT_SERVER).replace(/\/$/, "");
  if (server.includes("__ATT_SERVER")) fail("Pass --server https://your-tracker-url");
  const key = String(args.key || saved.key || process.env.ATT_KEY || "");
  if (!/^att_[A-Za-z0-9_-]+$/.test(key)) fail("Pass the key from Settings with --key att_...");

  console.log(`\n  Agent Time Tracker → ${server}\n`);
  if (saved.key) ok(`Using the key saved in ${cfgFile}`);

  const ping = await fetch(`${server}/api/ingest/ping`, { headers: { authorization: `Bearer ${key}` } }).catch((e) =>
    fail(`Could not reach ${server}: ${e.message}`),
  );
  if (ping.status === 401)
    fail(
      saved.key
        ? "The saved key was rejected (it may have been revoked). Create a new key in Settings and run the install command it shows."
        : "The server rejected this key. Create a new one in Settings.",
    );
  if (!ping.ok) fail(`Server answered ${ping.status}.`);
  const info = await ping.json();
  ok(`Key accepted for machine "${info.machine}"`);

  if (args.import) {
    await importHistory(args, server, key);
    return;
  }

  const res = await fetch(`${server}/api/hook/hook.mjs`).catch((e) => fail(`Could not download the hook: ${e.message}`));
  if (!res.ok) fail(`Could not download the hook (${res.status}).`);
  fs.mkdirSync(DIR, { recursive: true });
  const hookPath = path.join(DIR, "hook.mjs");
  fs.writeFileSync(hookPath, await res.text());
  ok(`Installed hook at ${hookPath}`);
  try {
    const self = path.resolve(process.argv[1]);
    const dest = path.join(DIR, "install.mjs");
    if (self !== dest) fs.copyFileSync(self, dest);
  } catch {}

  const claudePath = args["claude-path"] ? String(args["claude-path"]) : findClaude() || saved.claudePath || null;
  const now = new Date().toISOString();
  const cfg = { ...saved, server, key, claudePath, installedAt: saved.installedAt || now, ...(saved.key ? { updatedAt: now } : {}) };
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(cfgFile, 0o600);
  } catch {}
  ok(saved.key ? `Kept the saved key in ${cfgFile}` : `Saved key to ${cfgFile}`);
  if (!claudePath) console.log("  ! Could not find the claude command. Local estimates need it; pass --claude-path if you use them.");

  const settings = stripOurs(readSettings(file));
  settings.hooks = settings.hooks || {};
  // Exec form (command + args) runs without a shell, so paths with spaces work the same
  // on Windows, macOS and Linux.
  // Tool events run async so they never slow Claude Code down. The events that start and
  // end turns and sessions run synchronously: Claude Code drops async hooks that are still
  // running when it exits, which lost SessionEnd (and often the last Stop) on /exit. The
  // hook keeps these quick: one POST with a short timeout, otherwise it queues the event.
  const handler = { type: "command", command: process.execPath, args: [hookPath.replace(/\\/g, "/")] };
  for (const ev of EVENTS) {
    const timing = SYNC_EVENTS.includes(ev) ? { timeout: 10 } : { async: true, timeout: 60 };
    settings.hooks[ev] = settings.hooks[ev] || [];
    settings.hooks[ev].push({ hooks: [{ ...handler, ...timing }] });
  }
  writeSettings(file, settings);
  ok(`Added hooks for ${EVENTS.length} events to ${file}`);

  console.log(
    saved.key
      ? "\n  Updated. Restart any open Claude Code sessions to pick up the change.\n"
      : "\n  Done. New Claude Code sessions on this machine will show up in the tracker.\n",
  );
}

// tests import transcriptToEvents without running the installer
if (!process.env.ATT_INSTALL_NO_MAIN) main().catch((e) => fail(e.stack || String(e)));
