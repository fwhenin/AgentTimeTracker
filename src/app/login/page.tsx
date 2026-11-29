import { redirect } from "next/navigation";
import { BrandMark } from "@/components/icons";
import { currentUser, oidcConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  not_configured: "Sign-in is not set up yet. Set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET, then restart.",
  not_allowed: "That account is not on the allowed list (ALLOWED_EMAILS).",
  expired: "The sign-in took too long. Please try again.",
  callback: "The identity provider sent back something unexpected. Check the server logs.",
};

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  if (await currentUser()) redirect(sp.next || "/");
  const configured = oidcConfigured();
  const err = sp.error ? ERRORS[sp.error] ?? "Sign-in failed." : !configured ? ERRORS.not_configured : null;
  return (
    <div className="login">
      <div className="card stack">
        <BrandMark width={44} height={44} />
        <div>
          <h1>Agent Time Tracker</h1>
          <p className="lede">How long your agents ran, how long you were at the desk, and what the work would have cost a developer.</p>
        </div>
        {err && <div className="callout red small">{err}</div>}
        <a className="btn primary" href={`/api/auth/login${sp.next ? `?next=${encodeURIComponent(sp.next)}` : ""}`} aria-disabled={!configured}>
          Sign in with {process.env.OIDC_PROVIDER_NAME || "single sign-on"}
        </a>
      </div>
    </div>
  );
}
