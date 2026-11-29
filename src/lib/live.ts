import { sql } from "./db";

/**
 * Live updates. Database triggers (migrations/003_live.sql) NOTIFY on channel
 * att_live whenever a user's data changes. One LISTEN connection per server
 * process fans those out to the open event streams of that user only.
 */

export type LiveChange = { tables: string[]; sessions: string[] };
type Listener = (c: LiveChange) => void;

type Hub = {
  byUser: Map<string, Set<Listener>>;
  listening: Promise<unknown> | null;
};

declare global {
  // eslint-disable-next-line no-var
  var __attLive: Hub | undefined;
}

function hub(): Hub {
  if (!globalThis.__attLive) globalThis.__attLive = { byUser: new Map(), listening: null };
  return globalThis.__attLive;
}

export function parseNotification(payload: string): { u: string; t: string; s: string | null } | null {
  try {
    const v = JSON.parse(payload) as { u?: unknown; t?: unknown; s?: unknown };
    if (typeof v.u !== "string" || typeof v.t !== "string") return null;
    return { u: v.u, t: v.t, s: typeof v.s === "string" ? v.s : null };
  } catch {
    return null;
  }
}

function dispatch(payload: string) {
  const n = parseNotification(payload);
  if (!n) return;
  const set = hub().byUser.get(n.u);
  if (!set) return;
  const change = { tables: [n.t], sessions: n.s ? [n.s] : [] };
  for (const fn of set) fn(change);
}

function ensureListening() {
  const h = hub();
  if (!h.listening) {
    h.listening = sql.listen("att_live", dispatch).catch((e) => {
      h.listening = null;
      throw e;
    });
  }
  return h.listening;
}

/**
 * Subscribe to one user's changes. Bursts (a hook sends several events at once)
 * are merged into one callback per `windowMs`. Returns an unsubscribe function.
 */
export async function subscribe(userId: string, fn: Listener, windowMs = 400): Promise<() => void> {
  await ensureListening();
  let pending: { tables: Set<string>; sessions: Set<string> } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    const c = { tables: [...pending.tables], sessions: [...pending.sessions] };
    pending = null;
    fn(c);
  };
  const onChange: Listener = (c) => {
    pending ??= { tables: new Set(), sessions: new Set() };
    for (const t of c.tables) pending.tables.add(t);
    for (const s of c.sessions) pending.sessions.add(s);
    timer ??= setTimeout(flush, windowMs);
  };
  const h = hub();
  const set = h.byUser.get(userId) ?? new Set();
  set.add(onChange);
  h.byUser.set(userId, set);
  return () => {
    if (timer) clearTimeout(timer);
    set.delete(onChange);
    if (!set.size) h.byUser.delete(userId);
  };
}

export function listenerCount(userId?: string) {
  const h = hub();
  if (userId) return h.byUser.get(userId)?.size ?? 0;
  let n = 0;
  for (const s of h.byUser.values()) n += s.size;
  return n;
}
