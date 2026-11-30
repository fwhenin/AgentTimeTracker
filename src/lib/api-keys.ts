import Anthropic from "@anthropic-ai/sdk";
import { sql } from "./db";
import { ensureMigrated } from "./migrate";
import { decryptSecret, encryptSecret, keyHint } from "./secrets";
import { log } from "./log";

/**
 * Which Anthropic key a user's server-side estimates and titles use.
 *
 * 1. The user's own key, saved in Settings (encrypted at rest, never sent back to the browser).
 * 2. Otherwise the app's ANTHROPIC_API_KEY, if the operator shares it with this user:
 *    ANTHROPIC_SHARED_KEY_USERS unset or "*" shares it with everyone (how the app worked
 *    before per-user keys), a comma-separated list of emails limits it to those people,
 *    and "none" turns sharing off.
 */

export type KeySource = "user" | "shared";
export type KeyStatus = {
  source: KeySource | null;
  /** Last four characters of the user's own key. */
  hint: string | null;
  updatedAt: Date | null;
  checkedAt: Date | null;
  checkError: string | null;
  /** Whether the app's key would cover this user if they had none of their own. */
  sharedAvailable: boolean;
};

export function sharedKeyAllowed(email: string | null | undefined): boolean {
  if (!process.env.ANTHROPIC_API_KEY) return false;
  const rule = (process.env.ANTHROPIC_SHARED_KEY_USERS ?? "*").trim().toLowerCase();
  if (rule === "" || rule === "*") return true;
  if (rule === "none") return false;
  const e = (email ?? "").trim().toLowerCase();
  return !!e && rule.split(",").map((s) => s.trim()).includes(e);
}

type Row = { ciphertext: string; hint: string; updated_at: Date; checked_at: Date | null; check_error: string | null; email: string | null };

async function load(userId: string) {
  await ensureMigrated();
  const [u] = await sql<{ email: string | null }[]>`select email from users where id = ${userId}`;
  const [k] = await sql<Row[]>`select ciphertext, hint, updated_at, checked_at, check_error from user_api_keys where user_id = ${userId}`;
  return { email: u?.email ?? null, key: k ?? null };
}

export async function keyStatus(userId: string | null): Promise<KeyStatus> {
  if (!userId) return { source: null, hint: null, updatedAt: null, checkedAt: null, checkError: null, sharedAvailable: false };
  const { email, key } = await load(userId);
  const shared = sharedKeyAllowed(email);
  return {
    source: key ? "user" : shared ? "shared" : null,
    hint: key?.hint ?? null,
    updatedAt: key?.updated_at ?? null,
    checkedAt: key?.checked_at ?? null,
    checkError: key?.check_error ?? null,
    sharedAvailable: shared,
  };
}

/** The plaintext key for a user's server-side calls, or null. Server-only; never pass it to a page. */
export async function resolveApiKey(userId: string | null): Promise<{ key: string; source: KeySource } | null> {
  if (!userId) return null;
  const { email, key } = await load(userId);
  if (key) return { key: decryptSecret(key.ciphertext, userId), source: "user" };
  if (sharedKeyAllowed(email)) return { key: process.env.ANTHROPIC_API_KEY as string, source: "shared" };
  return null;
}

export async function anthropicFor(userId: string | null): Promise<Anthropic> {
  const r = await resolveApiKey(userId);
  if (!r) {
    log.warn("no Anthropic API key for this user", { userId });
    throw new Error("No Anthropic API key: add yours in Settings, or switch estimates to run on your computer");
  }
  log.debug("using an Anthropic API key", { userId, key_source: r.source });
  return new Anthropic({ apiKey: r.key });
}

export function looksLikeAnthropicKey(k: string) {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k);
}

export async function saveUserApiKey(userId: string, plain: string, check: { ok: boolean; error?: string | null } | null) {
  await ensureMigrated();
  const ct = encryptSecret(plain, userId);
  await sql`insert into user_api_keys (user_id, ciphertext, hint, checked_at, check_error)
    values (${userId}, ${ct}, ${keyHint(plain)}, ${check ? new Date() : null}, ${check && !check.ok ? (check.error ?? "failed") : null})
    on conflict (user_id) do update set ciphertext = excluded.ciphertext, hint = excluded.hint, updated_at = now(),
      checked_at = excluded.checked_at, check_error = excluded.check_error`;
}

export async function deleteUserApiKey(userId: string) {
  await ensureMigrated();
  await sql`delete from user_api_keys where user_id = ${userId}`;
}

export async function recordKeyCheck(userId: string, error: string | null) {
  await sql`update user_api_keys set checked_at = now(), check_error = ${error} where user_id = ${userId}`;
}

/**
 * Ask the API whether a key works, with a call that costs nothing (list one model).
 * Returns ok, a definite rejection, or null when the API couldn't be reached.
 */
export async function checkAnthropicKey(k: string): Promise<{ ok: boolean; error: string | null } | null> {
  try {
    await new Anthropic({ apiKey: k, maxRetries: 0, timeout: 10_000 }).models.list({ limit: 1 });
    return { ok: true, error: null };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, error: "Anthropic rejected this key" };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, error: "This key isn't allowed to use the API" };
    return null;
  }
}
