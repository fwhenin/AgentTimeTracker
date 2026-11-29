"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { markEstimate, maybeQueueEstimate, queueServerEstimate } from "@/lib/estimate";
import { SWATCHES } from "@/lib/format";
import { createKey } from "@/lib/keys";
import { ensureMigrated } from "@/lib/migrate";
import { addRule, assignWithRule, rematchSessions } from "@/lib/projects";
import { getSettings, saveSettings, type EstimateMode } from "@/lib/settings";

async function guard() {
  await requireUser();
  await ensureMigrated();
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
  await guard();
  const name = str(fd, "name");
  if (!name) return { error: "Give the machine a name, like “Work laptop”." };
  const [m] = await sql<{ id: string }[]>`insert into machines (name) values (${name.slice(0, 100)}) returning id`;
  const key = await createKey(m.id);
  revalidatePath("/settings");
  return { key, machine: name };
}

export async function newKeyAction(_prev: KeyState, fd: FormData): Promise<KeyState> {
  await guard();
  const id = str(fd, "machineId");
  const [m] = await sql<{ name: string }[]>`select name from machines where id = ${id}`;
  if (!m) return { error: "Machine not found" };
  await sql`update api_keys set revoked_at = now() where machine_id = ${id} and revoked_at is null`;
  const key = await createKey(id);
  revalidatePath("/settings");
  return { key, machine: m.name };
}

export async function revokeKeyAction(fd: FormData) {
  await guard();
  await sql`update api_keys set revoked_at = now() where id = ${str(fd, "keyId")}`;
  revalidatePath("/settings");
}

export async function renameMachineAction(fd: FormData) {
  await guard();
  const name = str(fd, "name");
  if (name) await sql`update machines set name = ${name.slice(0, 100)} where id = ${str(fd, "machineId")}`;
  revalidatePath("/settings");
}

export async function deleteMachineAction(fd: FormData) {
  await guard();
  if (str(fd, "confirm") !== "delete") return;
  await sql`delete from machines where id = ${str(fd, "machineId")}`;
  revalidatePath("/settings");
}

// ---------- settings ----------

export async function saveSettingsAction(fd: FormData) {
  await guard();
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
  await saveSettings({
    timezone: validTz,
    idleCutoffMinutes: Number.isFinite(cutoff) && cutoff >= 1 && cutoff <= 480 ? Math.round(cutoff) : undefined,
    staleAfterMinutes: Number.isFinite(stale) && stale >= 5 && stale <= 1440 ? Math.round(stale) : undefined,
    estimateMode: ["server", "local", "off"].includes(mode) ? mode : undefined,
    estimateModel: str(fd, "estimateModel") || undefined,
    localClaudeModel: str(fd, "localClaudeModel"),
    uploadTranscripts: fd.get("uploadTranscripts") === "on",
    estimateGuidance: str(fd, "estimateGuidance").slice(0, 2000),
  });
  revalidatePath("/", "layout");
  redirect("/settings?saved=1");
}

// ---------- tags ----------

export async function createTagAction(fd: FormData) {
  await guard();
  const name = str(fd, "name");
  if (name) await sql`insert into tags (name, color) values (${name.slice(0, 40)}, ${swatch(str(fd, "color"))}) on conflict (name) do nothing`;
  revalidatePath("/projects");
}

export async function deleteTagAction(fd: FormData) {
  await guard();
  await sql`delete from tags where id = ${str(fd, "tagId")}`;
  revalidatePath("/projects");
}

// ---------- projects ----------

export async function createProjectAction(fd: FormData) {
  await guard();
  const name = str(fd, "name");
  if (!name) return;
  const [p] = await sql<{ id: string }[]>`insert into projects (name, color) values (${name.slice(0, 100)}, ${swatch(str(fd, "color"))}) returning id`;
  for (const t of fd.getAll("tags").filter((v) => typeof v === "string" && v)) await sql`insert into project_tags (project_id, tag_id) values (${p.id}, ${String(t)}) on conflict do nothing`;
  const sessionId = str(fd, "sessionId");
  if (sessionId) {
    await assignWithRule(sessionId, p.id, (str(fd, "ruleKind") as "remote" | "path" | "none") || "none");
    revalidatePath("/", "layout");
    redirect(str(fd, "back") || "/unassigned");
  }
  revalidatePath("/projects");
  redirect(`/projects/${p.id}`);
}

export async function updateProjectAction(fd: FormData) {
  await guard();
  const id = str(fd, "projectId");
  const cutoffRaw = str(fd, "idleCutoffMinutes");
  const cutoff = cutoffRaw ? Math.round(Number(cutoffRaw)) : null;
  await sql`update projects set name = ${str(fd, "name").slice(0, 100) || "Untitled"}, color = ${swatch(str(fd, "color"))},
    idle_cutoff_minutes = ${cutoff && cutoff >= 1 && cutoff <= 480 ? cutoff : null}, notes = ${str(fd, "notes") || null}
    where id = ${id}`;
  await sql`delete from project_tags where project_id = ${id}`;
  for (const t of fd.getAll("tags").filter((v) => typeof v === "string" && v)) await sql`insert into project_tags (project_id, tag_id) values (${id}, ${String(t)}) on conflict do nothing`;
  revalidatePath("/", "layout");
  redirect(`/projects/${id}?saved=1`);
}

export async function archiveProjectAction(fd: FormData) {
  await guard();
  const id = str(fd, "projectId");
  const restore = str(fd, "restore") === "1";
  await sql`update projects set archived_at = ${restore ? null : new Date()} where id = ${id}`;
  revalidatePath("/", "layout");
}

export async function deleteProjectAction(fd: FormData) {
  await guard();
  if (str(fd, "confirm") !== "delete") return;
  await sql`delete from projects where id = ${str(fd, "projectId")}`;
  await rematchSessions({ onlyUnassigned: true });
  revalidatePath("/", "layout");
  redirect("/projects");
}

export async function addRuleAction(fd: FormData) {
  await guard();
  const projectId = str(fd, "projectId");
  const kind = str(fd, "kind") === "path" ? "path" : "remote";
  const pattern = str(fd, "pattern");
  const machineId = str(fd, "machineId") || null;
  if (pattern) {
    await addRule(projectId, kind, pattern, kind === "path" ? machineId : null);
    await rematchSessions({ onlyUnassigned: true });
  }
  revalidatePath("/", "layout");
}

export async function deleteRuleAction(fd: FormData) {
  await guard();
  await sql`delete from project_rules where id = ${str(fd, "ruleId")}`;
  revalidatePath("/", "layout");
}

export async function rematchAllAction() {
  await guard();
  await rematchSessions();
  revalidatePath("/", "layout");
}

// ---------- sessions ----------

export async function assignSessionAction(fd: FormData) {
  await guard();
  const sessionId = str(fd, "sessionId");
  const projectId = str(fd, "projectId");
  const kind = (str(fd, "ruleKind") as "remote" | "path" | "none") || "none";
  if (projectId === "__none") {
    await sql`update sessions set project_id = null, assignment = 'manual' where id = ${sessionId}`;
  } else if (projectId) {
    await assignWithRule(sessionId, projectId, kind);
  }
  revalidatePath("/", "layout");
}

export async function toggleExcludeAction(fd: FormData) {
  await guard();
  await sql`update sessions set excluded = not excluded where id = ${str(fd, "sessionId")}`;
  revalidatePath("/", "layout");
}

export async function editEstimateAction(fd: FormData) {
  await guard();
  const id = str(fd, "sessionId");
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
  await guard();
  const id = str(fd, "sessionId");
  await sql`update estimates set hours = coalesce(original_hours, hours), edited = false, original_hours = null, updated_at = now()
    where session_id = ${id} and original_hours is not null`;
  revalidatePath("/", "layout");
}

export async function reestimateAction(fd: FormData) {
  await guard();
  const id = str(fd, "sessionId");
  const settings = await getSettings();
  await sql`update estimates set edited = false where session_id = ${id}`;
  if (settings.estimateMode === "server") {
    await markEstimate(id, "pending", "server");
    queueServerEstimate(id);
  } else if (settings.estimateMode === "local") {
    await markEstimate(id, "pending", "local");
  }
  await maybeQueueEstimate(id).catch(() => {});
  revalidatePath(`/sessions/${id}`);
}

// ---------- report presets ----------

export async function savePresetAction(fd: FormData) {
  await guard();
  const name = str(fd, "name");
  const query = str(fd, "query");
  if (!name) return;
  await sql`insert into report_presets (name, config) values (${name.slice(0, 80)}, ${sql.json({ query })})
    on conflict (name) do update set config = excluded.config`;
  revalidatePath("/reports");
}

export async function deletePresetAction(fd: FormData) {
  await guard();
  await sql`delete from report_presets where id = ${str(fd, "presetId")}`;
  revalidatePath("/reports");
}
