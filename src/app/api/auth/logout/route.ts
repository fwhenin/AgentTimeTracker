import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session-token";
import { appUrl } from "@/lib/settings";
import { log } from "@/lib/log";

export async function POST(req: NextRequest) {
  const who = await verifySession(req.cookies.get(SESSION_COOKIE)?.value).catch(() => null);
  log.info("signed out", { userId: who?.uid ?? null });
  const res = NextResponse.redirect(`${appUrl()}/login`, { status: 303 });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
