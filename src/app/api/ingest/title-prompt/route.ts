import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { sql } from "@/lib/db";
import { sessionForKey } from "@/lib/ingest";
import { TITLE_JSON_SCHEMA, buildTitlePrompt, markTitle } from "@/lib/title";

export const dynamic = "force-dynamic";

/** Local mode: the machine fetches the title prompt, runs it through Claude Code, and posts the title back. */
export async function GET(req: Request) {
  return withKey(req, async (m) => {
    const key = new URL(req.url).searchParams.get("session_id");
    addLogContext({ claudeSession: key });
    const id = key ? await sessionForKey(m.machineId, key) : null;
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    const [s] = await sql<{ title_source: string }[]>`select title_source from sessions where id = ${id}`;
    if (s?.title_source === "manual") return NextResponse.json({ error: "title set by hand" }, { status: 409 });
    const prompt = await buildTitlePrompt(id);
    if (!prompt) return NextResponse.json({ error: "no transcript" }, { status: 409 });
    log.info("title started on the computer", { source: "local" });
    await markTitle(id, "running");
    return NextResponse.json({ ...prompt, schema: TITLE_JSON_SCHEMA });
  });
}
