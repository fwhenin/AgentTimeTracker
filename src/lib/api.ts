import { NextResponse } from "next/server";
import { authenticateKey, type KeyMachine } from "./keys";
import { addLogContext, errorInfo, log, newRequestId, withLogContext } from "./log";

/** Ingest routes: check the machine key, and log the request with who sent it and how it went. */
export async function withKey(req: Request, fn: (m: KeyMachine) => Promise<Response>) {
  const route = new URL(req.url).pathname;
  return withLogContext({ requestId: newRequestId(), route }, async () => {
    const started = Date.now();
    try {
      const m = await authenticateKey(req);
      if (!m) {
        log.warn("rejected a request with an invalid or revoked key", { method: req.method, status: 401 });
        return NextResponse.json({ error: "invalid or revoked key" }, { status: 401 });
      }
      addLogContext({ userId: m.userId, machineId: m.machineId, machineName: m.machineName });
      const res = await fn(m);
      const fields = { method: req.method, status: res.status, ms: Date.now() - started };
      if (res.status >= 400) {
        const why = await res.clone().json().then((b: { error?: unknown }) => b?.error, () => undefined);
        log.warn("ingest request failed", { ...fields, reason: typeof why === "string" ? why : undefined });
      } else log.debug("ingest request", fields);
      return res;
    } catch (e) {
      log.error("ingest request crashed", { method: req.method, status: 500, ms: Date.now() - started, error: errorInfo(e) });
      return NextResponse.json({ error: "server error" }, { status: 500 });
    }
  });
}
