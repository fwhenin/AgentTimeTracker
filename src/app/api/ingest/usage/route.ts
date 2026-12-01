import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { sessionForKey } from "@/lib/ingest";
import { UsageBody, recordUsage, tracksTokens } from "@/lib/usage";

export const dynamic = "force-dynamic";

/** Token counts the hook read from a session's transcripts (no content, just numbers). Safe to send again. */
export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = UsageBody.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
    addLogContext({ claudeSession: parsed.data.session_id });
    const id = await sessionForKey(m.machineId, parsed.data.session_id);
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    // the owner hasn't turned token tracking on: accept and drop, so the hook doesn't retry
    if (!(await tracksTokens(m.userId))) return NextResponse.json({ ok: true, changed: 0, tracking: false });
    const changed = await recordUsage(
      id,
      m.userId,
      parsed.data.records.map((r) => ({ ...r, model: r.model ?? null, subagent: !!r.subagent })),
    );
    log.debug("token usage received", { replies: parsed.data.records.length, changed });
    return NextResponse.json({ ok: true, changed });
  });
}
