#!/usr/bin/env node
// Agent Time Tracker installer for Claude Code hooks (Windows, macOS, Linux).
//
//   node install.mjs --key att_xxx [--server https://att.example.com] [--claude-dir ~/.claude]
//   node install.mjs --update        (refresh the hook, keep the key already saved here)
//   node install.mjs --uninstall
//
// What it does:
//   1. Checks the key against the server.
//   2. Downloads the hook script to ~/.agent-time-tracker/hook.mjs and saves the key there.
//   3. Adds hook entries to your user-level Claude Code settings (~/.claude/settings.json),
//      keeping everything else in that file and writing a backup first.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
  if (args.update && !args.key) {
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

main().catch((e) => fail(e.stack || String(e)));
