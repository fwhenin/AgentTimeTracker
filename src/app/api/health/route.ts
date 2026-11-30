import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { ensureMigrated } from "@/lib/migrate";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureMigrated();
    await sql`select 1`;
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 503 });
  }
}
