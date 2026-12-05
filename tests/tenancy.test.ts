/**
 * Two users must never see or change each other's data.
 * Needs a throwaway Postgres: TEST_DATABASE_URL=postgres://… npm test
 * The test drops and recreates the public schema of that database.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
process.env.ANTHROPIC_API_KEY = "";

// Server actions read the signed-in user from the cookie; here the test picks it.
const auth = vi.hoisted(() => ({ uid: "" }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/lib/auth", async (orig) => {
  const real = await orig<typeof import("@/lib/auth")>();
  return { ...real, requireUid: async () => auth.uid, requireUser: async () => ({ uid: auth.uid, name: null, email: null }) };
});

const { sql } = await import("@/lib/db");
const { ensureMigrated, runMigrations } = await import("@/lib/migrate");
const { upsertUser } = await import("@/lib/auth");
const { createKey, authenticateKey } = await import("@/lib/keys");
const { ingestEvents, hookConfig } = await import("@/lib/ingest");
const { querySessions, buildReport, loadSessionTimelines } = await import("@/lib/metrics");
const { lookups } = await import("@/lib/lookups");
const { getSettings, saveSettings } = await import("@/lib/settings");
const { rematchSessions } = await import("@/lib/projects");
const actions = await import("@/app/actions");
const live = await import("@/lib/live");

function fd(v: Record<string, string | string[]>) {
  const f = new FormData();
  for (const [k, x] of Object.entries(v)) for (const y of Array.isArray(x) ? x : [x]) f.append(k, y);
  return f;
}
async function as<T>(uid: string, fn: () => Promise<T>) {
  auth.uid = uid;
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("redirect:")) return undefined as T;
    throw e;
  }
}
const ev = (session_id: string, event: string, min: number, remote = "git@github.com:acme-co/app.git") => ({
  session_id,
  event,
  ts: new Date(Date.UTC(2026, 10, 2, 14, min)).toISOString(),
  cwd: "/home/x/app",
  git: { remote, branch: "main", head: "abc" },
});
const ALL = { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 11, 1) };

async function freshSchema() {
  await sql.unsafe("drop schema public cascade; create schema public;");
}

describe.skipIf(!url)("tenancy", () => {
  let alice = "";
  let bob = "";
  let aliceMachine = "";
  let bobMachine = "";
  let aliceKey = "";

  beforeAll(async () => {
    await freshSchema();
    await runMigrations();
    await ensureMigrated();
    alice = await upsertUser("alice-sub", "alice@example.com", "Alice");
    bob = await upsertUser("bob-sub", "bob@example.com", "Bob");
    [{ id: aliceMachine }] = await sql`insert into machines (user_id, name) values (${alice}, 'Alice laptop') returning id`;
    [{ id: bobMachine }] = await sql`insert into machines (user_id, name) values (${bob}, 'Bob laptop') returning id`;
    aliceKey = await createKey(aliceMachine);
    // Both work on the same repository, which is the hardest case for matching.
    await ingestEvents(aliceMachine, alice, [ev("a1", "SessionStart", 0), ev("a1", "UserPromptSubmit", 1), ev("a1", "PostToolUse", 10), ev("a1", "Stop", 20)]);
    await ingestEvents(bobMachine, bob, [ev("b1", "SessionStart", 0), ev("b1", "UserPromptSubmit", 1), ev("b1", "PostToolUse", 14), ev("b1", "PostToolUse", 28), ev("b1", "PostToolUse", 42), ev("b1", "Stop", 50)]);
  });

  it("keys identify the machine's owner, and sessions take that owner", async () => {
    const m = await authenticateKey(new Request("http://x", { headers: { authorization: `Bearer ${aliceKey}` } }));
    expect(m?.userId).toBe(alice);
    const rows = await sql<{ session_key: string; user_id: string }[]>`select session_key, user_id from sessions order by session_key`;
    expect(rows).toEqual([
      { session_key: "a1", user_id: alice },
      { session_key: "b1", user_id: bob },
    ]);
  });

  it("session lists, reports and timelines only show the user's own sessions", async () => {
    const a = await querySessions({ userId: alice, ...ALL });
    const b = await querySessions({ userId: bob, ...ALL });
    expect(a.map((s) => s.session_key)).toEqual(["a1"]);
    expect(b.map((s) => s.session_key)).toEqual(["b1"]);
    const rep = await buildReport({ userId: alice, ...ALL }, "project");
    expect(rep.totals.sessions).toBe(1);
    expect(Math.round(rep.totals.agentMs / 60_000)).toBe(19);
    expect(await loadSessionTimelines(alice, [b[0].id])).toEqual([]);
  });

  it("projects, rules and tags only match and show within one tenant", async () => {
    await as(alice, () => actions.createTagAction(fd({ name: "Acme", color: "ochre" })));
    await as(bob, () => actions.createTagAction(fd({ name: "Acme", color: "sage" }))); // same name is fine
    const [aliceTag] = (await lookups(alice)).tags;
    await as(alice, () => actions.createProjectAction(fd({ name: "Alice app", color: "clay", tags: aliceTag.id })));
    const [proj] = (await lookups(alice)).projects;
    await as(alice, () => actions.addRuleAction(fd({ projectId: proj.id, kind: "remote", pattern: "github.com/acme-co/app" })));

    const [a1] = await querySessions({ userId: alice, ...ALL });
    const [b1] = await querySessions({ userId: bob, ...ALL });
    expect(a1.project_id).toBe(proj.id);
    expect(b1.project_id).toBeNull(); // Alice's rule doesn't claim Bob's session

    await rematchSessions(bob);
    expect((await querySessions({ userId: bob, ...ALL }))[0].project_id).toBeNull();

    const lb = await lookups(bob);
    expect(lb.projects).toEqual([]);
    expect(lb.tags.map((t) => t.name)).toEqual(["Acme"]);
    expect(lb.tags[0].id).not.toBe(aliceTag.id);
    expect(lb.machines.map((m) => m.name)).toEqual(["Bob laptop"]);
  });

  it("new sessions from a machine are matched with its owner's rules only", async () => {
    await ingestEvents(bobMachine, bob, [ev("b2", "SessionStart", 30)]);
    const [b2] = await sql<{ project_id: string | null }[]>`select project_id from sessions where session_key = 'b2'`;
    expect(b2.project_id).toBeNull();
  });

  it("actions can't reach another user's rows", async () => {
    const [proj] = (await lookups(alice)).projects;
    const [a1] = await querySessions({ userId: alice, ...ALL });
    const [b1] = await querySessions({ userId: bob, ...ALL });
    const [{ id: keyId }] = await sql`select id from api_keys where machine_id = ${aliceMachine}`;
    const [aliceTag] = (await lookups(alice)).tags;

    await as(bob, () => actions.renameMachineAction(fd({ machineId: aliceMachine, name: "pwned" })));
    await as(bob, () => actions.deleteMachineAction(fd({ machineId: aliceMachine, confirm: "delete" })));
    await as(bob, () => actions.revokeKeyAction(fd({ keyId })));
    await as(bob, () => actions.updateProjectAction(fd({ projectId: proj.id, name: "pwned", color: "sage" })));
    await as(bob, () => actions.archiveProjectAction(fd({ projectId: proj.id })));
    await as(bob, () => actions.addRuleAction(fd({ projectId: proj.id, kind: "path", pattern: "/" })));
    await as(bob, () => actions.deleteTagAction(fd({ tagId: aliceTag.id })));
    await as(bob, () => actions.toggleExcludeAction(fd({ sessionId: a1.id })));
    await as(bob, () => actions.editEstimateAction(fd({ sessionId: a1.id, hours: "99" })));
    await as(bob, () => actions.assignSessionAction(fd({ sessionId: a1.id, projectId: "__none" })));
    // Bob can't file his own session under Alice's project, or tag his project with her tag.
    await as(bob, () => actions.assignSessionAction(fd({ sessionId: b1.id, projectId: proj.id })));
    await as(bob, () => actions.createProjectAction(fd({ name: "Bob app", color: "sage", tags: aliceTag.id })));
    await as(bob, () => actions.deleteProjectAction(fd({ projectId: proj.id, confirm: "delete" })));

    const [m] = await sql`select name from machines where id = ${aliceMachine}`;
    expect(m.name).toBe("Alice laptop");
    const [k] = await sql`select revoked_at from api_keys where id = ${keyId}`;
    expect(k.revoked_at).toBeNull();
    const [p] = await sql`select name, archived_at from projects where id = ${proj.id}`;
    expect(p).toEqual({ name: "Alice app", archived_at: null });
    expect(await sql`select 1 from project_rules where project_id = ${proj.id} and kind = 'path'`).toHaveLength(0);
    expect(await sql`select 1 from tags where id = ${aliceTag.id}`).toHaveLength(1);
    const [s] = await sql`select excluded, project_id from sessions where id = ${a1.id}`;
    expect(s).toEqual({ excluded: false, project_id: proj.id });
    expect(await sql`select 1 from estimates where session_id = ${a1.id}`).toHaveLength(0);
    expect((await querySessions({ userId: bob, ...ALL })).every((x) => x.project_id !== proj.id)).toBe(true);
    const bobProj = (await lookups(bob)).projects.find((x) => x.name === "Bob app");
    expect(bobProj?.tag_ids).toEqual([]);
  });

  it("the database refuses a session pointing at another user's project", async () => {
    const [proj] = (await lookups(alice)).projects;
    await expect(sql`update sessions set project_id = ${proj.id} where session_key = 'b1'`).rejects.toThrow();
  });

  it("settings are per user, and the hook gets its owner's settings", async () => {
    await saveSettings(alice, { timezone: "Europe/Paris", uploadTranscripts: false });
    expect((await getSettings(alice)).timezone).toBe("Europe/Paris");
    expect((await getSettings(bob)).timezone).not.toBe("Europe/Paris");
    expect((await hookConfig(aliceMachine, alice)).uploadTranscripts).toBe(false);
    expect((await hookConfig(bobMachine, bob)).uploadTranscripts).toBe(true);
  });

  it("live updates reach only the owner of the changed data", async () => {
    const got: Record<string, { tables: string[]; sessions: string[] }[]> = { alice: [], bob: [] };
    // a window wide enough that a slow CI runner still sees the two writes as one burst
    const offA = await live.subscribe(alice, (c) => got.alice.push(c), 400);
    const offB = await live.subscribe(bob, (c) => got.bob.push(c), 400);
    await ingestEvents(aliceMachine, alice, [ev("a1", "PreToolUse", 5), ev("a1", "PostToolUse", 6)]);
    await new Promise((r) => setTimeout(r, 900));
    expect(got.alice).toHaveLength(1); // the burst arrives as one change
    expect(got.alice[0].tables).toContain("sessions");
    expect(got.bob).toEqual([]);
    offA();
    await as(alice, () => actions.createTagAction(fd({ name: "Later" })));
    await new Promise((r) => setTimeout(r, 600));
    expect(got.alice).toHaveLength(1);
    expect(live.listenerCount(alice)).toBe(0);
    offB();
  });

  it("page intros are dismissed per user and can be shown again", async () => {
    expect((await getSettings(alice)).introsSeen).toEqual([]);
    await as(alice, () => actions.dismissIntroAction("dashboard"));
    await as(alice, () => actions.dismissIntroAction("dashboard"));
    await as(alice, () => actions.dismissIntroAction("not-a-page"));
    expect((await getSettings(alice)).introsSeen).toEqual(["dashboard"]);
    expect((await getSettings(bob)).introsSeen).toEqual([]);
    await as(alice, () => actions.resetIntrosAction());
    expect((await getSettings(alice)).introsSeen).toEqual([]);
  });

  it("estimates use the project's developer profile, then the user's, then the default", async () => {
    const { buildEstimatePrompt, DEFAULT_GUIDANCE } = await import("@/lib/estimate");
    const zlib = await import("node:zlib");
    const [s] = await sql<{ id: string }[]>`select id from sessions where user_id = ${alice} limit 1`;
    const line = JSON.stringify({ type: "user", message: { role: "user", content: "fix the bug" } });
    await sql`insert into transcripts (session_id, content, bytes) values (${s.id}, ${zlib.gzipSync(line)}, ${line.length})
      on conflict (session_id) do nothing`;
    const [proj] = await sql<{ id: string }[]>`insert into projects (user_id, name) values (${alice}, 'Guided') returning id`;
    await sql`update sessions set project_id = ${proj.id} where id = ${s.id}`;
    await saveSettings(alice, { estimateGuidance: "" });
    expect((await buildEstimatePrompt(s.id))!.system).toContain(DEFAULT_GUIDANCE);
    await saveSettings(alice, { estimateGuidance: "A junior developer." });
    expect((await buildEstimatePrompt(s.id))!.system).toContain("A junior developer.");
    await as(alice, () =>
      actions.updateProjectAction(fd({ projectId: proj.id, name: "Guided", estimateGuidance: "A staff engineer on this team." })).catch(() => {}),
    );
    // bob can't change alice's project
    await as(bob, () => actions.updateProjectAction(fd({ projectId: proj.id, name: "x", estimateGuidance: "hacked" })).catch(() => {}));
    const sys = (await buildEstimatePrompt(s.id))!.system;
    expect(sys).toContain("A staff engineer on this team.");
    expect(sys).not.toContain("A junior developer.");
  });

  it("history import is idempotent and never touches sessions it already has", async () => {
    const { importSession } = await import("@/lib/import");
    const evs = [ev("h1", "SessionStart", 100), ev("h1", "UserPromptSubmit", 101), ev("h1", "PreToolUse", 102), ev("h1", "Stop", 110)];
    evs.push({ ...ev("h1", "SessionEnd", 110), reason: "imported" } as (typeof evs)[number]);
    const count = async (key: string) =>
      (await sql<{ n: number }[]>`select count(*)::int as n from events e join sessions s on s.id = e.session_id where s.session_key = ${key}`)[0].n;

    expect(await importSession(aliceMachine, alice, "h1", evs)).toEqual({ status: "created", needsTranscript: true });
    expect(await count("h1")).toBe(5);
    const [s1] = await sql`select id, started_at, ended_at, prompt_count, user_id from sessions where session_key = 'h1'`;
    expect(s1.user_id).toBe(alice);
    expect(s1.prompt_count).toBe(1);
    expect(s1.ended_at).not.toBeNull();

    // run again, twice at once: nothing new
    const again = await Promise.all([importSession(aliceMachine, alice, "h1", evs), importSession(aliceMachine, alice, "h1", evs)]);
    expect(again.map((r) => r.status)).toEqual(["exists", "exists"]);
    expect(await count("h1")).toBe(5);
    const [s2] = await sql`select prompt_count, started_at from sessions where session_key = 'h1'`;
    expect(s2.prompt_count).toBe(1);

    // concurrent first imports create the session once
    const first = await Promise.all([1, 2, 3].map(() => importSession(aliceMachine, alice, "h2", evs.map((e) => ({ ...e, session_id: "h2" })))));
    expect(first.filter((r) => r.status === "created")).toHaveLength(1);
    expect(await count("h2")).toBe(5);

    // a session the hook tracked live keeps its own events, and a hand-edited estimate stays
    const [live] = await sql<{ id: string }[]>`select id from sessions where session_key = 'a1' and machine_id = ${aliceMachine}`;
    const before = await count("a1");
    await sql`insert into estimates (session_id, status, source, hours, edited) values (${live.id}, 'done', 'server', 7, true)
      on conflict (session_id) do update set hours = 7, edited = true`;
    const r = await importSession(aliceMachine, alice, "a1", evs.map((e) => ({ ...e, session_id: "a1" })));
    expect(r.status).toBe("exists");
    expect(await count("a1")).toBe(before);
    const [est] = await sql`select hours, edited from estimates where session_id = ${live.id}`;
    expect(est).toMatchObject({ hours: 7, edited: true });

    // the same session key on bob's machine is bob's own session
    expect((await importSession(bobMachine, bob, "h1", evs)).status).toBe("created");
    const owners = await sql<{ user_id: string }[]>`select user_id from sessions where session_key = 'h1' order by user_id`;
    expect(owners.map((o) => o.user_id).sort()).toEqual([alice, bob].sort());
  });

  it("titles: written at session end, kept apart from estimates, and never replace a typed title", async () => {
    const { saveTitle, cleanTitle, parseLocalTitle } = await import("@/lib/title");
    const zlib = await import("node:zlib");
    expect(cleanTitle('  "Fix the login redirect loop."  ')).toBe("Fix the login redirect loop");
    expect(parseLocalTitle('{"title":"Add CSV export"}')).toBe("Add CSV export");
    await saveSettings(alice, { estimateMode: "local" });

    const t = [ev("t1", "SessionStart", 200), { ...ev("t1", "UserPromptSubmit", 201), prompt: "please look at the thing ".repeat(20) }];
    await ingestEvents(aliceMachine, alice, t);
    const [s] = await sql<{ id: string }[]>`select id from sessions where session_key = 't1'`;
    const line = JSON.stringify({ type: "user", message: { role: "user", content: "fix it" } });
    await sql`insert into transcripts (session_id, content, bytes) values (${s.id}, ${zlib.gzipSync(line)}, ${line.length})`;
    await ingestEvents(aliceMachine, alice, [ev("t1", "SessionEnd", 230)]);
    const row = async () => (await sql`select title, title_source, title_status from sessions where id = ${s.id}`)[0];
    expect(await row()).toMatchObject({ title_source: "prompt", title_status: "pending" });
    expect((await hookConfig(aliceMachine, alice)).pendingTitles).toContain("t1");
    const [est] = await sql`select status from estimates where session_id = ${s.id}`;
    expect(est.status).toBe("pending"); // the estimate is its own job

    await saveTitle(s.id, "Fix the widget layout");
    expect(await row()).toMatchObject({ title: "Fix the widget layout", title_source: "generated", title_status: "done" });
    // later events keep the generated title
    await ingestEvents(aliceMachine, alice, [{ ...ev("t1", "UserPromptSubmit", 240), prompt: "another" }]);
    expect((await row()).title).toBe("Fix the widget layout");

    // a typed title wins over automatic ones, and other users can't rename
    await as(alice, () => actions.renameSessionAction(fd({ sessionId: s.id, title: "Acme: widget work" })));
    await as(bob, () => actions.renameSessionAction(fd({ sessionId: s.id, title: "hacked" })));
    await saveTitle(s.id, "Automatic");
    expect(await row()).toMatchObject({ title: "Acme: widget work", title_source: "manual" });
    expect((await hookConfig(aliceMachine, alice)).pendingTitles).not.toContain("t1");

    // "Generate title" asks for one anyway
    await as(alice, () => actions.generateTitleAction(fd({ sessionId: s.id })));
    expect(await row()).toMatchObject({ title_source: "prompt", title_status: "pending" });
    await saveTitle(s.id, "Rework the widget grid");
    expect((await row()).title).toBe("Rework the widget grid");
  });

  it("presets are per user", async () => {
    await as(alice, () => actions.savePresetAction(fd({ name: "Monthly", query: "from=a" })));
    await as(bob, () => actions.savePresetAction(fd({ name: "Monthly", query: "from=b" })));
    const [ap] = await sql`select id from report_presets where user_id = ${alice}`;
    await as(bob, () => actions.deletePresetAction(fd({ presetId: ap.id })));
    const rows = await sql<{ user_id: string; config: { query: string } }[]>`select user_id, config from report_presets order by user_id`;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.user_id === alice)?.config.query).toBe("from=a");
  });
  it("report filters: a clicked day, the Unassigned project, and bad ids", async () => {
    const { parseReportParams, reportFilter, UNASSIGNED } = await import("@/lib/filters");
    const { toPdf, toCsv } = await import("@/lib/export");
    // an unassigned session on another day, with a long title
    const other = (min: number, event: string) => ({ ...ev("a-un", event, min, "git@github.com:someone/else.git"), ts: new Date(Date.UTC(2026, 10, 3, 15, min)).toISOString() });
    await ingestEvents(aliceMachine, alice, [other(0, "SessionStart"), other(1, "UserPromptSubmit"), other(31, "Stop")]);
    await sql`update sessions set title = ${"A very long session title ".repeat(6)} where session_key = 'a-un'`;
    const tz = "UTC";
    const base = { from: "2026-11-01", to: "2026-11-30" };

    const month = parseReportParams({ ...base, projects: "not-a-uuid", tags: "x'; drop", machines: "1" }, tz);
    expect([month.projects, month.tags, month.machines]).toEqual([[], [], []]);
    const everything = await buildReport(reportFilter(alice, parseReportParams(base, tz), tz), "session");
    expect((await buildReport(reportFilter(alice, month, tz), "session")).rows).toHaveLength(everything.rows.length);
    const keyOf = (r: { rows: { key: string }[]; sessions: { id: string; session_key: string }[] }) =>
      r.rows.map((x) => r.sessions.find((y) => y.id === x.key)?.session_key);

    const day = parseReportParams({ ...base, day: "2026-11-03" }, tz);
    expect(day.day).toBe("2026-11-03");
    const dayRep = await buildReport(reportFilter(alice, day, tz), "session");
    expect(keyOf(dayRep)).toEqual(["a-un"]);
    expect(parseReportParams({ ...base, day: "2026-12-03" }, tz).day).toBeUndefined(); // outside the range

    const un = parseReportParams({ ...base, projects: UNASSIGNED }, tz);
    const unRep = await buildReport(reportFilter(alice, un, tz), "session");
    expect(unRep.rows.every((r) => r.projectId === null)).toBe(true);
    expect(keyOf(unRep)).toContain("a-un");
    const [proj] = (await lookups(alice)).projects;
    const both = parseReportParams({ ...base, projects: `${proj.id},${UNASSIGNED}` }, tz);
    const onlyProj = await buildReport(reportFilter(alice, parseReportParams({ ...base, projects: proj.id }, tz), tz), "session");
    expect((await buildReport(reportFilter(alice, both, tz), "session")).totals.sessions).toBe(onlyProj.totals.sessions + unRep.totals.sessions);

    // the session PDF renders (landscape, with wrapped titles) and the CSV drops the all-1s count column
    const sess = parseReportParams({ ...base, group: "session" }, tz);
    const rep = await buildReport(reportFilter(alice, sess, tz), "session");
    const pdf = await toPdf(sess, rep, "All sessions");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1")).toMatch(/MediaBox \[0 0 792 612\]/);
    const csv = toCsv(sess, rep);
    // token tracking is off by default: no token measures, even when asked for
    expect(csv.split("\r\n")[0]).toBe("Started,Project,Session,Attended h,Agent h,Agent ÷ att.,Dev-equiv. h");
    expect(parseReportParams({ ...base, measures: "attended,tokens,cost" }, tz).measures).toEqual(["attended"]);
    const withTokens = parseReportParams({ ...base, group: "session" }, tz, { tokens: true });
    expect(toCsv(withTokens, rep).split("\r\n")[0]).toBe(
      "Started,Project,Session,Attended h,Agent h,Agent ÷ att.,Dev-equiv. h,Input tokens,Output tokens,Cache write tokens,Cache read tokens",
    );
    // the cost column is opt-in, and on by default only when the user shows costs
    expect(withTokens.measures).not.toContain("cost");
    const withCost = parseReportParams({ ...base, group: "session" }, tz, { tokens: true, showCost: true });
    expect(toCsv(withCost, rep).split("\r\n")[0]).toMatch(/,API cost USD \(est\.\)$/);
    const costPdf = await toPdf(withCost, rep, "All sessions");
    expect(costPdf.subarray(0, 5).toString()).toBe("%PDF-");
  });
  it("each user's API key is theirs alone: encrypted, never shared, used only for their sessions", async () => {
    const keys = await import("@/lib/api-keys");
    const aliceKey = "sk-ant-api03-alice" + "a".repeat(30) + "AL1C";
    await keys.saveUserApiKey(alice, aliceKey, null);
    const [row] = await sql<{ ciphertext: string; hint: string }[]>`select ciphertext, hint from user_api_keys where user_id = ${alice}`;
    expect(row.ciphertext).not.toContain("alice");
    expect(row.hint).toBe("AL1C");
    expect(await keys.resolveApiKey(alice)).toEqual({ key: aliceKey, source: "user" });
    expect(await keys.resolveApiKey(bob)).toBeNull(); // no shared key in tests, and never Alice's
    const status = await keys.keyStatus(alice);
    expect(status).toMatchObject({ source: "user", hint: "AL1C" });
    expect(JSON.stringify(status)).not.toContain(aliceKey);

    // a ciphertext copied onto Bob's row doesn't decrypt for Bob
    await sql`insert into user_api_keys (user_id, ciphertext, hint) values (${bob}, ${row.ciphertext}, 'AL1C')`;
    await expect(keys.resolveApiKey(bob)).rejects.toThrow();
    await keys.deleteUserApiKey(bob);

    // the shared key covers Bob only when the operator allows it
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-shared" + "s".repeat(30);
    process.env.ANTHROPIC_SHARED_KEY_USERS = "alice@example.com";
    expect(await keys.resolveApiKey(bob)).toBeNull();
    process.env.ANTHROPIC_SHARED_KEY_USERS = "*";
    expect((await keys.resolveApiKey(bob))?.source).toBe("shared");
    expect((await keys.resolveApiKey(alice))?.source).toBe("user"); // own key wins
    process.env.ANTHROPIC_API_KEY = "";
    delete process.env.ANTHROPIC_SHARED_KEY_USERS;

    // a server estimate for Bob's session with no key fails with a clear message, not Alice's key
    const [b1] = await querySessions({ userId: bob, ...ALL });
    await expect(keys.anthropicFor(bob)).rejects.toThrow(/add yours in Settings/);
    expect(b1).toBeTruthy();

    // the save action rejects things that aren't keys, and removing works
    await as(alice, () => actions.saveApiKeyAction(fd({ apiKey: "not a key" })));
    expect((await keys.resolveApiKey(alice))?.key).toBe(aliceKey);
    await as(alice, () => actions.removeApiKeyAction());
    expect(await keys.resolveApiKey(alice)).toBeNull();
  });
  it("remembers each computer's hook version and tells an old hook to update", async () => {
    const { POST } = await import("@/app/api/ingest/events/route");
    const { LATEST_HOOK_VERSION } = await import("@/lib/hook-version");
    const send = async (headers: Record<string, string>) => {
      const res = await POST(
        new Request("http://x/api/ingest/events", {
          method: "POST",
          headers: { authorization: `Bearer ${aliceKey}`, "content-type": "application/json", ...headers },
          body: JSON.stringify({ events: [{ ...ev("hv1", "SessionStart", 0), host: { hostname: "a", os: "win32 10.0" } }] }),
        }),
      );
      expect(res.status).toBe(200);
      const [m] = await sql<{ hook_version: string | null }[]>`select hook_version from machines where id = ${aliceMachine}`;
      return { body: await res.json(), version: m.hook_version };
    };
    const old = await send({ "user-agent": "agent-time-tracker-hook/0.1.2" });
    expect(old.version).toBe("0.1.2");
    expect(old.body.config.hookUpdate).toMatchObject({ current: "0.1.2", latest: LATEST_HOOK_VERSION });
    expect(old.body.config.hookUpdate.command).toContain("irm "); // Windows computer
    expect(old.body.config.hookUpdate.message).toContain("out of date");

    const none = await send({ "user-agent": "curl/8" });
    expect(none.version).toBeNull(); // no version counts as old
    expect(none.body.config.hookUpdate.current).toBeNull();

    const fresh = await send({ "x-att-hook-version": LATEST_HOOK_VERSION });
    expect(fresh.version).toBe(LATEST_HOOK_VERSION);
    expect(fresh.body.config.hookUpdate).toBeNull();
    // Bob's computer is untouched
    const [b] = await sql<{ hook_version: string | null }[]>`select hook_version from machines where id = ${bobMachine}`;
    expect(b.hook_version).toBeNull();
  });
  it("logs carry the user, computer and Claude session, never the prompt, and each user sees only their own", async () => {
    const { startLogStore, stopLogStore, flushLogs, queryLogs, isLogAdmin } = await import("@/lib/log-store");
    const { log } = await import("@/lib/log");
    const { POST } = await import("@/app/api/ingest/events/route");
    const { LATEST_HOOK_VERSION } = await import("@/lib/hook-version");
    const level = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = "info";
    startLogStore();
    try {
      const res = await POST(
        new Request("http://x/api/ingest/events", {
          method: "POST",
          headers: { authorization: `Bearer ${aliceKey}`, "content-type": "application/json", "x-att-hook-version": LATEST_HOOK_VERSION },
          body: JSON.stringify({ events: [{ ...ev("log-a", "UserPromptSubmit", 30), prompt: "TOP SECRET plan for sk-ant-abcdefghijklmnopqrstuvwxyz" }] }),
        }),
      );
      expect(res.status).toBe(200);
      log.info("something about bob", { userId: bob, machineId: bobMachine, claudeSession: "bob-sess", apiKey: "sk-ant-nope", count: 3 });
      log.info("server only line");
      await flushLogs();
    } finally {
      stopLogStore();
      process.env.LOG_LEVEL = level;
    }
    const raw = await sql<{ msg: string; user_id: string | null; claude_session: string | null; machine: string | null; data: unknown }[]>`
      select msg, user_id, claude_session, machine, data from app_logs`;
    const started = raw.find((r) => r.msg === "session started" && r.claude_session === "log-a");
    expect(started).toMatchObject({ user_id: alice, machine: "Alice laptop" });
    const all = JSON.stringify(raw);
    expect(all).not.toContain("TOP SECRET");
    expect(all).not.toContain("sk-ant-");
    expect(raw.find((r) => r.msg === "something about bob")?.data).toEqual({ count: 3 });

    expect(await isLogAdmin(alice)).toBe(true); // first to sign in runs the server
    expect(await isLogAdmin(bob)).toBe(false);
    const bobView = await queryLogs({ uid: bob, admin: false }, { range: "all", level: "debug", user: alice });
    expect(bobView.rows.map((r) => r.msg)).toEqual(["something about bob"]);
    const aliceView = await queryLogs({ uid: alice, admin: true }, { range: "all", level: "debug" });
    expect(aliceView.rows.map((r) => r.msg)).toEqual(expect.arrayContaining(["session started", "something about bob", "server only line"]));
    const bySession = await queryLogs({ uid: alice, admin: true }, { range: "all", level: "debug", session: "log" });
    expect(bySession.rows.length).toBeGreaterThan(0);
    expect(bySession.rows.every((r) => r.claude_session === "log-a")).toBe(true);
    const system = await queryLogs({ uid: alice, admin: true }, { range: "all", level: "debug", user: "system" });
    expect(system.rows.every((r) => r.user_id === null)).toBe(true);
    // Bob never sees the title of Alice's session even through an admin-less join
    expect(bobView.rows.every((r) => r.session_title === null)).toBe(true);
  });

  it("token usage: idempotent, counted once across resumed sessions, per owner, and in reports", async () => {
    const usage = await import("@/lib/usage");
    const zlib = await import("node:zlib");
    const [a1] = await sql<{ id: string }[]>`select id from sessions where session_key = 'a1'`;
    const [b1] = await sql<{ id: string }[]>`select id from sessions where session_key = 'b1'`;
    const rec = (id: string, min: number, output: number, model = "claude-opus-4-8") => ({
      id,
      ts: new Date(Date.UTC(2026, 10, 2, 14, min)).toISOString(),
      model,
      input: 10,
      output,
      cache_write_5m: 1000,
      cache_write_1h: 0,
      cache_read: 50_000,
      subagent: false,
    });

    // through the route, with the machine key, like the hook
    const { POST } = await import("@/app/api/ingest/usage/route");
    const send = (key: string, body: unknown) =>
      POST(new Request("http://x/api/ingest/usage", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
    // off by default, for each user: the hook isn't asked for counts and the server drops any it gets
    expect((await hookConfig(aliceMachine, alice)).trackTokens).toBe(false);
    let res = await send(aliceKey, { session_id: "a1", records: [rec("msg_a", 5, 100)] });
    expect(await res.json()).toMatchObject({ ok: true, changed: 0, tracking: false });
    expect((await sql`select 1 from token_usage where user_id = ${alice}`).length).toBe(0);
    await saveSettings(alice, { trackTokens: true });
    expect((await hookConfig(aliceMachine, alice)).trackTokens).toBe(true);
    expect((await hookConfig(bobMachine, bob)).trackTokens).toBe(false); // Alice's choice is hers alone

    res = await send(aliceKey, { session_id: "a1", records: [rec("msg_a", 5, 100), rec("msg_b", 10, 200)] });
    expect(await res.json()).toMatchObject({ ok: true, changed: 2 });
    res = await send(aliceKey, { session_id: "a1", records: [rec("msg_a", 5, 100), rec("msg_b", 10, 200)] });
    expect(await res.json()).toMatchObject({ changed: 0 }); // sent again: nothing changes
    expect((await send(aliceKey, { session_id: "nope", records: [rec("x", 1, 1)] })).status).toBe(404);
    expect((await send(aliceKey, { session_id: "a1", records: [{ id: "x" }] })).status).toBe(400);
    // Alice's key can't add to Bob's session: it is looked up on her own machine only
    expect((await send(aliceKey, { session_id: "b1", records: [rec("x", 1, 1)] })).status).toBe(404);

    // a later, larger count for the same reply raises it
    expect(await usage.recordUsage(a1.id, alice, [rec("msg_b", 10, 250)])).toBe(1);
    // a resumed session repeating Alice's reply doesn't count it twice
    await ingestEvents(aliceMachine, alice, [ev("a2", "SessionStart", 40), ev("a2", "UserPromptSubmit", 41), ev("a2", "Stop", 45)]);
    const [a2] = await sql<{ id: string }[]>`select id from sessions where session_key = 'a2'`;
    expect(await usage.recordUsage(a2.id, alice, [rec("msg_a", 5, 100)])).toBe(0);
    // Bob's reply with the same id is his own row
    expect(await usage.recordUsage(b1.id, bob, [rec("msg_a", 5, 7, "claude-sonnet-5-5")])).toBe(1);

    const [s] = await querySessions({ userId: alice, ...ALL }).then((r) => r.filter((x) => x.session_key === "a1"));
    expect(s.tok_out).toBe(350);
    expect(s.tok_in).toBe(2 * (10 + 1000 + 50_000));
    const rep = await buildReport({ userId: alice, ...ALL }, "day");
    expect(rep.totals.tokens.output).toBe(350);
    expect(rep.rows.find((r) => r.day === "2026-11-02")?.tokens.output).toBe(350);
    // $25/M out, $5/M in, $6.25/M cache writes, $0.50/M cache reads
    expect(rep.totals.tokens.costUsd).toBeCloseTo((350 * 25 + 20 * 5 + 2000 * 6.25 + 100_000 * 0.5) / 1e6, 9);
    expect((await buildReport({ userId: bob, ...ALL }, "project")).totals.tokens.output).toBe(0); // Bob hasn't turned it on
    await saveSettings(bob, { trackTokens: true });
    expect((await buildReport({ userId: bob, ...ALL }, "project")).totals.tokens.output).toBe(7);
    // outside the range: nothing
    expect((await buildReport({ userId: alice, from: Date.UTC(2026, 10, 3), to: Date.UTC(2026, 10, 4) }, "day")).totals.tokens.output).toBe(0);

    // the user's own price table
    await saveSettings(alice, { tokenPrices: [{ model: "claude-opus", input: 0, output: 1_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }] });
    expect((await buildReport({ userId: alice, ...ALL }, "project")).totals.tokens.costUsd).toBeCloseTo(350, 6);
    await saveSettings(alice, { tokenPrices: null });

    // an uploaded transcript is read too, and the background pass reads each one once
    const lines = [
      JSON.stringify({ type: "assistant", timestamp: new Date(Date.UTC(2026, 10, 2, 14, 15)).toISOString(), message: { id: "msg_c", model: "claude-opus-4-8", usage: { input_tokens: 1, output_tokens: 40 } } }),
      JSON.stringify({ type: "assistant", timestamp: new Date(Date.UTC(2026, 10, 2, 14, 5)).toISOString(), message: { id: "msg_a", model: "claude-opus-4-8", usage: { input_tokens: 10, output_tokens: 100 } } }),
    ].join("\n");
    await sql`insert into transcripts (session_id, content, bytes) values (${a1.id}, ${zlib.gzipSync(lines)}, 10)
      on conflict (session_id) do update set content = excluded.content, usage_parsed = null`;
    // while Alice has it off, her transcript is left unread for later
    await saveSettings(alice, { trackTokens: false });
    expect(await usage.parseStoredTranscript(a1.id)).toBe(0);
    await usage.backfillUsage(200, alice);
    expect((await sql`select usage_parsed from transcripts where session_id = ${a1.id}`)[0].usage_parsed).toBeNull();
    await saveSettings(alice, { trackTokens: true });
    expect(await usage.backfillUsage(200, alice)).toBeGreaterThanOrEqual(1); // other tests stored transcripts too
    expect(await usage.backfillUsage()).toBeGreaterThanOrEqual(0);
    expect(await usage.backfillUsage()).toBe(0);
    const [again] = await querySessions({ userId: alice, ...ALL }).then((r) => r.filter((x) => x.session_key === "a1"));
    expect(again.tok_out).toBe(390);
  });

  it("related links: found on upload, picked by the estimate, per owner, and in session exports", async () => {
    const zlib = await import("node:zlib");
    const { refreshTranscriptLinks, loadLinks, backfillLinks } = await import("@/lib/session-links");
    const { parseReportParams, reportFilter } = await import("@/lib/filters");
    const { buildEstimatePrompt, parseLocalEstimate, saveEstimate } = await import("@/lib/estimate");
    const { toCsv } = await import("@/lib/export");
    await ingestEvents(aliceMachine, alice, [ev("l1", "SessionStart", 300), ev("l1", "UserPromptSubmit", 301), ev("l1", "Stop", 320)]);
    const [s] = await sql<{ id: string; project_id: string | null }[]>`select id, project_id from sessions where session_key = 'l1'`;
    const lines = [
      JSON.stringify({ type: "user", message: { role: "user", content: "Do ACME-7 and #5, spec: https://acme.atlassian.net/wiki/spaces/ENG/pages/9/Spec" } }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "w", name: "WebFetch", input: { url: "https://developer.mozilla.org/x" } }] } }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "p", name: "Bash", input: { command: "gh pr create --title x" } }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "p", content: "https://github.com/acme-co/app/pull/3" }] } }),
    ].join("\n");
    await sql`insert into transcripts (session_id, content, bytes) values (${s.id}, ${zlib.gzipSync(lines)}, ${lines.length})`;
    expect(await refreshTranscriptLinks(s.id)).toBe(5);
    expect(await backfillLinks()).toBeGreaterThanOrEqual(0); // other tests' transcripts
    expect(await backfillLinks()).toBe(0);
    const visible = async (uid = alice) => ((await loadLinks(uid, [s.id])).get(s.id) ?? []).map((l) => [l.label, l.url]);
    // the reference page is noise; #5 links to the repository's issues; ACME-7 has no pattern yet
    expect(await visible()).toEqual([
      ["acme-co/app#3", "https://github.com/acme-co/app/pull/3"],
      ["ACME-7", null],
      ["#5", "https://github.com/acme-co/app/issues/5"],
      ["Spec", "https://acme.atlassian.net/wiki/spaces/ENG/pages/9/Spec"],
    ]);
    expect(await visible(bob)).toEqual([]);

    // a pattern on the project makes the key a link; Bob can't add one to Alice's project
    expect(s.project_id).not.toBeNull();
    await as(bob, () => actions.addIssuePatternAction(fd({ projectId: s.project_id as string, url: "https://evil.dev/{key}" })));
    await as(alice, () => actions.addIssuePatternAction(fd({ projectId: s.project_id as string, url: "https://acme.atlassian.net/browse/{key}", prefixes: "acme" })));
    expect((await visible()).find((l) => l[0] === "ACME-7")?.[1]).toBe("https://acme.atlassian.net/browse/ACME-7");

    // the estimate's prompt lists the candidates; its answer picks and describes them
    const prompt = (await buildEstimatePrompt(s.id))!.user;
    expect(prompt).toContain("- https://github.com/acme-co/app/pull/3 | guess: pr | created");
    expect(prompt).toContain("- ACME-7 | guess: issue | pasted");
    const est = parseLocalEstimate({
      hours: 1, low_hours: 1, high_hours: 2, confidence: "medium", summary: "x", tasks: [], rationale: "x",
      links: [
        { ref: "ACME-7", type: "issue", title: "Login fails", note: "the ticket this work was for" },
        { ref: "https://github.com/acme-co/app/pull/3/", type: "pr", title: "Fix login", note: "opened this PR" },
        { ref: "https://made-up.dev/x", type: "doc", title: "", note: "invented" },
      ],
    });
    await saveEstimate(s.id, est, "local", "claude-code");
    const picked = (await loadLinks(alice, [s.id])).get(s.id) ?? [];
    expect(picked.map((l) => [l.label, l.title, l.note])).toEqual([
      ["ACME-7", "Login fails", "the ticket this work was for"],
      ["acme-co/app#3", "Fix login", "opened this PR"],
    ]);
    // a re-upload keeps those judgements
    await refreshTranscriptLinks(s.id);
    expect(((await loadLinks(alice, [s.id])).get(s.id) ?? []).length).toBe(2);
    // an older estimate without links still parses
    expect(parseLocalEstimate({ hours: 1, low_hours: 1, high_hours: 2, confidence: "low", summary: "", tasks: [], rationale: "" }).links).toEqual([]);

    // remove, restore and add by hand; Bob can't touch them
    const pr = picked[1];
    await as(bob, () => actions.toggleLinkAction(fd({ linkId: pr.id, dismiss: "1" })));
    expect(((await loadLinks(alice, [s.id])).get(s.id) ?? []).length).toBe(2);
    await as(alice, () => actions.toggleLinkAction(fd({ linkId: pr.id, dismiss: "1" })));
    expect(((await loadLinks(alice, [s.id])).get(s.id) ?? []).map((l) => l.label)).toEqual(["ACME-7"]);
    await as(alice, () => actions.toggleLinkAction(fd({ linkId: pr.id, dismiss: "0" })));
    await as(bob, () => actions.addLinkAction(fd({ sessionId: s.id, url: "https://evil.dev/x" })));
    await as(alice, () => actions.addLinkAction(fd({ sessionId: s.id, url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/10/Runbook", note: "deploy steps" })));
    const after = (await loadLinks(alice, [s.id])).get(s.id) ?? [];
    expect(after.map((l) => l.label)).toEqual(["Runbook", "ACME-7", "acme-co/app#3"]);

    // the session export carries them when asked for
    const p = parseReportParams({ from: "2026-11-01", to: "2026-11-30", group: "session", measures: "attended,links" }, "UTC");
    const rep = await buildReport(reportFilter(alice, p, "UTC"), "session");
    const csv = toCsv(p, rep, await loadLinks(alice, rep.rows.map((r) => r.key)));
    expect(csv.split("\r\n")[0]).toBe("Started,Project,Session,Attended h,Related links");
    expect(csv).toContain("ACME-7: Login fails (the ticket this work was for) https://acme.atlassian.net/browse/ACME-7");
  });
});

describe.skipIf(!url)("upgrading a single-tenant database", () => {
  afterAll(async () => {
    await sql.end().catch(() => {});
  });

  it("gives existing data to the first person who signs in, and nobody else", async () => {
    await freshSchema();
    // the v0.1 schema, with data and no users (nobody had signed in yet)
    await sql.unsafe(fs.readFileSync(path.join(process.cwd(), "migrations/001_init.sql"), "utf8"));
    await sql`create table schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
    await sql`insert into schema_migrations (name) values ('001_init.sql')`;
    const [m] = await sql`insert into machines (name) values ('Old desktop') returning id`;
    const [p] = await sql`insert into projects (name) values ('Acme') returning id`;
    await sql`insert into tags (name) values ('Client')`;
    await sql`insert into settings (key, value) values ('timezone', '"Asia/Tokyo"')`;
    await sql`insert into sessions (machine_id, session_key, started_at, last_event_at, project_id, assignment)
      values (${m.id}, 'old', now(), now(), ${p.id}, 'auto')`;

    await runMigrations();
    await ensureMigrated();
    const first = await upsertUser("first-sub", null, "First");
    const second = await upsertUser("other-sub", null, "Other");

    const mine = await querySessions({ userId: first, from: 0, to: Date.now() + 86400_000 });
    expect(mine.map((s) => s.session_key)).toEqual(["old"]);
    expect(mine[0].project_id).toBe(p.id);
    expect((await lookups(first)).tags.map((t) => t.name)).toEqual(["Client"]);
    expect((await getSettings(first)).timezone).toBe("Asia/Tokyo");

    expect(await querySessions({ userId: second, from: 0, to: Date.now() + 86400_000 })).toEqual([]);
    const theirs = await lookups(second);
    expect([theirs.projects, theirs.tags, theirs.machines]).toEqual([[], [], []]);
  });
});
