import type postgres from "postgres";
import { z } from "zod";
import { sql } from "./db";
import { maybeQueueEstimate } from "./estimate";
import { HookEvent, ingestEvents } from "./ingest";
import { maybeQueueTitle } from "./title";

/**
 * History import: a past session rebuilt from a Claude Code transcript on the
 * machine. Safe to repeat. A session that already exists for this machine
 * (tracked live by the hook, or imported before) is never touched again, and
 * the check and the insert happen in one transaction, so two imports running
 * at once can't both create it.
 */

export const ImportBody = z.object({
  session_id: z.string().min(1).max(200),
  events: z.array(HookEvent).min(1).max(100_000),
});

export type ImportResult = { status: "created" | "exists"; needsTranscript: boolean };

export async function importSession(machineId: string, userId: string | null, key: string, events: HookEvent[]): Promise<ImportResult> {
  const own = events.filter((e) => e.session_id === key && !Number.isNaN(new Date(e.ts).getTime()));
  if (!own.length) throw new Error("no usable events");
  const first = new Date(own.map((e) => e.ts).sort()[0]);

  const createdId = await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql;
    const [row] = await db<{ id: string }[]>`
      insert into sessions (user_id, machine_id, session_key, started_at, last_event_at)
      values (${userId}, ${machineId}, ${key}, ${first}, ${first})
      on conflict (machine_id, session_key) do nothing returning id`;
    if (!row) return null;
    await ingestEvents(machineId, userId, own, { db, queueEstimates: false });
    return row.id;
  });

  const [s] = await sql<{ id: string; has_transcript: boolean }[]>`
    select s.id, t.session_id is not null as has_transcript
    from sessions s left join transcripts t on t.session_id = s.id
    where s.machine_id = ${machineId} and s.session_key = ${key}`;
  if (createdId) {
    await maybeQueueTitle(createdId);
    await maybeQueueEstimate(createdId);
  }
  return { status: createdId ? "created" : "exists", needsTranscript: !s?.has_transcript };
}
