import { NextResponse } from "next/server";
import { withKey } from "@/lib/api";
import { hookConfig } from "@/lib/ingest";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return withKey(req, async (m) => NextResponse.json({ ok: true, machine: m.machineName, config: await hookConfig(m.machineId, m.userId) }));
}
