/**
 * The hook version this server ships (hook/hook.mjs, served at /api/hook/hook.mjs).
 * A test keeps the two in step: bump both together when the hook changes.
 */
export const LATEST_HOOK_VERSION = "0.2.0";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** The version a hook request says it is, from its header or user agent, or null when it doesn't say. */
export function hookVersionFrom(headers: Headers): string | null {
  const h = headers.get("x-att-hook-version")?.trim();
  if (h && SEMVER.test(h)) return h;
  const ua = /agent-time-tracker-hook\/(\d+\.\d+\.\d+)/.exec(headers.get("user-agent") || "");
  return ua ? ua[1] : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** A hook that reports no version counts as out of date. */
export function hookOutdated(version: string | null | undefined): boolean {
  return !version || !SEMVER.test(version) || compareVersions(version, LATEST_HOOK_VERSION) < 0;
}
