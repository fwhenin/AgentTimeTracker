import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import * as oidc from "openid-client";
import { sql } from "./db";
import { ensureMigrated } from "./migrate";
import { appUrl } from "./settings";
import { SESSION_COOKIE, SESSION_DAYS, authDisabled, signSession, verifySession, type SessionClaims } from "./session-token";

export function oidcConfigured() {
  return !!(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID);
}

let configPromise: Promise<oidc.Configuration> | null = null;

export function oidcConfig(): Promise<oidc.Configuration> {
  if (!configPromise) {
    const issuer = new URL(process.env.OIDC_ISSUER as string);
    const allowHttp = process.env.OIDC_ALLOW_HTTP === "true";
    configPromise = oidc
      .discovery(
        issuer,
        process.env.OIDC_CLIENT_ID as string,
        process.env.OIDC_CLIENT_SECRET || undefined,
        process.env.OIDC_CLIENT_SECRET ? undefined : oidc.None(),
        allowHttp ? { execute: [oidc.allowInsecureRequests] } : undefined,
      )
      .catch((e) => {
        configPromise = null;
        throw e;
      });
  }
  return configPromise;
}

export function redirectUri() {
  return `${appUrl()}/api/auth/callback`;
}

export function emailAllowed(email: string | null | undefined) {
  const list = (process.env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0) return true;
  return !!email && list.includes(email.toLowerCase());
}

export async function upsertUser(sub: string, email: string | null, name: string | null) {
  await ensureMigrated();
  const rows = await sql<{ id: string }[]>`
    insert into users (sub, email, name, last_login_at) values (${sub}, ${email}, ${name}, now())
    on conflict (sub) do update set email = excluded.email, name = excluded.name, last_login_at = now()
    returning id`;
  await claimOrphans(rows[0].id);
  return rows[0].id;
}

/**
 * Data created before tenants existed (or before anyone signed in) has no owner.
 * The first user ever to sign in owns it; nobody else can see or claim it.
 */
export async function claimOrphans(uid: string) {
  const [first] = await sql<{ id: string }[]>`select id from users order by created_at, id limit 1`;
  if (!first || first.id !== uid) return;
  await sql.begin(async (tx) => {
    await tx`update machines set user_id = ${uid} where user_id is null`;
    await tx`update projects set user_id = ${uid} where user_id is null`;
    await tx`update tags set user_id = ${uid} where user_id is null`;
    await tx`update report_presets set user_id = ${uid} where user_id is null`;
    await tx`update sessions s set user_id = m.user_id from machines m where m.id = s.machine_id and s.user_id is null and m.user_id is not null`;
    await tx`update token_usage t set user_id = s.user_id from sessions s where s.id = t.session_id and t.user_id is null and s.user_id is not null`;
    await tx`insert into settings (user_id, key, value) select ${uid}, key, value from settings_unclaimed on conflict do nothing`;
    await tx`delete from settings_unclaimed`;
  });
}

let localUid: Promise<string> | null = null;
function localUser() {
  if (!localUid) localUid = upsertUser("local", null, "Local user").catch((e) => { localUid = null; throw e; });
  return localUid;
}

export async function setSessionCookie(claims: SessionClaims) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, await signSession(claims), {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https://"),
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function currentUser(): Promise<SessionClaims | null> {
  if (authDisabled()) return { uid: await localUser(), name: "Local user", email: null };
  const jar = await cookies();
  return verifySession(jar.get(SESSION_COOKIE)?.value);
}

/** The signed-in user, or a redirect to the login page. Every page and action scopes its data to `uid`. */
export async function requireUser(): Promise<SessionClaims> {
  const u = await currentUser();
  if (!u) redirect("/login");
  const [exists] = await sql`select 1 from users where id = ${u.uid}`;
  if (!exists) redirect("/login");
  return u;
}

export async function requireUid(): Promise<string> {
  return (await requireUser()).uid;
}
