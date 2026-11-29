import { NextResponse, type NextRequest } from "next/server";
import * as oidc from "openid-client";
import { emailAllowed, oidcConfig, setSessionCookie, upsertUser } from "@/lib/auth";
import { appUrl } from "@/lib/settings";
import { errorInfo, log } from "@/lib/log";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const raw = req.cookies.get("att_oidc")?.value;
  if (!raw) return NextResponse.redirect(`${appUrl()}/login?error=expired`);
  const flow = JSON.parse(raw) as { verifier: string; state: string; nonce: string; next: string };
  try {
    const config = await oidcConfig();
    // Use the public URL, not the internal one a reverse proxy forwards to.
    const current = new URL(`${appUrl()}${req.nextUrl.pathname}${req.nextUrl.search}`);
    const tokens = await oidc.authorizationCodeGrant(config, current, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error("no id_token claims");
    let email = (claims.email as string) ?? null;
    let name = (claims.name as string) ?? (claims.preferred_username as string) ?? null;
    if (!email && tokens.access_token) {
      try {
        const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
        email = (info.email as string) ?? null;
        name = name ?? (info.name as string) ?? null;
      } catch {
        /* userinfo is optional */
      }
    }
    if (!emailAllowed(email)) {
      log.warn("sign-in refused: email not on ALLOWED_EMAILS", { route: "sign-in" });
      return NextResponse.redirect(`${appUrl()}/login?error=not_allowed`);
    }
    const uid = await upsertUser(claims.sub, email, name);
    log.info("signed in", { userId: uid });
    await setSessionCookie({ uid, name, email });
    const res = NextResponse.redirect(`${appUrl()}${flow.next || "/"}`);
    res.cookies.delete({ name: "att_oidc", path: "/api/auth" });
    return res;
  } catch (e) {
    log.error("sign-in failed", { error: errorInfo(e) });
    return NextResponse.redirect(`${appUrl()}/login?error=callback`);
  }
}
