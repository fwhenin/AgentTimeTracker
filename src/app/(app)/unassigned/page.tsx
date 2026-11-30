import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { assignSessionAction, createProjectAction } from "@/app/actions";
import { fmtDate, hm } from "@/lib/format";
import { lookups } from "@/lib/lookups";
import { querySessions, timelinesFor } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";
export const metadata = { title: "Unassigned" };

export default async function Unassigned() {
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tz = settings.timezone;
  const sessions = await querySessions({ userId: uid,  from: 0, to: Date.now() + 86400_000, unassigned: true });
  const tls = await timelinesFor(uid, sessions);
  const { projects, tags } = await lookups(uid);
  const active = projects.filter((p) => !p.archived);

  type G = { key: string; kind: "remote" | "path"; label: string; machine?: string; sessions: typeof sessions };
  const groups = new Map<string, G>();
  for (const s of sessions) {
    const key = s.git_remote_norm ? `r:${s.git_remote_norm}` : `p:${s.machine_id}:${s.cwd ?? ""}`;
    const g = groups.get(key) ?? {
      key,
      kind: s.git_remote_norm ? "remote" : "path",
      label: s.git_remote_norm ?? s.cwd ?? "Unknown folder",
      machine: s.git_remote_norm ? undefined : s.machine_name,
      sessions: [],
    };
    g.sessions.push(s);
    groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => b.sessions.length - a.sessions.length);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Unassigned <HelpButton /></div>
          <h1>Sessions without a project</h1>
          <p className="lede">
            Grouped by git repository, or by folder when there is no repository. Assigning a group creates a rule, so the same work on either
            computer lands in the right project from now on.
          </p>
        </div>
      </div>
      {list.length === 0 ? (
        <div className="card empty">
          <h3>All caught up</h3>
          Every session belongs to a project. <Link href="/sessions">See all sessions</Link>.
        </div>
      ) : (
        <div className="stack">
          {list.map((g) => {
            const att = g.sessions.reduce((n, s) => n + (tls.get(s.id)?.attendedMs ?? 0), 0);
            const agt = g.sessions.reduce((n, s) => n + (tls.get(s.id)?.activeMs ?? 0), 0);
            const first = g.sessions[0];
            const defaultName = g.label.split("/").filter(Boolean).pop() ?? "";
            return (
              <section key={g.key} className="card">
                <div className="card-head">
                  <div style={{ minWidth: 0 }}>
                    <div className="mono truncate" style={{ fontSize: 14 }}>
                      {g.label}
                    </div>
                    <div className="sub">
                      {g.kind === "remote" ? "Git repository" : `Folder on ${g.machine}`} · {g.sessions.length} session
                      {g.sessions.length === 1 ? "" : "s"} · {hm(att)} attended · {hm(agt)} agent · last{" "}
                      {fmtDate(first.last_event_at, tz)}
                    </div>
                  </div>
                </div>
                <div className="card-pad stack" style={{ gap: 14 }}>
                  <ul className="tasks small">
                    {g.sessions.slice(0, 4).map((s) => (
                      <li key={s.id}>
                        <Link href={`/sessions/${s.id}`} className="truncate">
                          {s.title || "Untitled session"}
                        </Link>
                        <span className="muted">{fmtDate(s.started_at, tz)}</span>
                      </li>
                    ))}
                    {g.sessions.length > 4 && <li className="muted">and {g.sessions.length - 4} more</li>}
                  </ul>
                  <div className="grid-2" style={{ gap: 14 }}>
                    <form action={assignSessionAction} className="row" style={{ alignItems: "end" }}>
                      <input type="hidden" name="sessionId" value={first.id} />
                      <input type="hidden" name="ruleKind" value={g.kind} />
                      <label className="field" style={{ flex: 1 }}>
                        <span>Add to an existing project</span>
                        <select name="projectId" required defaultValue="">
                          <option value="" disabled>
                            Choose a project
                          </option>
                          {active.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button className="btn primary" type="submit" disabled={!active.length}>
                        Assign
                      </button>
                    </form>
                    <form action={createProjectAction} className="row" style={{ alignItems: "end" }}>
                      <input type="hidden" name="sessionId" value={first.id} />
                      <input type="hidden" name="ruleKind" value={g.kind} />
                      <input type="hidden" name="back" value="/unassigned" />
                      <label className="field" style={{ flex: 1 }}>
                        <span>Or start a new project</span>
                        <input type="text" name="name" defaultValue={defaultName} required />
                      </label>
                      {tags.length > 0 && (
                        <label className="field" style={{ width: 130 }}>
                          <span>Tag</span>
                          <select name="tags" defaultValue="">
                            <option value="">None</option>
                            {tags.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <button className="btn" type="submit">
                        Create
                      </button>
                    </form>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
