import { NextResponse, type NextRequest } from "next/server";
import * as oidc from "openid-client";
import { oidcConfig, oidcConfigured, redirectUri } from "@/lib/auth";
import { appUrl } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!oidcConfigured()) return NextResponse.redirect(`${appUrl()}/login?error=not_configured`);
  const config = await oidcConfig();
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const next = req.nextUrl.searchParams.get("next") || "/";
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri(),
    scope: process.env.OIDC_SCOPES || "openid profile email",
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    state,
    nonce,
  });
  const res = NextResponse.redirect(url.href);
  res.cookies.set("att_oidc", JSON.stringify({ verifier, state, nonce, next: next.startsWith("/") ? next : "/" }), {
    httpOnly: true,
    sameSite: "lax",
    secure: appUrl().startsWith("https://"),
    path: "/api/auth",
    maxAge: 600,
  });
  return res;
}
