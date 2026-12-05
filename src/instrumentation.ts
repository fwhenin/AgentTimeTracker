export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.DATABASE_URL) return;
  const { ensureMigrated } = await import("./lib/migrate");
  const { sweepStaleSessions } = await import("./lib/ingest");
  const { errorInfo, log, minLevel, newRequestId, withLogContext } = await import("./lib/log");
  const { pruneLogs, retentionDays, startLogStore } = await import("./lib/log-store");
  const { backfillUsage } = await import("./lib/usage");
  const { backfillLinks } = await import("./lib/session-links");
  try {
    await ensureMigrated();
    startLogStore();
  } catch (e) {
    log.error("database migration failed", { error: errorInfo(e) });
  }
  log.info("server started", { log_level: minLevel(), log_retention_days: retentionDays(), node: process.version });
  const tick = () =>
    withLogContext({ requestId: newRequestId(), route: "background sweep" }, async () => {
      try {
        const closed = await sweepStaleSessions();
        const pruned = retentionDays() > 0 ? await pruneLogs() : 0;
        // transcripts stored before token tracking existed, a batch per sweep
        const usage = await backfillUsage();
        // and before related links existed
        const links = await backfillLinks();
        log.debug("background sweep finished", { closed, pruned_log_lines: pruned, transcripts_read_for_usage: usage, transcripts_read_for_links: links });
      } catch (e) {
        log.error("background sweep failed", { error: errorInfo(e) });
      }
    });
  setTimeout(tick, 10_000);
  setInterval(tick, 5 * 60_000).unref?.();
}

/** Errors thrown while rendering a page or running a server action. */
export async function onRequestError(
  err: unknown,
  request: { path: string; method: string },
  context: { routerKind: string; routePath: string; routeType: string },
) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { errorInfo, log } = await import("./lib/log");
  // Redirects and notFound() are thrown on purpose; they aren't failures.
  const digest = (err as { digest?: unknown })?.digest;
  if (typeof digest === "string" && (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"))) return;
  log.error("page or action failed", {
    method: request.method,
    page: context.routePath,
    route_type: context.routeType,
    error: errorInfo(err),
    digest: typeof digest === "string" ? digest : undefined,
  });
}
