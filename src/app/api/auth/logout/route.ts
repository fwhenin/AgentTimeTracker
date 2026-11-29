import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/session-token";
import { appUrl } from "@/lib/settings";

export async function POST() {
  const res = NextResponse.redirect(`${appUrl()}/login`, { status: 303 });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
