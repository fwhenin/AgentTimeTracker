import zlib from "node:zlib";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { sql } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const [t] = await sql<{ content: Buffer; session_key: string }[]>`
    select t.content, s.session_key from transcripts t join sessions s on s.id = t.session_id where t.session_id = ${id} and s.user_id = ${me.uid}`;
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(zlib.gunzipSync(t.content)), {
    headers: {
      "content-type": "application/x-ndjson",
      "content-disposition": `attachment; filename="${t.session_key.replace(/[^\w.-]/g, "_")}.jsonl"`,
    },
  });
}
