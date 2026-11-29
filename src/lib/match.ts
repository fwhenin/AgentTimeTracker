/**
 * Map a session to a project: git remote rules first, then path rules.
 * Pure functions so the logic is easy to test.
 */

export type Rule = {
  id: string;
  projectId: string;
  kind: "remote" | "path";
  pattern: string;
  machineId: string | null;
};

export type SessionLocator = {
  machineId: string;
  cwd: string | null;
  gitRemoteNorm: string | null;
};

/**
 * Normalise a git remote URL so the same repository matches across machines
 * and protocols: "git@github.com:Stack/App.git", "https://u@github.com/stack/app"
 * and "ssh://git@github.com:22/stack/app.git" all become "github.com/stack/app".
 */
export function normalizeRemote(url: string | null | undefined): string | null {
  if (!url) return null;
  let s = url.trim();
  if (!s) return null;
  s = s.replace(/^[a-z+]+:\/\//i, ""); // protocol
  s = s.replace(/^[^@/]+@/, ""); // user@
  // scp-like "host:path" (but not "host:22/path")
  s = s.replace(/^([^/:]+):(?!\d+\/)/, "$1/");
  s = s.replace(/^([^/:]+):\d+\//, "$1/"); // port
  s = s.replace(/\.git\/?$/i, "").replace(/\/+$/, "");
  return s.toLowerCase();
}

/** Normalise a filesystem path for comparison across OSes. */
export function normalizePath(p: string | null | undefined): string | null {
  if (!p) return null;
  let s = p.trim().replace(/\\/g, "/");
  if (!s) return null;
  // Windows drive letters and paths are case-insensitive
  if (/^[a-z]:\//i.test(s)) s = s.toLowerCase();
  s = s.replace(/\/+/g, "/");
  if (s.length > 1) s = s.replace(/\/$/, "");
  return s;
}

function globToRegex(pattern: string): RegExp {
  const esc = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${esc}$`, "i");
}

export function remoteMatches(pattern: string, remoteNorm: string): boolean {
  const p = normalizeRemote(pattern.replace(/\*/g, "__STAR__"))?.replace(/__star__/g, "*");
  if (!p) return false;
  return p.includes("*") ? globToRegex(p).test(remoteNorm) : p === remoteNorm;
}

export function pathMatches(pattern: string, cwd: string): boolean {
  const p = normalizePath(pattern);
  const c = normalizePath(cwd);
  if (!p || !c) return false;
  const insensitive = /^[a-z]:\//i.test(p);
  const pp = insensitive ? p.toLowerCase() : p;
  const cc = insensitive ? c.toLowerCase() : c;
  return cc === pp || cc.startsWith(pp.endsWith("/") ? pp : pp + "/");
}

/** Pick the best rule for a session, or null. */
export function matchRule(rules: Rule[], s: SessionLocator): Rule | null {
  if (s.gitRemoteNorm) {
    const remote = rules
      .filter((r) => r.kind === "remote" && (!r.machineId || r.machineId === s.machineId))
      .filter((r) => remoteMatches(r.pattern, s.gitRemoteNorm as string))
      // exact patterns beat wildcards; longer patterns beat shorter ones
      .sort((a, b) => Number(a.pattern.includes("*")) - Number(b.pattern.includes("*")) || b.pattern.length - a.pattern.length);
    if (remote[0]) return remote[0];
  }
  if (s.cwd) {
    const paths = rules
      .filter((r) => r.kind === "path" && (!r.machineId || r.machineId === s.machineId))
      .filter((r) => pathMatches(r.pattern, s.cwd as string))
      // machine-specific first, then the deepest folder
      .sort((a, b) => Number(!!b.machineId) - Number(!!a.machineId) || b.pattern.length - a.pattern.length);
    if (paths[0]) return paths[0];
  }
  return null;
}
