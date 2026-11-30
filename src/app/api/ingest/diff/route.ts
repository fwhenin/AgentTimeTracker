import { NextResponse } from "next/server";
import { z } from "zod";
import { withKey } from "@/lib/api";
import { addLogContext, log } from "@/lib/log";
import { sql } from "@/lib/db";
import { sessionForKey } from "@/lib/ingest";

export const dynamic = "force-dynamic";

const Body = z.object({
  session_id: z.string(),
  diff: z.object({
    files_changed: z.number().int().nonnegative(),
    insertions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    commits: z.number().int().nonnegative().optional(),
    files: z.array(z.object({ path: z.string().max(1000), added: z.number(), removed: z.number() })).max(500).optional(),
  }),
});

export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload" }, { status: 400 });
    addLogContext({ claudeSession: parsed.data.session_id });
    const id = await sessionForKey(m.machineId, parsed.data.session_id);
    addLogContext({ sessionId: id });
    if (!id) return NextResponse.json({ error: "unknown session" }, { status: 404 });
    log.info("diff recorded", { files_changed: parsed.data.diff.files_changed, insertions: parsed.data.diff.insertions, deletions: parsed.data.diff.deletions });
    await sql`update sessions set diff_stats = ${sql.json(parsed.data.diff as never)} where id = ${id}`;
    return NextResponse.json({ ok: true });
  });
}
