import { NextResponse } from "next/server";
import { z } from "zod";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { sessionForKey } from "@/lib/ingest";
import { markTitle, parseLocalTitle, saveTitle } from "@/lib/title";

export const dynamic = "force-dynamic";

const Body = z.object({ session_id: z.string(), result: z.unknown().optional(), error: z.string().max(4000).optional() });

export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload" }, { status: 400 });
    addLogContext({ claudeSession: parsed.data.session_id });
    const id = await sessionForKey(m.machineId, parsed.data.session_id);
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    if (parsed.data.error) {
      log.warn("title failed on the computer", { source: "local", reason: parsed.data.error });
      await markTitle(id, "error", parsed.data.error);
      return NextResponse.json({ ok: true });
    }
    try {
      await saveTitle(id, parseLocalTitle(parsed.data.result));
      log.info("title saved", { source: "local" });
      return NextResponse.json({ ok: true });
    } catch (e) {
      log.warn("could not read the title sent by the computer", { source: "local", error: e });
      await markTitle(id, "error", `Could not read the title: ${e instanceof Error ? e.message : e}`);
      return NextResponse.json({ error: "unparseable title" }, { status: 422 });
    }
  });
}
