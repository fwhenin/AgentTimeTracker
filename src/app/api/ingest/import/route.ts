import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { ImportBody, importSession } from "@/lib/import";
import { hookConfig } from "@/lib/ingest";
import { addLogContext, log } from "@/lib/log";

export const dynamic = "force-dynamic";

/** One past session from the installer's --import. Sessions this machine already has are left alone. */
export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = ImportBody.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
    addLogContext({ claudeSession: parsed.data.session_id });
    const res = await importSession(m.machineId, m.userId, parsed.data.session_id, parsed.data.events);
    log.info("past session imported", { ...res, events: parsed.data.events.length });
    return NextResponse.json({ ok: true, ...res, config: await hookConfig(m.machineId, m.userId) });
  });
}
