export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.DATABASE_URL) return;
  const { ensureMigrated } = await import("./lib/migrate");
  const { sweepStaleSessions } = await import("./lib/ingest");
  try {
    await ensureMigrated();
  } catch (e) {
    console.error("[startup] migration failed", e);
  }
  const tick = () => sweepStaleSessions().catch((e) => console.error("[sweep]", e));
  setTimeout(tick, 10_000);
  setInterval(tick, 5 * 60_000).unref?.();
}
