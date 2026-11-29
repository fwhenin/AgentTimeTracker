import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { IngestBody, hookConfig, ingestEvents, recordHookVersion } from "@/lib/ingest";
import { hookVersionFrom } from "@/lib/hook-version";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return withKey(req, async (m) => {
    const parsed = IngestBody.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "bad payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
    const version = hookVersionFrom(req.headers);
    await recordHookVersion(m.machineId, version);
    const res = await ingestEvents(m.machineId, m.userId, parsed.data.events);
    return NextResponse.json({ ok: true, ...res, config: await hookConfig(m.machineId, m.userId, version) });
  });
}
