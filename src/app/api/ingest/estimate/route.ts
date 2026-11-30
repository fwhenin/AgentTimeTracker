import { NextResponse } from "next/server";
import { z } from "zod";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { markEstimate, parseLocalEstimate, saveEstimate } from "@/lib/estimate";
import { sessionForKey } from "@/lib/ingest";

export const dynamic = "force-dynamic";

const Body = z.object({
  session_id: z.string(),
  result: z.unknown().optional(),
  error: z.string().max(4000).optional(),
  model: z.string().max(200).nullish(),
});

export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload" }, { status: 400 });
    addLogContext({ claudeSession: parsed.data.session_id });
    const id = await sessionForKey(m.machineId, parsed.data.session_id);
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    if (parsed.data.error) {
      log.warn("estimate failed on the computer", { source: "local", reason: parsed.data.error });
      await markEstimate(id, "error", "local", parsed.data.error);
      return NextResponse.json({ ok: true });
    }
    try {
      const est = parseLocalEstimate(parsed.data.result);
      await saveEstimate(id, est, "local", parsed.data.model ?? "claude-code");
      log.info("estimate saved", { source: "local", model: parsed.data.model ?? "claude-code", hours: est.hours });
      return NextResponse.json({ ok: true });
    } catch (e) {
      log.warn("could not read the estimate sent by the computer", { source: "local", error: e });
      await markEstimate(id, "error", "local", `Could not read the estimate: ${e instanceof Error ? e.message : e}`);
      return NextResponse.json({ error: "unparseable estimate" }, { status: 422 });
    }
  });
}
