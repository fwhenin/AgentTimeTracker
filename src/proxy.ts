import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, authDisabled, verifySession } from "@/lib/session-token";

const PUBLIC = [/^\/login/, /^\/api\/auth\//, /^\/api\/ingest\//, /^\/api\/hook\//, /^\/api\/health/];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (authDisabled() || PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  const ok = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (ok) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + req.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // ingest and hook routes check their own key; skipping the proxy also avoids its 10 MB body cap on transcript uploads
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|fonts/|api/ingest/|api/hook/).*)"],
};
