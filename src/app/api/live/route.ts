import { currentUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { subscribe } from "@/lib/live";
import { ensureMigrated } from "@/lib/migrate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEARTBEAT_MS = 15_000;

/**
 * Server-Sent Events: one `change` event whenever the signed-in user's data
 * changes, and a comment line every 15 s so proxies (Traefik included) keep
 * the connection open. Only this user's changes are ever sent.
 */
export async function GET(req: Request) {
  await ensureMigrated();
  const me = await currentUser();
  if (!me) return new Response("unauthorized", { status: 401 });
  const [exists] = await sql`select 1 from users where id = ${me.uid}`;
  if (!exists) return new Response("unauthorized", { status: 401 });

  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      let closed = false;
      const send = (s: string) => {
        if (closed) return;
        try {
          ctrl.enqueue(enc.encode(s));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = await subscribe(me.uid, (c) => send(`event: change\ndata: ${JSON.stringify(c)}\n\n`));
      const beat = setInterval(() => send(`: ping\n\n`), HEARTBEAT_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(beat);
        unsubscribe();
        try {
          ctrl.close();
        } catch {}
      };
      req.signal.addEventListener("abort", cleanup);
      // tell the browser to retry after 3 s if the connection drops
      send(`retry: 3000\nevent: ready\ndata: {}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
