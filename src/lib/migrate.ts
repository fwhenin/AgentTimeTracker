import fs from "node:fs";
import path from "node:path";
import { sql } from "./db";
import { log } from "./log";

let done: Promise<void> | null = null;

export function ensureMigrated(): Promise<void> {
  if (!done) done = runMigrations().catch((e) => { done = null; throw e; });
  return done;
}

/** Apply any migrations not yet applied. `ensureMigrated` runs this once per process. */
export async function runMigrations() {
  const dir = path.join(process.cwd(), "migrations");
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (applied.has(f)) continue;
    const body = fs.readFileSync(path.join(dir, f), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into schema_migrations (name) values (${f})`;
    });
    log.info("database migration applied", { migration: f });
  }
}
