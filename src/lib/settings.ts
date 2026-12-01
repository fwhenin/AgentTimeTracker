import { sql } from "./db";
import { ensureMigrated } from "./migrate";
import { DEFAULT_PRICES, type PriceRow } from "./usage";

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
  /** Pages whose intro panel the user has dismissed. */
  introsSeen: string[];
  /** Record and show token usage. Off by default; while off, no counts are stored or shown. */
  trackTokens: boolean;
  /** Your own API price table for the cost estimate; null uses the built-in list prices. */
  tokenPrices: PriceRow[] | null;
  /** Show what the tokens would cost on the API next to the counts. */
  showCost: boolean;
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
  introsSeen: [],
  trackTokens: false,
  tokenPrices: null,
  showCost: true,
};

/** The price table the cost estimate uses. */
export function priceTable(s: Pick<AppSettings, "tokenPrices">): PriceRow[] {
  return s.tokenPrices?.length ? s.tokenPrices : DEFAULT_PRICES;
}

export async function getSettings(userId: string | null): Promise<AppSettings> {
  await ensureMigrated();
  if (!userId) return { ...DEFAULT_SETTINGS };
  const rows = await sql<{ key: string; value: unknown }[]>`select key, value from settings where user_id = ${userId}`;
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in s) s[r.key] = r.value;
  return s as AppSettings;
}

export async function saveSettings(userId: string, patch: Partial<AppSettings>) {
  await ensureMigrated();
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    // null means "back to the default"
    if (value === null) {
      await sql`delete from settings where user_id = ${userId} and key = ${key}`;
      continue;
    }
    await sql`insert into settings (user_id, key, value) values (${userId}, ${key}, ${sql.json(value as never)})
      on conflict (user_id, key) do update set value = excluded.value`;
  }
}

export function appUrl(): string {
  return (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
}

/** Settings of whoever owns a session (estimates and sweeps run outside a signed-in request). */
export async function sessionOwnerSettings(sessionId: string): Promise<AppSettings> {
  return getSettings(await sessionOwner(sessionId));
}

export async function sessionOwner(sessionId: string): Promise<string | null> {
  const [row] = await sql<{ user_id: string | null }[]>`select user_id from sessions where id = ${sessionId}`;
  return row?.user_id ?? null;
}
