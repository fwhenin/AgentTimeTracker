import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { createProjectAction, createTagAction, deleteTagAction, rematchAllAction } from "@/app/actions";
import { ProjectChip } from "@/components/charts";
import { Modal } from "@/components/menus";
import { SwatchPicker, TagPicker } from "@/components/pickers";
import { sql } from "@/lib/db";
import { currentMonth } from "@/lib/filters";
import { hours } from "@/lib/format";
import { TokenCell } from "@/components/tokens";
import { lookups } from "@/lib/lookups";
import { buildReport } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { dayStart, monthRange } from "@/lib/time";
import { HelpButton } from "@/components/help";

export const dynamic = "force-dynamic";
export const metadata = { title: "Projects" };

export default async function Projects() {
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tokensOn = settings.trackTokens;
  const costOn = tokensOn && settings.showCost;
  const tz = settings.timezone;
  const { projects, tags } = await lookups(uid);
  const rules = await sql<{ project_id: string; n: number }[]>`select project_id, count(*)::int as n from project_rules r
    join projects p on p.id = r.project_id where p.user_id = ${uid} group by project_id`;
  const ruleCount = new Map(rules.map((r) => [r.project_id, r.n]));
  const month = currentMonth(tz);
  const { from, to } = monthRange(month);
  const rep = await buildReport({ userId: uid,  from: dayStart(from, tz), to: dayStart(to, tz) + 86400_000 }, "project");
  const byProject = new Map(rep.rows.map((r) => [r.projectId ?? "", r]));
  const tagName = new Map(tags.map((t) => [t.id, t]));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Projects <HelpButton /></div>
          <h1>Projects and tags</h1>
          <p className="lede">
            A project gathers sessions from one or more repositories or folders, on any machine. Tags like “Acme” group projects for reports.
          </p>
        </div>
        <div className="head-actions">
          <form action={rematchAllAction}>
            <button className="btn" type="submit" title="Run every rule again over sessions that were not assigned by hand">
              Re-run matching
            </button>
          </form>
          <Modal label="Tags" title="Tags">
            {tags.length > 0 ? (
              <ul className="tasks">
                {tags.map((t) => (
                  <li key={t.id}>
                    <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${t.color})` }}>
                      <span className="sw" />
                      {t.name}
                    </span>
                    <form action={deleteTagAction}>
                      <input type="hidden" name="tagId" value={t.id} />
                      <button className="btn ghost sm danger" type="submit">
                        Remove
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                No tags yet. Tags like “Acme” group projects for reports.
              </p>
            )}
            <form action={createTagAction} className="stack" style={{ gap: 10, borderTop: "1px solid var(--rule)", paddingTop: 14 }}>
              <label className="field">
                <span>New tag</span>
                <input type="text" name="name" required placeholder="e.g. Acme" />
              </label>
              <SwatchPicker value="ochre" />
              <div>
                <button className="btn" type="submit">
                  Add tag
                </button>
              </div>
            </form>
          </Modal>
          <Modal label="New project" title="New project" primary closeOnSubmit>
            <form action={createProjectAction} className="stack">
              <label className="field">
                <span>Name</span>
                <input type="text" name="name" required placeholder="e.g. Acme mobile app" />
              </label>
              <div className="field">
                <span className="label">Colour</span>
                <SwatchPicker />
              </div>
              <div className="field">
                <span className="label">Tags</span>
                <TagPicker tags={tags} />
              </div>
              <div>
                <button className="btn primary" type="submit">
                  Create project
                </button>
              </div>
            </form>
          </Modal>
        </div>
      </div>

      <div className="card">
        {projects.length === 0 ? (
          <div className="empty">
            <h3>No projects yet</h3>
            Use New project, or start from a session on the <Link href="/unassigned">Unassigned</Link> page.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Tags</th>
                  <th className="r">Rules</th>
                  <th className="r">Idle cutoff</th>
                  <th className="r">Attended (month)</th>
                  <th className="r">Agent (month)</th>
                  {tokensOn && <th className="r">Tokens (month)</th>}
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => {
                  const r = byProject.get(p.id);
                  return (
                    <tr key={p.id} style={p.archived ? { opacity: 0.55 } : undefined}>
                      <td>
                        <Link href={`/projects/${p.id}`} className="row-link">
                          <ProjectChip name={p.name} color={p.color} />
                          {p.archived && <span className="sub"> archived</span>}
                        </Link>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          {p.tag_ids.map((id) => {
                            const t = tagName.get(id);
                            return t ? (
                              <span key={id} className="chip" style={{ ["--swatch" as string]: `var(--sw-${t.color})` }}>
                                <span className="sw" />
                                {t.name}
                              </span>
                            ) : null;
                          })}
                        </div>
                      </td>
                      <td className="r">{ruleCount.get(p.id) ?? 0}</td>
                      <td className={p.idle_cutoff_minutes ? "r" : "r muted"}>{p.idle_cutoff_minutes ?? settings.idleCutoffMinutes} min</td>
                      <td className="r">{hours(r?.attendedMs ?? 0)}</td>
                      <td className="r">{hours(r?.agentMs ?? 0)}</td>
                      {tokensOn && <td className="r">{r ? <TokenCell t={r.tokens} /> : <span className="muted">–</span>}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

    </>
  );
}
