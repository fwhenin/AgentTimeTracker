import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { ESTIMATE_JSON_SCHEMA, buildEstimatePrompt, markEstimate } from "@/lib/estimate";
import { sessionForKey } from "@/lib/ingest";

export const dynamic = "force-dynamic";

/** Local mode: the machine fetches the prompt, runs it through Claude Code, and posts the result back. */
export async function GET(req: Request) {
  return withKey(req, async (m) => {
    const key = new URL(req.url).searchParams.get("session_id");
    addLogContext({ claudeSession: key });
    const id = key ? await sessionForKey(m.machineId, key) : null;
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    const prompt = await buildEstimatePrompt(id);
    if (!prompt) return NextResponse.json({ error: "no transcript" }, { status: 409 });
    log.info("estimate started on the computer", { source: "local" });
    await markEstimate(id, "running", "local");
    return NextResponse.json({ ...prompt, schema: ESTIMATE_JSON_SCHEMA });
  });
}
