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
  return rows[0].id;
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
  if (authDisabled()) return { uid: "local", name: "Local user", email: null };
  const jar = await cookies();
  return verifySession(jar.get(SESSION_COOKIE)?.value);
}

/** For server actions: throw unless signed in (the proxy already guards pages). */
export async function requireUser(): Promise<SessionClaims> {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}
