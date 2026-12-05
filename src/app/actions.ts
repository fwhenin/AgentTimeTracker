"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUid } from "@/lib/auth";
import { sql } from "@/lib/db";
import { markEstimate, maybeQueueEstimate, queueServerEstimate } from "@/lib/estimate";
import { maybeQueueTitle } from "@/lib/title";
import { SWATCHES } from "@/lib/format";
import { createKey } from "@/lib/keys";
import { ensureMigrated } from "@/lib/migrate";
import { addRule, assignWithRule, rematchSessions } from "@/lib/projects";
import { getSettings, saveSettings, type EstimateMode } from "@/lib/settings";
import { HELP_PAGES } from "@/lib/help";
import { log } from "@/lib/log";
import { LINK_KINDS, classifyUrl, parsePatterns, parsePrefixes, validPattern } from "@/lib/links";
import { DEFAULT_PRICES, backfillUsage, type PriceRow } from "@/lib/usage";
import { checkAnthropicKey, deleteUserApiKey, looksLikeAnthropicKey, recordKeyCheck, resolveApiKey, saveUserApiKey } from "@/lib/api-keys";

/** Signed-in user's id. Every write below is limited to rows that user owns. */
async function guard() {
  await ensureMigrated();
  return requireUid();
}

/** Keep only ids of tags the user owns (form values are untrusted). */
async function ownTags(uid: string, fd: FormData) {
  const ids = fd.getAll("tags").filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v));
  if (!ids.length) return [];
  const rows = await sql<{ id: string }[]>`select id from tags where user_id = ${uid} and id = any(${ids}::uuid[])`;
  return rows.map((r) => r.id);
}

async function ownsProject(uid: string, id: string) {
  if (!id) return false;
  const [r] = await sql`select 1 from projects where id = ${id} and user_id = ${uid}`;
  return !!r;
}

async function ownsSession(uid: string, id: string) {
  if (!id) return false;
  const [r] = await sql`select 1 from sessions where id = ${id} and user_id = ${uid}`;
  return !!r;
}

function str(fd: FormData, k: string) {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
}

function swatch(v: string) {
  return (SWATCHES as readonly string[]).includes(v) ? v : "sage";
}

// ---------- machines & keys ----------

export type KeyState = { key?: string; machine?: string; error?: string };

export async function createMachineAction(_prev: KeyState, fd: FormData): Promise<KeyState> {
  const uid = await guard();
  const name = str(fd, "name");
  if (!name) return { error: "Give the machine a name, like “Work laptop”." };
  const [m] = await sql<{ id: string }[]>`insert into machines (user_id, name) values (${uid}, ${name.slice(0, 100)}) returning id`;
  const key = await createKey(m.id);
  log.info("computer added", { userId: uid, machineId: m.id, machineName: name.slice(0, 100) });
  revalidatePath("/settings");
  return { key, machine: name };
}

export async function newKeyAction(_prev: KeyState, fd: FormData): Promise<KeyState> {
  const uid = await guard();
  const id = str(fd, "machineId");
  const [m] = await sql<{ name: string }[]>`select name from machines where id = ${id} and user_id = ${uid}`;
  if (!m) return { error: "Machine not found" };
  await sql`update api_keys set revoked_at = now() where machine_id = ${id} and revoked_at is null`;
  const key = await createKey(id);
  log.info("new machine key made (old keys revoked)", { userId: uid, machineId: id, machineName: m.name });
  revalidatePath("/settings");
  return { key, machine: m.name };
}

export async function revokeKeyAction(fd: FormData) {
  const uid = await guard();
  await sql`update api_keys set revoked_at = now() where id = ${str(fd, "keyId")}
    and machine_id in (select id from machines where user_id = ${uid})`;
  log.info("machine key revoked", { userId: uid });
  revalidatePath("/settings");
}

export async function renameMachineAction(fd: FormData) {
  const uid = await guard();
  const name = str(fd, "name");
  if (name) await sql`update machines set name = ${name.slice(0, 100)} where id = ${str(fd, "machineId")} and user_id = ${uid}`;
  revalidatePath("/settings");
}

export async function deleteMachineAction(fd: FormData) {
  const uid = await guard();
  if (str(fd, "confirm") !== "delete") return;
  await sql`delete from machines where id = ${str(fd, "machineId")} and user_id = ${uid}`;
  log.info("computer deleted", { userId: uid, machineId: str(fd, "machineId") });
  revalidatePath("/settings");
}

// ---------- settings ----------

export async function saveSettingsAction(fd: FormData) {
  const uid = await guard();
  const mode = str(fd, "estimateMode") as EstimateMode;
  const cutoff = Number(str(fd, "idleCutoffMinutes"));
  const stale = Number(str(fd, "staleAfterMinutes"));
  const tz = str(fd, "timezone");
  let validTz: string | undefined;
  try {
    if (tz) {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      validTz = tz;
    }
  } catch {
    validTz = undefined;
  }
  await saveSettings(uid, {
    timezone: validTz,
    idleCutoffMinutes: Number.isFinite(cutoff) && cutoff >= 1 && cutoff <= 480 ? Math.round(cutoff) : undefined,
    staleAfterMinutes: Number.isFinite(stale) && stale >= 5 && stale <= 1440 ? Math.round(stale) : undefined,
    estimateMode: ["server", "local", "off"].includes(mode) ? mode : undefined,
    estimateModel: str(fd, "estimateModel") || undefined,
    localClaudeModel: str(fd, "localClaudeModel"),
    uploadTranscripts: fd.get("uploadTranscripts") === "on",
    estimateGuidance: str(fd, "estimateGuidance").slice(0, 2000),
  });
  log.info("settings saved", { userId: uid, mode: ["server", "local", "off"].includes(mode) ? mode : undefined, idle_cutoff_minutes: cutoff, stale_after_minutes: stale, timezone: validTz });
  revalidatePath("/", "layout");
  redirect("/settings?saved=1");
}

// ---------- token prices ----------

export async function savePricesAction(fd: FormData) {
  const uid = await guard();
  const before = await getSettings(uid);
  const trackTokens = fd.get("trackTokens") === "on";
  // The cost option and the price table are only on the form while tracking is on;
  // when they're absent, leave them as they were.
  if (!fd.has("rows")) {
    await saveSettings(uid, { trackTokens });
    log.info("token tracking saved", { userId: uid, on: trackTokens });
    if (trackTokens && !before.trackTokens) startBackfill(uid);
    revalidatePath("/", "layout");
    redirect("/settings?saved=1#prices");
  }
  const rows = Number(str(fd, "rows")) || 0;
  const num = (k: string) => {
    const v = Number(str(fd, k));
    return Number.isFinite(v) && v >= 0 && v < 100_000 ? v : null;
  };
  const table: PriceRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(rows, 200); i++) {
    const model = str(fd, `model_${i}`).trim().toLowerCase().slice(0, 120);
    if (!model || seen.has(model)) continue;
    const input = num(`input_${i}`);
    const output = num(`output_${i}`);
    if (input == null || output == null) continue;
    seen.add(model);
    table.push({
      model,
      input,
      output,
      cacheWrite5m: num(`cw5_${i}`) ?? input * 1.25,
      cacheWrite1h: num(`cw1_${i}`) ?? input * 2,
      cacheRead: num(`cr_${i}`) ?? input * 0.1,
    });
  }
  const same = JSON.stringify(table) === JSON.stringify(DEFAULT_PRICES);
  await saveSettings(uid, { trackTokens, showCost: fd.get("showCost") === "on", tokenPrices: same || !table.length ? null : table });
  log.info("token prices saved", { userId: uid, on: trackTokens, rows: table.length, custom: !same && table.length > 0 });
  if (trackTokens && !before.trackTokens) startBackfill(uid);
  revalidatePath("/", "layout");
  redirect("/settings?saved=1#prices");
}

/** Fill in token usage from the transcripts already stored, without holding up the page. */
function startBackfill(uid: string) {
  void (async () => {
    try {
      for (let i = 0; i < 50; i++) if (!(await backfillUsage(200, uid))) break;
    } catch (e) {
      log.warn("token backfill failed", { userId: uid, error: e instanceof Error ? e.message : String(e) });
    }
  })();
}

export async function resetPricesAction() {
  const uid = await guard();
  await saveSettings(uid, { tokenPrices: null });
  log.info("token prices reset", { userId: uid });
  revalidatePath("/", "layout");
  redirect("/settings?saved=1#prices");
}

// ---------- your Anthropic API key ----------
// The key is write-only from the browser: these actions accept it, check it, encrypt it
// and store it. Nothing ever sends it back; pages only see its last four characters.

export async function saveApiKeyAction(fd: FormData) {
  const uid = await guard();
  const k = str(fd, "apiKey").replace(/\s+/g, "");
  if (!looksLikeAnthropicKey(k)) {
    log.info("API key not saved: it doesn't look like an Anthropic key", { userId: uid });
    redirect("/settings?key=format#api-key");
  }
  const check = await checkAnthropicKey(k);
  if (check && !check.ok) {
    log.warn("API key not saved: Anthropic rejected it", { userId: uid, reason: check.error });
    redirect("/settings?key=rejected#api-key");
  }
  await saveUserApiKey(uid, k, check);
  log.info("API key saved", { userId: uid, checked: !!check });
  revalidatePath("/", "layout");
  redirect(`/settings?key=${check ? "saved" : "unchecked"}#api-key`);
}

export async function removeApiKeyAction() {
  const uid = await guard();
  await deleteUserApiKey(uid);
  log.info("API key removed", { userId: uid });
  revalidatePath("/", "layout");
  redirect("/settings?key=removed#api-key");
}

export async function checkApiKeyAction() {
  const uid = await guard();
  const r = await resolveApiKey(uid);
  if (!r || r.source !== "user") redirect("/settings#api-key");
  const check = await checkAnthropicKey(r.key);
  if (check) await recordKeyCheck(uid, check.ok ? null : check.error);
  log.info("API key checked", { userId: uid, result: !check ? "unreachable" : check.ok ? "ok" : "rejected" });
  revalidatePath("/settings");
  redirect(`/settings?key=${!check ? "unreachable" : check.ok ? "ok" : "rejected-stored"}#api-key`);
}

// ---------- tags ----------

export async function createTagAction(fd: FormData) {
  const uid = await guard();
  const name = str(fd, "name");
  if (name)
    await sql`insert into tags (user_id, name, color) values (${uid}, ${name.slice(0, 40)}, ${swatch(str(fd, "color"))})
      on conflict (user_id, name) do nothing`;
  revalidatePath("/projects");
}

export async function deleteTagAction(fd: FormData) {
  const uid = await guard();
  await sql`delete from tags where id = ${str(fd, "tagId")} and user_id = ${uid}`;
  revalidatePath("/projects");
}

// ---------- projects ----------

export async function createProjectAction(fd: FormData) {
  const uid = await guard();
  const name = str(fd, "name");
  if (!name) return;
  const [p] = await sql<{ id: string }[]>`insert into projects (user_id, name, color)
    values (${uid}, ${name.slice(0, 100)}, ${swatch(str(fd, "color"))}) returning id`;
  for (const t of await ownTags(uid, fd)) await sql`insert into project_tags (project_id, tag_id) values (${p.id}, ${t}) on conflict do nothing`;
  const sessionId = str(fd, "sessionId");
  if (sessionId) {
    await assignWithRule(uid, sessionId, p.id, (str(fd, "ruleKind") as "remote" | "path" | "none") || "none");
    revalidatePath("/", "layout");
    redirect(str(fd, "back") || "/unassigned");
  }
  revalidatePath("/projects");
  redirect(`/projects/${p.id}`);
}

export async function updateProjectAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "projectId");
  if (!(await ownsProject(uid, id))) return;
  const cutoffRaw = str(fd, "idleCutoffMinutes");
  const cutoff = cutoffRaw ? Math.round(Number(cutoffRaw)) : null;
  await sql`update projects set name = ${str(fd, "name").slice(0, 100) || "Untitled"}, color = ${swatch(str(fd, "color"))},
    idle_cutoff_minutes = ${cutoff && cutoff >= 1 && cutoff <= 480 ? cutoff : null}, notes = ${str(fd, "notes") || null},
    estimate_guidance = ${str(fd, "estimateGuidance").slice(0, 2000) || null}
    where id = ${id} and user_id = ${uid}`;
  await sql`delete from project_tags where project_id = ${id}`;
  for (const t of await ownTags(uid, fd)) await sql`insert into project_tags (project_id, tag_id) values (${id}, ${t}) on conflict do nothing`;
  revalidatePath("/", "layout");
  redirect(`/projects/${id}?saved=1`);
}

export async function archiveProjectAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "projectId");
  const restore = str(fd, "restore") === "1";
  await sql`update projects set archived_at = ${restore ? null : new Date()} where id = ${id} and user_id = ${uid}`;
  revalidatePath("/", "layout");
}

export async function deleteProjectAction(fd: FormData) {
  const uid = await guard();
  if (str(fd, "confirm") !== "delete") return;
  await sql`delete from projects where id = ${str(fd, "projectId")} and user_id = ${uid}`;
  await rematchSessions(uid, { onlyUnassigned: true });
  revalidatePath("/", "layout");
  redirect("/projects");
}

export async function addRuleAction(fd: FormData) {
  const uid = await guard();
  const projectId = str(fd, "projectId");
  if (!(await ownsProject(uid, projectId))) return;
  const kind = str(fd, "kind") === "path" ? "path" : "remote";
  const pattern = str(fd, "pattern");
  let machineId = str(fd, "machineId") || null;
  if (machineId) {
    const [own] = await sql`select 1 from machines where id = ${machineId} and user_id = ${uid}`;
    if (!own) machineId = null;
  }
  if (pattern) {
    await addRule(projectId, kind, pattern, kind === "path" ? machineId : null);
    await rematchSessions(uid, { onlyUnassigned: true });
  }
  revalidatePath("/", "layout");
}

export async function deleteRuleAction(fd: FormData) {
  const uid = await guard();
  await sql`delete from project_rules where id = ${str(fd, "ruleId")}
    and project_id in (select id from projects where user_id = ${uid})`;
  revalidatePath("/", "layout");
}

export async function rematchAllAction() {
  const uid = await guard();
  await rematchSessions(uid);
  log.info("sessions re-matched to projects", { userId: uid });
  revalidatePath("/", "layout");
}

// ---------- sessions ----------

export async function assignSessionAction(fd: FormData) {
  const uid = await guard();
  const sessionId = str(fd, "sessionId");
  const projectId = str(fd, "projectId");
  const kind = (str(fd, "ruleKind") as "remote" | "path" | "none") || "none";
  if (projectId === "__none") {
    await sql`update sessions set project_id = null, assignment = 'manual' where id = ${sessionId} and user_id = ${uid}`;
  } else if (projectId) {
    await assignWithRule(uid, sessionId, projectId, kind);
  }
  log.info("session assigned by hand", { userId: uid, sessionId, project_id: projectId === "__none" ? null : projectId, rule: kind });
  revalidatePath("/", "layout");
}

export async function toggleExcludeAction(fd: FormData) {
  const uid = await guard();
  await sql`update sessions set excluded = not excluded where id = ${str(fd, "sessionId")} and user_id = ${uid}`;
  revalidatePath("/", "layout");
}

export async function editEstimateAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  if (!(await ownsSession(uid, id))) return;
  const h = Number(str(fd, "hours"));
  if (!Number.isFinite(h) || h < 0 || h > 1000) return;
  const note = str(fd, "note");
  await sql`insert into estimates (session_id, status, source, hours, edited, original_hours, rationale, updated_at)
    values (${id}, 'done', 'manual', ${h}, true, null, ${note || null}, now())
    on conflict (session_id) do update set
      original_hours = case when estimates.edited then estimates.original_hours else estimates.hours end,
      hours = excluded.hours, edited = true, status = 'done',
      rationale = case when ${note} <> '' then ${note} else estimates.rationale end,
      updated_at = now()`;
  revalidatePath("/", "layout");
}

export async function revertEstimateAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  if (!(await ownsSession(uid, id))) return;
  await sql`update estimates set hours = coalesce(original_hours, hours), edited = false, original_hours = null, updated_at = now()
    where session_id = ${id} and original_hours is not null`;
  revalidatePath("/", "layout");
}

export async function reestimateAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  if (!(await ownsSession(uid, id))) return;
  const settings = await getSettings(uid);
  await sql`update estimates set edited = false where session_id = ${id}`;
  log.info("re-estimate requested", { userId: uid, sessionId: id, mode: settings.estimateMode });
  if (settings.estimateMode === "server") {
    await markEstimate(id, "pending", "server");
    queueServerEstimate(id);
  } else if (settings.estimateMode === "local") {
    await markEstimate(id, "pending", "local");
  }
  await maybeQueueEstimate(id).catch(() => {});
  revalidatePath(`/sessions/${id}`);
}

export async function generateTitleAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  if (!(await ownsSession(uid, id))) return;
  log.info("new title requested", { userId: uid, sessionId: id });
  await maybeQueueTitle(id, { force: true });
  revalidatePath(`/sessions/${id}`);
}

/** A title typed by the user. Automatic titles never replace it; "Generate title" still can. */
export async function renameSessionAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  const title = str(fd, "title").replace(/\s+/g, " ").slice(0, 200);
  if (!title || !(await ownsSession(uid, id))) return;
  await sql`update sessions set title = ${title}, title_source = 'manual', title_status = null, title_error = null, title_updated_at = now()
    where id = ${id} and user_id = ${uid}`;
  revalidatePath("/", "layout");
}

// ---------- report presets ----------

export async function savePresetAction(fd: FormData) {
  const uid = await guard();
  const name = str(fd, "name");
  const query = str(fd, "query");
  if (!name) return;
  await sql`insert into report_presets (user_id, name, config) values (${uid}, ${name.slice(0, 80)}, ${sql.json({ query })})
    on conflict (user_id, name) do update set config = excluded.config`;
  revalidatePath("/reports");
}

export async function deletePresetAction(fd: FormData) {
  const uid = await guard();
  await sql`delete from report_presets where id = ${str(fd, "presetId")} and user_id = ${uid}`;
  revalidatePath("/reports");
}

// ---------- page intros ----------

export async function dismissIntroAction(page: string) {
  const uid = await guard();
  if (!(HELP_PAGES as string[]).includes(page)) return;
  const { introsSeen } = await getSettings(uid);
  if (!introsSeen.includes(page)) await saveSettings(uid, { introsSeen: [...introsSeen, page] });
}

export async function resetIntrosAction() {
  const uid = await guard();
  await saveSettings(uid, { introsSeen: [] });
  revalidatePath("/", "layout");
}

// ---------- related links ----------

export async function addLinkAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "sessionId");
  if (!(await ownsSession(uid, id))) return;
  const c = classifyUrl(str(fd, "url"));
  if (!c) return;
  const kind = (LINK_KINDS as string[]).includes(str(fd, "kind")) ? str(fd, "kind") : c.kind;
  const note = str(fd, "note").slice(0, 300) || null;
  const title = str(fd, "title").slice(0, 200) || null;
  await sql`insert into session_links (session_id, ref, url, label, kind, how, origin, title, note)
    values (${id}, ${c.url}, ${c.url}, ${c.label.slice(0, 200)}, ${kind}, 'added', 'manual', ${title}, ${note})
    on conflict (session_id, ref) do update set origin = 'manual', how = 'added', kind = excluded.kind, dismissed = false, noise = false,
      title = coalesce(excluded.title, session_links.title), note = coalesce(excluded.note, session_links.note)`;
  revalidatePath(`/sessions/${id}`);
}

/** Hide a link (dismiss=1) or show it again (dismiss=0, which also brings back one hidden as noise). */
export async function toggleLinkAction(fd: FormData) {
  const uid = await guard();
  const linkId = str(fd, "linkId");
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) return;
  const dismiss = str(fd, "dismiss") === "1";
  const [r] = await sql<{ session_id: string }[]>`
    update session_links l set dismissed = ${dismiss}, noise = case when ${dismiss} then l.noise else false end
    from sessions s where l.id = ${linkId} and s.id = l.session_id and s.user_id = ${uid} returning l.session_id`;
  if (r) revalidatePath(`/sessions/${r.session_id}`);
}

export async function addIssuePatternAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "projectId");
  if (!(await ownsProject(uid, id))) return;
  const url = str(fd, "url");
  if (!validPattern(url)) redirect(`/projects/${id}?pattern=invalid#issue-links`);
  const [p] = await sql<{ issue_patterns: unknown }[]>`select issue_patterns from projects where id = ${id} and user_id = ${uid}`;
  const list = parsePatterns(p?.issue_patterns).filter((x) => x.url !== url);
  list.push({ url, prefixes: parsePrefixes(str(fd, "prefixes")) });
  await sql`update projects set issue_patterns = ${sql.json(list.slice(0, 20))} where id = ${id} and user_id = ${uid}`;
  revalidatePath("/", "layout");
  redirect(`/projects/${id}?saved=1#issue-links`);
}

export async function deleteIssuePatternAction(fd: FormData) {
  const uid = await guard();
  const id = str(fd, "projectId");
  if (!(await ownsProject(uid, id))) return;
  const i = Number(str(fd, "index"));
  const [p] = await sql<{ issue_patterns: unknown }[]>`select issue_patterns from projects where id = ${id} and user_id = ${uid}`;
  const list = parsePatterns(p?.issue_patterns).filter((_, j) => j !== i);
  await sql`update projects set issue_patterns = ${sql.json(list)} where id = ${id} and user_id = ${uid}`;
  revalidatePath("/", "layout");
}
