import { sql } from "./db";
import { ensureMigrated } from "./migrate";

export type EstimateMode = "server" | "local" | "off";

export type AppSettings = {
  timezone: string;
  idleCutoffMinutes: number;
  estimateMode: EstimateMode;
  estimateModel: string;
  localClaudeModel: string;
  uploadTranscripts: boolean;
  /** Minutes without events after which an open session is treated as finished. */
  staleAfterMinutes: number;
  /** Who the developer-equivalent estimate is for. */
  estimateGuidance: string;
};

export const DEFAULT_SETTINGS: AppSettings = {
  timezone: process.env.TZ || "America/New_York",
  idleCutoffMinutes: 15,
  estimateMode: process.env.ANTHROPIC_API_KEY ? "server" : "local",
  estimateModel: process.env.ESTIMATE_MODEL || "claude-opus-5-5",
  localClaudeModel: "",
  uploadTranscripts: true,
  staleAfterMinutes: 60,
  estimateGuidance: "",
};

export async function getSettings(): Promise<AppSettings> {
  await ensureMigrated();
  const rows = await sql<{ key: string; value: unknown }[]>`select key, value from settings`;
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in s) s[r.key] = r.value;
  return s as AppSettings;
}

export async function saveSettings(patch: Partial<AppSettings>) {
  await ensureMigrated();
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    await sql`insert into settings (key, value) values (${key}, ${sql.json(value as never)})
      on conflict (key) do update set value = excluded.value`;
  }
}

export function serverKeyConfigured() {
  return !!process.env.ANTHROPIC_API_KEY;
}

export function appUrl(): string {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
}
