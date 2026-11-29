import crypto from "node:crypto";
import { sql } from "./db";
import { ensureMigrated } from "./migrate";

export function hashKey(key: string) {
  return crypto.createHash("sha256").update(key).digest("hex");
}

/** Create a key for a machine. The plain key is returned once and never stored. */
export async function createKey(machineId: string): Promise<string> {
  const secret = crypto.randomBytes(24).toString("base64url");
  const key = `att_${secret}`;
  await sql`insert into api_keys (machine_id, prefix, hash) values (${machineId}, ${key.slice(0, 10)}, ${hashKey(key)})`;
  return key;
}

export type KeyMachine = { keyId: string; machineId: string; machineName: string; userId: string | null };

export async function authenticateKey(req: Request): Promise<KeyMachine | null> {
  await ensureMigrated();
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(att_[A-Za-z0-9_-]+)$/.exec(h.trim());
  if (!m) return null;
  const rows = await sql<{ id: string; machine_id: string; name: string; user_id: string | null }[]>`
    select k.id, k.machine_id, m.name, m.user_id from api_keys k join machines m on m.id = k.machine_id
    where k.hash = ${hashKey(m[1])} and k.revoked_at is null`;
  const row = rows[0];
  if (!row) return null;
  // cheap, fire-and-forget bookkeeping
  void sql`update api_keys set last_used_at = now() where id = ${row.id}`.catch(() => {});
  void sql`update machines set last_seen_at = now() where id = ${row.machine_id}`.catch(() => {});
  return { keyId: row.id, machineId: row.machine_id, machineName: row.name, userId: row.user_id };
}
