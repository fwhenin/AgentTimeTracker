import { NextResponse } from "next/server";
import { authenticateKey, type KeyMachine } from "./keys";

export async function withKey(req: Request, fn: (m: KeyMachine) => Promise<Response>) {
  try {
    const m = await authenticateKey(req);
    if (!m) return NextResponse.json({ error: "invalid or revoked key" }, { status: 401 });
    return await fn(m);
  } catch (e) {
    console.error("[ingest]", e);
    return NextResponse.json({ error: "server error" }, { status: 500 });
  }
}
