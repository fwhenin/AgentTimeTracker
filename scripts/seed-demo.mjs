#!/usr/bin/env node
// Fill a local database with three weeks of made-up sessions so the UI has something to show.
//   DATABASE_URL=... APP_URL=http://localhost:3000 node scripts/seed-demo.mjs
// The data belongs to the user with OIDC subject SEED_USER_SUB (default "local", the AUTH_DISABLED user).
// Events go through the real ingest API; projects, tags and estimates are written directly.
import crypto from "node:crypto";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL);
const server = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");

function hash(k) {
  return crypto.createHash("sha256").update(k).digest("hex");
}

let uid;

async function machine(name, hostname, os) {
  const key = `att_demo_${crypto.randomBytes(8).toString("hex")}`;
  const [m] = await sql`insert into machines (user_id, name, hostname, os) values (${uid}, ${name}, ${hostname}, ${os}) returning id`;
  await sql`insert into api_keys (machine_id, prefix, hash) values (${m.id}, ${key.slice(0, 10)}, ${hash(key)})`;
  return { id: m.id, key };
}

async function post(key, events, route = "/api/ingest/events") {
  const res = await fetch(`${server}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(route === "/api/ingest/events" ? { events } : events),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
}

let seed = 7;
function rnd() {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
}
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];

const REPOS = [
  { remote: "git@github.com:acme-co/mobile-app.git", win: "C:\\Users\\alex\\code\\mobile-app", mac: "/Users/alex/code/mobile-app" },
  { remote: "https://github.com/acme-co/billing-api.git", win: "C:\\Users\\alex\\code\\billing-api", mac: "/Users/alex/code/billing-api" },
  { remote: "git@github.com:alex-dev/side-project.git", win: "C:\\Users\\alex\\code\\side-project", mac: "/Users/alex/code/side-project" },
  { remote: null, win: "C:\\Users\\alex\\scratch\\acme-notes", mac: "/Users/alex/scratch/acme-notes" },
];
const PROMPTS = [
  "Fix the race in the checkout flow when the card is declined",
  "Add pagination to the invoices endpoint and update the client",
  "Write integration tests for the webhook retry logic",
  "Refactor the settings screen to use the new form components",
  "Upgrade the Postgres driver and fix the breaking changes",
  "Investigate why push notifications are delayed on Android",
  "Add a dark mode toggle to the admin dashboard",
  "Migrate the cron jobs to the new queue worker",
  "Add rate limiting to the public API",
  "Summarise the meeting notes into tickets",
];

async function session(m, key, repo, start, turns, os) {
  const id = crypto.randomUUID();
  const cwd = os === "win" ? repo.win : repo.mac;
  const git = repo.remote ? { remote: repo.remote, branch: pick(["main", "feature/checkout", "fix/webhooks"]), head: crypto.randomBytes(20).toString("hex") } : null;
  const base = { session_id: id, cwd, git, host: { hostname: m.hostname, os: m.os } };
  const ev = [];
  const usage = [];
  const model = pick(["claude-opus-5-5", "claude-opus-5-5", "claude-opus-4-8", "claude-sonnet-5-5"]);
  let context = 18_000 + rnd() * 6000;
  let t = start;
  const at = (ms) => new Date(ms).toISOString();
  ev.push({ ...base, event: "SessionStart", ts: at(t), source: "startup" });
  for (let i = 0; i < turns; i++) {
    t += (1 + rnd() * 6) * 60_000;
    ev.push({ ...base, event: "UserPromptSubmit", ts: at(t), prompt: i === 0 ? pick(PROMPTS) : "Looks good, now also handle the edge case" });
    const work = (3 + rnd() * 22) * 60_000;
    const tools = 2 + Math.floor(rnd() * 8);
    for (let k = 0; k < tools; k++) {
      const tt = t + (work * (k + 0.5)) / tools;
      ev.push({ ...base, event: "PreToolUse", ts: at(tt), tool_name: pick(["Bash", "Edit", "Read", "Grep"]) });
      ev.push({ ...base, event: "PostToolUse", ts: at(tt + 20_000), tool_name: "Bash" });
      // a model reply per tool call: the context grows and is mostly read back from the cache
      const written = Math.round(1500 + rnd() * 6000);
      usage.push({
        id: `msg_${crypto.randomBytes(10).toString("hex")}`,
        ts: at(tt),
        model,
        input: Math.round(2 + rnd() * 30),
        output: Math.round(80 + rnd() * 1400),
        cache_write_5m: written,
        cache_write_1h: 0,
        cache_read: Math.round(context),
        subagent: false,
      });
      context += written;
      if (rnd() < 0.08) {
        for (let r = 0; r < 4; r++)
          usage.push({
            id: `msg_${crypto.randomBytes(10).toString("hex")}`,
            ts: at(tt + r * 15_000),
            model: "claude-haiku-5-5",
            input: Math.round(5 + rnd() * 50),
            output: Math.round(200 + rnd() * 900),
            cache_write_5m: Math.round(3000 + rnd() * 9000),
            cache_write_1h: 0,
            cache_read: Math.round(8000 + r * 6000),
            subagent: true,
          });
      }
    }
    if (rnd() < 0.2) ev.push({ ...base, event: "Notification", ts: at(t + work / 2), notification_type: "permission_prompt" });
    t += work;
    ev.push({ ...base, event: "Stop", ts: at(t) });
    if (rnd() < 0.15) t += 40 * 60_000; // a long break
  }
  t += 2 * 60_000;
  if (t < Date.now()) ev.push({ ...base, event: "SessionEnd", ts: at(t), reason: "prompt_input_exit" });
  await post(key, ev);
  await post(key, { session_id: id, records: usage }, "/api/ingest/usage");
  return id;
}

async function main() {
  const sub = process.env.SEED_USER_SUB || "local";
  [{ id: uid }] = await sql`insert into users (sub, name) values (${sub}, 'Local user')
    on conflict (sub) do update set sub = excluded.sub returning id`;
  // The demo shows token usage, which is off by default for each user.
  await sql`insert into settings (user_id, key, value) values (${uid}, 'trackTokens', 'true'::jsonb)
    on conflict (user_id, key) do update set value = excluded.value`;
  const desk = await machine("Desktop (Windows)", "DEV-DESKTOP", "win32 10.0.26100");
  const mac = await machine("MacBook", "dev-mbp.local", "darwin 25.1.0");
  desk.hostname = "DEV-DESKTOP";
  desk.os = "win32 10.0.26100";
  mac.hostname = "dev-mbp.local";
  mac.os = "darwin 25.1.0";

  const [acme] = await sql`insert into tags (user_id, name, color) values (${uid}, 'Acme', 'ochre') on conflict (user_id, name) do update set name = excluded.name returning id`;
  const [home] = await sql`insert into tags (user_id, name, color) values (${uid}, 'Personal', 'sage') on conflict (user_id, name) do update set name = excluded.name returning id`;
  const projects = [
    { name: "Acme Mobile", color: "clay", tag: acme.id, rule: "github.com/acme-co/mobile-app" },
    { name: "Acme Billing", color: "slate", tag: acme.id, rule: "github.com/acme-co/billing-api" },
    { name: "Side project", color: "sage", tag: home.id, rule: "github.com/alex-dev/side-project" },
  ];
  for (const p of projects) {
    const [row] = await sql`insert into projects (user_id, name, color) values (${uid}, ${p.name}, ${p.color}) returning id`;
    await sql`insert into project_tags values (${row.id}, ${p.tag})`;
    await sql`insert into project_rules (project_id, kind, pattern) values (${row.id}, 'remote', ${p.rule})`;
  }

  const ids = [];
  const now = Date.now();
  for (let d = 20; d >= 0; d--) {
    const day = new Date(now - d * 86400_000);
    const dow = day.getDay();
    if ((dow === 0 || dow === 6) && rnd() < 0.7) continue;
    const morning = new Date(day);
    morning.setHours(9, Math.floor(rnd() * 50), 0, 0);
    let t = morning.getTime();
    const blocks = 2 + Math.floor(rnd() * 3);
    for (let b = 0; b < blocks; b++) {
      // 1-3 agents in parallel
      const parallel = 1 + Math.floor(rnd() * 3);
      for (let p = 0; p < parallel; p++) {
        const useMac = rnd() < 0.35;
        const m = useMac ? mac : desk;
        const repo = pick(b === 0 && p === 0 ? REPOS.slice(0, 2) : REPOS);
        const start = t + p * (5 + rnd() * 15) * 60_000;
        if (start > now) continue;
        ids.push(await session(m, m.key, repo, start, 2 + Math.floor(rnd() * 5), useMac ? "mac" : "win"));
      }
      t += (90 + rnd() * 90) * 60_000;
    }
  }

  // estimates for most finished sessions
  const rows = await sql`select id, prompt_count from sessions where ended_at is not null and user_id = ${uid}`;
  for (const r of rows) {
    if (rnd() < 0.1) continue;
    const h = Math.round((0.5 + rnd() * 3.5 + r.prompt_count * 0.4) * 4) / 4;
    await sql`insert into estimates (session_id, status, source, hours, low_hours, high_hours, confidence, summary, tasks, rationale, model)
      values (${r.id}, 'done', 'server', ${h}, ${h * 0.7}, ${h * 1.5}, ${pick(["medium", "high", "medium"])},
        'Implemented the change, updated tests, and verified the build.',
        ${sql.json([
          { task: "Read the surrounding code and plan the change", hours: Math.round(h * 0.25 * 100) / 100, notes: "Two modules touched" },
          { task: "Implement the change", hours: Math.round(h * 0.45 * 100) / 100, notes: "" },
          { task: "Write and run tests, fix failures", hours: Math.round(h * 0.3 * 100) / 100, notes: "One flaky test investigated" },
        ])},
        'Moderate change across a couple of files with tests. A developer new to this area would need time to read the code first.',
        'claude-opus-5-5') on conflict do nothing`;
  }
  console.log(`seeded ${ids.length} sessions`);
  await sql.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
