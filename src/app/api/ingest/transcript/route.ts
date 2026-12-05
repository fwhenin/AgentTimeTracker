import zlib from "node:zlib";
import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { sql } from "@/lib/db";
import { maybeQueueEstimate } from "@/lib/estimate";
import { sessionForKey } from "@/lib/ingest";
import { maybeQueueTitle } from "@/lib/title";
import { parseStoredTranscript } from "@/lib/usage";
import { refreshTranscriptLinks } from "@/lib/session-links";

export const dynamic = "force-dynamic";

const MAX = 64 * 1024 * 1024;

/** Body: the session's JSONL transcript, gzip-compressed. */
export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const key = new URL(req.url).searchParams.get("session_id");
    addLogContext({ claudeSession: key });
    if (!key) return NextResponse.json({ error: "session_id required" }, { status: 400 });
    const id = await sessionForKey(m.machineId, key);
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > MAX) return NextResponse.json({ error: "too large" }, { status: 413 });
    try {
      zlib.gunzipSync(buf.subarray(0, Math.min(buf.length, 1 << 20)), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    } catch {
      return NextResponse.json({ error: "body must be gzip" }, { status: 400 });
    }
    await sql`insert into transcripts (session_id, content, bytes) values (${id}, ${buf}, ${buf.length})
      on conflict (session_id) do update set content = excluded.content, bytes = excluded.bytes, uploaded_at = now()`;
    log.info("transcript uploaded", { transcript_bytes: buf.length });
    await parseStoredTranscript(id);
    // before the estimate, whose prompt lists them
    await refreshTranscriptLinks(id);
    await maybeQueueTitle(id);
    await maybeQueueEstimate(id);
    return NextResponse.json({ ok: true });
  });
}
