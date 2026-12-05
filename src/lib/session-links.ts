import zlib from "node:zlib";
import { sql } from "./db";
import { log } from "./log";
import { classifyUrl, extractLinks, parsePatterns, resolveLink, type LinkHow, type LinkKind } from "./links";

/** Bump when extractLinks changes, so stored transcripts are read again in the background. */
export const LINKS_PARSER_VERSION = 1;
const MAX_STORED = 300;

export type SessionLink = {
  id: string;
  session_id: string;
  ref: string;
  /** Resolved for display: a bare key gets its URL from the project's patterns. */
  url: string | null;
  label: string;
  kind: LinkKind;
  how: LinkHow;
  seen: number;
  title: string | null;
  note: string | null;
  origin: "transcript" | "manual";
  noise: boolean;
  summarized: boolean;
  dismissed: boolean;
};

/** Read the session's transcript for links and store them. Judgements already made (by the model or the user) are kept. */
export async function refreshTranscriptLinks(sessionId: string): Promise<number> {
  const [t] = await sql<{ content: Buffer; git_branch: string | null; git_remote_norm: string | null }[]>`
    select t.content, s.git_branch, s.git_remote_norm from transcripts t join sessions s on s.id = t.session_id where t.session_id = ${sessionId}`;
  if (!t) return 0;
  let n = 0;
  try {
    const text = zlib.gunzipSync(t.content).toString("utf8");
    const found = extractLinks(text, { branch: t.git_branch, remote: t.git_remote_norm }).slice(0, MAX_STORED);
    if (found.length) {
      const rows = found.map((f) => ({ session_id: sessionId, ref: f.ref, url: f.url, label: f.label.slice(0, 200), kind: f.kind, how: f.how, seen: f.seen, noise: !f.strong }));
      await sql`insert into session_links ${sql(rows, "session_id", "ref", "url", "label", "kind", "how", "seen", "noise")}
        on conflict (session_id, ref) do update set
          url = excluded.url, label = excluded.label, seen = excluded.seen,
          how = case when session_links.origin = 'manual' then session_links.how else excluded.how end,
          kind = case when session_links.summarized or session_links.origin = 'manual' then session_links.kind else excluded.kind end,
          noise = case when session_links.summarized or session_links.origin = 'manual' then session_links.noise else excluded.noise end`;
      n = found.length;
    }
  } catch (e) {
    log.warn("transcript links could not be read", { sessionId, error: e instanceof Error ? e.message : String(e) });
  }
  await sql`update transcripts set links_parsed = ${LINKS_PARSER_VERSION} where session_id = ${sessionId}`;
  return n;
}

/** Transcripts stored before links existed (or read by an older finder), a batch at a time. */
export async function backfillLinks(limit = 100): Promise<number> {
  const rows = await sql<{ session_id: string }[]>`select session_id from transcripts where links_parsed is distinct from ${LINKS_PARSER_VERSION} limit ${limit}`;
  for (const r of rows) await refreshTranscriptLinks(r.session_id);
  return rows.length;
}

export type PickedLink = { ref: string; type: LinkKind; title: string; note: string };

/**
 * Save the summary model's choice. It may only pick links that were found; the rest of
 * the session's found links become noise. Links the user added or removed stay as they are.
 */
export async function saveSummaryLinks(sessionId: string, picked: PickedLink[]): Promise<number> {
  const rows = await sql<{ id: string; ref: string; url: string | null; label: string }[]>`
    select id, ref, url, label from session_links where session_id = ${sessionId} and origin = 'transcript'`;
  const byKey = new Map<string, string>();
  for (const r of rows) {
    byKey.set(r.ref.toLowerCase(), r.id);
    if (r.url) byKey.set(r.url.toLowerCase(), r.id);
    if (!r.url) byKey.set(r.label.toLowerCase(), r.id);
  }
  const find = (ref: string) => {
    const s = ref.trim().replace(/^<|>$/g, "");
    return byKey.get(s.toLowerCase()) ?? byKey.get((classifyUrl(s)?.url ?? "").toLowerCase());
  };
  const chosen: { id: string; p: PickedLink }[] = [];
  for (const p of picked) {
    const id = find(p.ref);
    if (id && !chosen.some((c) => c.id === id)) chosen.push({ id, p });
  }
  await sql.begin(async (tx) => {
    await tx`update session_links set noise = true, summarized = true, position = null where session_id = ${sessionId} and origin = 'transcript'`;
    for (const [i, { id, p }] of chosen.entries()) {
      await tx`update session_links set noise = false, kind = ${p.type}, title = ${p.title.trim().slice(0, 200) || null},
        note = ${p.note.trim().slice(0, 300) || null}, position = ${i} where id = ${id}`;
    }
  });
  return chosen.length;
}

/** A user's links for some sessions, with URLs resolved. Hidden ones only when asked. */
export async function loadLinks(userId: string, sessionIds: string[], opts: { hidden?: boolean } = {}): Promise<Map<string, SessionLink[]>> {
  const out = new Map<string, SessionLink[]>();
  if (!sessionIds.length) return out;
  const rows = await sql<(SessionLink & { patterns: unknown; remote: string | null })[]>`
    select l.id, l.session_id, l.ref, l.url, l.label, l.kind, l.how, l.seen, l.title, l.note, l.origin, l.noise, l.summarized, l.dismissed,
      p.issue_patterns as patterns, s.git_remote_norm as remote
    from session_links l join sessions s on s.id = l.session_id left join projects p on p.id = s.project_id
    where s.user_id = ${userId} and l.session_id = any(${sessionIds}::uuid[])
      ${opts.hidden ? sql`` : sql`and not l.noise and not l.dismissed`}
    order by l.session_id, (l.origin = 'manual') desc, l.position nulls last,
      case l.kind when 'pr' then 0 when 'issue' then 1 when 'doc' then 2 else 3 end, l.created_at`;
  for (const { patterns, remote, ...r } of rows) {
    const link: SessionLink = { ...r, url: resolveLink(r.ref, r.url, parsePatterns(patterns), remote) };
    const list = out.get(r.session_id) ?? [];
    list.push(link);
    out.set(r.session_id, list);
  }
  return out;
}

/** Plain-text form for exports: "PR acme/web#12: Add login (opened this PR) https://…". */
export function linkText(l: SessionLink): string {
  const name = l.title ? `${l.label}: ${l.title}` : l.label;
  return `${name}${l.note ? ` (${l.note})` : ""}${l.url && l.url !== l.label ? ` ${l.url}` : ""}`;
}
