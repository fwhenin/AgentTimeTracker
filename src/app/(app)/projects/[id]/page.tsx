import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addRuleAction, archiveProjectAction, deleteIssuePatternAction, deleteProjectAction, deleteRuleAction, updateProjectAction } from "@/app/actions";
import { IssuePatternForm } from "@/components/issue-patterns";
import { parsePatterns } from "@/lib/links";
import { Kpis } from "@/components/charts";
import { SwatchPicker, TagPicker } from "@/components/pickers";
import { sql } from "@/lib/db";
import { currentMonth, type SP } from "@/lib/filters";
import { fmtDate, hm, usd } from "@/lib/format";
import { TokenCell, TokenPanel } from "@/components/tokens";
import { lookups } from "@/lib/lookups";
import { buildReport } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { DEFAULT_GUIDANCE } from "@/lib/estimate";
import { dayStart, monthRange } from "@/lib/time";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tokensOn = settings.trackTokens;
  const costOn = tokensOn && settings.showCost;
  const tz = settings.timezone;
  const [p] = await sql<{ id: string; name: string; color: string; idle_cutoff_minutes: number | null; notes: string | null; estimate_guidance: string | null; archived_at: Date | null; issue_patterns: unknown }[]>`
    select id, name, color, idle_cutoff_minutes, notes, estimate_guidance, archived_at, issue_patterns from projects where id = ${id} and user_id = ${uid}`;
  if (!p) notFound();
  const { tags, machines, projects } = await lookups(uid);
  const me = projects.find((x) => x.id === id);
  const rules = await sql<{ id: string; kind: string; pattern: string; machine_id: string | null; machine_name: string | null }[]>`
    select r.id, r.kind, r.pattern, r.machine_id, m.name as machine_name from project_rules r
    left join machines m on m.id = r.machine_id where r.project_id = ${id} order by r.kind desc, r.pattern`;
  const patterns = parsePatterns(p.issue_patterns);
  const { from, to } = monthRange(currentMonth(tz));
  const rep = await buildReport({ userId: uid,  from: dayStart(from, tz), to: dayStart(to, tz) + 86400_000, projectIds: [id] }, "session");

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link href="/projects">Projects</Link>
            <HelpButton />
          </div>
          <h1>
            <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${p.color})`, border: 0, background: "none", padding: 0, marginRight: 8 }}>
              <span className="sw" style={{ width: 14, height: 14, borderRadius: 4 }} />
            </span>
            {p.name}
          </h1>
          {sp.saved && <p className="toast">Saved.</p>}
        </div>
        <div className="row">
          <form action={archiveProjectAction}>
            <input type="hidden" name="projectId" value={id} />
            {p.archived_at && <input type="hidden" name="restore" value="1" />}
            <button className="btn" type="submit">
              {p.archived_at ? "Restore" : "Archive"}
            </button>
          </form>
        </div>
      </div>

      <Kpis {...rep.totals} />

      {tokensOn && (
        <div className="section">
          <TokenPanel t={rep.totals.tokens} title="Tokens this month" showCost={costOn} />
        </div>
      )}

      <div className="grid-2 section">
        <section className="card">
          <div className="card-head">
            <h2>Matching rules</h2>
          </div>
          <div className="card-pad stack">
            <p className="hint" style={{ margin: 0 }}>
              Sessions match a git repository first (same repo on any machine), then a folder on a specific machine. Use <code>*</code> in a
              repository rule to match a whole organisation, like <code>github.com/acme-org/*</code>.
            </p>
            {rules.length > 0 ? (
              <ul className="tasks">
                {rules.map((r) => (
                  <li key={r.id}>
                    <div style={{ minWidth: 0 }}>
                      <div className="mono truncate">{r.pattern}</div>
                      <div className="sub">{r.kind === "remote" ? "Git repository, any machine" : `Folder on ${r.machine_name ?? "any machine"}`}</div>
                    </div>
                    <form action={deleteRuleAction}>
                      <input type="hidden" name="ruleId" value={r.id} />
                      <button className="btn ghost sm danger" type="submit">
                        Remove
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="callout small">No rules yet, so nothing is matched automatically.</div>
            )}
            <form action={addRuleAction} className="form-grid" style={{ borderTop: "1px solid var(--rule)", paddingTop: 14 }}>
              <input type="hidden" name="projectId" value={id} />
              <label className="field">
                <span>Match by</span>
                <select name="kind" defaultValue="remote">
                  <option value="remote">Git repository</option>
                  <option value="path">Folder</option>
                </select>
              </label>
              <label className="field" style={{ gridColumn: "span 2" }}>
                <span>Repository URL or folder path</span>
                <input type="text" name="pattern" required placeholder="git@github.com:acme/app.git or C:\\Work\\Acme" />
              </label>
              <label className="field">
                <span>Machine (folders only)</span>
                <select name="machineId" defaultValue="">
                  <option value="">Any machine</option>
                  {machines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button className="btn" type="submit">
                  Add rule
                </button>
              </div>
            </form>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Settings</h2>
          </div>
          <form action={updateProjectAction} className="card-pad stack">
            <input type="hidden" name="projectId" value={id} />
            <label className="field">
              <span>Name</span>
              <input type="text" name="name" defaultValue={p.name} required />
            </label>
            <div className="field">
              <span className="label">Colour</span>
              <SwatchPicker value={p.color} />
            </div>
            <div className="field">
              <span className="label">Tags</span>
              <TagPicker tags={tags} selected={me?.tag_ids ?? []} />
            </div>
            <label className="field">
              <span>Idle cutoff (minutes)</span>
              <input type="number" name="idleCutoffMinutes" min={1} max={480} defaultValue={p.idle_cutoff_minutes ?? ""} placeholder={`Default: ${settings.idleCutoffMinutes}`} />
              <span className="hint">Gaps longer than this with no prompt or agent activity don’t count as attended time. Leave empty to use the default.</span>
            </label>
            <label className="field">
              <span>Developer profile for estimates</span>
              <textarea name="estimateGuidance" rows={3} defaultValue={p.estimate_guidance ?? ""} placeholder={settings.estimateGuidance || DEFAULT_GUIDANCE} />
              <span className="hint">Who the developer-time estimate is for, for this project only. Leave empty to use the one in Settings (shown).</span>
            </label>
            <label className="field">
              <span>Notes</span>
              <textarea name="notes" rows={3} defaultValue={p.notes ?? ""} />
            </label>
            <div>
              <button className="btn primary" type="submit">
                Save
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="section card" id="issue-links">
        <div className="card-head">
          <h2>Issue links</h2>
          <span className="sub">Turn ticket keys into links</span>
        </div>
        <div className="card-pad stack">
          <p className="hint" style={{ margin: 0 }}>
            Sessions often name a ticket without its URL: <code>ACME-123</code> in a prompt, a commit or the branch name, or <code>#42</code> in a
            commit. These patterns make those into links under Related links. Full URLs from any tracker are picked up without a pattern, and{" "}
            <code>#42</code> already links to the repository’s issues on GitHub, GitLab, Codeberg and Bitbucket.
          </p>
          {sp.pattern === "invalid" && (
            <div className="callout red small">That pattern needs to be a web address with {"{key}"} or {"{num}"} in it.</div>
          )}
          {patterns.length > 0 ? (
            <ul className="tasks">
              {patterns.map((x, i) => (
                <li key={x.url}>
                  <div style={{ minWidth: 0 }}>
                    <div className="mono truncate">{x.url}</div>
                    <div className="sub">
                      {/\{key\}|\{prefix\}/.test(x.url)
                        ? x.prefixes.length
                          ? `Keys starting ${x.prefixes.join(", ")}`
                          : "Any key like ABC-123"
                        : "Numbers like #42"}
                    </div>
                  </div>
                  <form action={deleteIssuePatternAction}>
                    <input type="hidden" name="projectId" value={id} />
                    <input type="hidden" name="index" value={i} />
                    <button className="btn ghost sm danger" type="submit">
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <div className="callout small">No patterns yet, so bare keys like ACME-123 are listed without a link.</div>
          )}
          <IssuePatternForm projectId={id} />
        </div>
      </section>

      <section className="section card">
        <div className="card-head">
          <h2>This month’s sessions</h2>
          <Link className="btn sm" href={`/sessions?project=${id}`}>
            All sessions
          </Link>
        </div>
        {rep.rows.length ? (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Session</th>
                  <th className="r">Attended</th>
                  <th className="r">Agent</th>
                  <th className="r">Dev-equiv.</th>
                  {tokensOn && <th className="r">Tokens</th>}
                  {costOn && <th className="r">API cost</th>}
                </tr>
              </thead>
              <tbody>
                {rep.sessions.map((s) => {
                  const r = rep.rows.find((x) => x.key === s.id);
                  return (
                    <tr key={s.id}>
                      <td>
                        <Link className="row-link" href={`/sessions/${s.id}`}>
                          <div className="title truncate">{s.title || "Untitled session"}</div>
                          <div className="sub">
                            {fmtDate(s.started_at, tz, { weekday: "short", month: "short", day: "numeric" })} · {s.machine_name}
                          </div>
                        </Link>
                      </td>
                      <td className="r">{hm(r?.attendedMs ?? 0)}</td>
                      <td className="r">{hm(r?.agentMs ?? 0)}</td>
                      <td className="r">{s.est_hours != null ? `${Number(s.est_hours).toFixed(2)} h` : "—"}</td>
                      {tokensOn && <td className="r">{r ? <TokenCell t={r.tokens} /> : <span className="muted">–</span>}</td>}
                      {costOn && <td className="r">{r ? usd(r.tokens.costUsd) : "–"}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No sessions this month.</div>
        )}
      </section>

      <details className="disclose section">
        <summary>Delete this project</summary>
        <form action={deleteProjectAction} className="row" style={{ marginTop: 12 }}>
          <input type="hidden" name="projectId" value={id} />
          <label className="field" style={{ maxWidth: 280 }}>
            <span>Type “delete” to confirm. Its sessions become unassigned.</span>
            <input type="text" name="confirm" autoComplete="off" />
          </label>
          <button className="btn danger" type="submit">
            Delete project
          </button>
        </form>
      </details>
    </>
  );
}
