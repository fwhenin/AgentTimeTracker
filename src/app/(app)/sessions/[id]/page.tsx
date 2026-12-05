import { requireUid } from "@/lib/auth";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addLinkAction, assignSessionAction, editEstimateAction, generateTitleAction, reestimateAction, renameSessionAction, revertEstimateAction, toggleExcludeAction } from "@/app/actions";
import { DayTimeline, ProjectChip } from "@/components/charts";
import { Icon } from "@/components/icons";
import { ActionMenu, SidePanel } from "@/components/menus";
import { sql } from "@/lib/db";
import type { DiffStats } from "@/lib/estimate";
import { fmtDate, fmtDayKey, fmtTime, hm, ratio, tok, tokFull, usd } from "@/lib/format";
import { TokenPanel } from "@/components/tokens";
import { addUsage, emptyTokens, priceFor, tokensAll, type TokenCounts } from "@/lib/usage";
import { lookups } from "@/lib/lookups";
import { timelinesFor } from "@/lib/metrics";
import { getSettings, priceTable } from "@/lib/settings";
import { one, type SP } from "@/lib/filters";
import { dayKey, perDay, union } from "@/lib/time";
import { keyStatus } from "@/lib/api-keys";
import { HelpButton } from "@/components/help";
import { LinkRows } from "@/components/links";
import { loadLinks } from "@/lib/session-links";

export const dynamic = "force-dynamic";

type Est = {
  status: string;
  source: string | null;
  hours: number | null;
  low_hours: number | null;
  high_hours: number | null;
  confidence: string | null;
  summary: string | null;
  tasks: { task: string; hours: number; notes: string }[] | null;
  rationale: string | null;
  model: string | null;
  error: string | null;
  edited: boolean;
  original_hours: number | null;
  updated_at: Date;
};

export default async function SessionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const tokensOn = settings.trackTokens;
  const costOn = tokensOn && settings.showCost;
  const tz = settings.timezone;
  const [s] = await sql<
    {
      id: string;
      session_key: string;
      machine_name: string;
      machine_id: string;
      cwd: string | null;
      git_remote: string | null;
      git_remote_norm: string | null;
      git_branch: string | null;
      project_id: string | null;
      project_name: string | null;
      project_color: string | null;
      idle_cutoff_minutes: number | null;
      assignment: string;
      started_at: Date;
      last_event_at: Date;
      ended_at: Date | null;
      end_reason: string | null;
      title: string | null;
      model: string | null;
      prompt_count: number;
      tool_count: number;
      excluded: boolean;
      diff_stats: DiffStats | null;
      transcript_bytes: number | null;
      transcript_at: Date | null;
      title_source: string;
      title_status: string | null;
      title_error: string | null;
    }[]
  >`select s.*, m.name as machine_name, p.name as project_name, p.color as project_color, p.idle_cutoff_minutes,
      t.bytes as transcript_bytes, t.uploaded_at as transcript_at
    from sessions s join machines m on m.id = s.machine_id left join projects p on p.id = s.project_id
    left join transcripts t on t.session_id = s.id where s.id = ${id} and s.user_id = ${uid}`;
  if (!s) notFound();
  const [est] = await sql<Est[]>`select * from estimates where session_id = ${id}`;
  const events = await sql<
    {
      id: string;
      type: string;
      ts: Date;
      tool_name: string | null;
      data: Record<string, string> | null;
    }[]
  >`
    select id, type, ts, tool_name, data from events where session_id = ${id} order by ts desc limit 400`;
  const tl = (await timelinesFor(uid, [s])).get(id);
  const prices = priceTable(settings);
  const usageRows = !tokensOn ? [] : await sql<(TokenCounts & { model: string | null; subagent: boolean; replies: number })[]>`
    select model, subagent, count(*)::int as replies,
      sum(input_tokens)::float8 as input, sum(output_tokens)::float8 as output,
      sum(cache_write_5m_tokens)::float8 as "cacheWrite5m", sum(cache_write_1h_tokens)::float8 as "cacheWrite1h",
      sum(cache_read_tokens)::float8 as "cacheRead"
    from token_usage where session_id = ${id} and user_id = ${uid}
    group by 1, 2 order by sum(output_tokens) desc`;
  const tokens = emptyTokens();
  for (const u of usageRows) addUsage(tokens, u, prices);
  const replies = usageRows.reduce((n, u) => n + u.replies, 0);
  const subagentTokens = usageRows.filter((u) => u.subagent).reduce((n, u) => n + tokensAll(u), 0);
  const { projects } = await lookups(uid);
  const allLinks = (await loadLinks(uid, [id], { hidden: true })).get(id) ?? [];
  const links = allLinks.filter((l) => !l.noise && !l.dismissed);
  const hiddenLinks = allLinks.filter((l) => l.noise || l.dismissed);
  const summarized = allLinks.some((l) => l.summarized);
  // A session can run for days: the timeline shows one day at a time, stepping through the days with activity.
  const days = [...perDay(union([...(tl?.attended ?? []), ...(tl?.active ?? [])]), tz).keys()].sort();
  const askedDay = one(sp.day);
  const day = askedDay && days.includes(askedDay) ? askedDay : (days[0] ?? dayKey(s.started_at.getTime(), tz));
  const dayIdx = days.indexOf(day);
  const cutoff = s.idle_cutoff_minutes ?? settings.idleCutoffMinutes;
  const keys = await keyStatus(uid);
  const modeNote =
    settings.estimateMode === "server"
      ? keys.source === "user"
        ? `Estimates run on the server with your Anthropic API key (…${keys.hint}).`
        : keys.source === "shared"
          ? "Estimates run on the server with the app's shared Anthropic API key."
          : "Server estimates are selected, but there's no Anthropic API key to use. Add yours in Settings."
      : settings.estimateMode === "local"
        ? `Estimates run through Claude Code on ${s.machine_name} the next time it starts or ends a session.`
        : "Estimates are turned off in Settings.";

  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="eyebrow">
            <Link href="/sessions">Sessions</Link> ·{" "}
            {fmtDate(s.started_at, tz, {
              weekday: "short",
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
            <HelpButton />
          </div>
          <h1 style={{ overflowWrap: "anywhere" }}>{s.title || "Untitled session"}</h1>
          {s.title_status === "pending" || s.title_status === "running" ? (
            <p className="hint" style={{ margin: "4px 0 0" }}>
              {settings.estimateMode === "local" && s.title_status === "pending"
                ? `A short title will be written through Claude Code on ${s.machine_name} the next time it starts or ends a session.`
                : "Writing a short title…"}
            </p>
          ) : s.title_status === "error" ? (
            <p className="hint" style={{ margin: "4px 0 0" }} title={s.title_error ?? undefined}>
              Couldn’t write a title. Try Actions → Generate title.
            </p>
          ) : null}
          <div className="row" style={{ marginTop: 10 }}>
            <ProjectChip name={s.project_name} color={s.project_color} href={s.project_id ? `/projects/${s.project_id}` : "/unassigned"} />
            {tl?.live ? (
              <span className="live">Running</span>
            ) : (
              <span className="badge neutral">{s.end_reason === "inactive" ? "Closed after inactivity" : "Ended"}</span>
            )}
            {s.excluded && <span className="badge red">Excluded from reports</span>}
          </div>
        </div>
        <ActionMenu label="Actions">
          <form action={toggleExcludeAction}>
            <input type="hidden" name="sessionId" value={id} />
            <button className="menu-item" type="submit">
              {s.excluded ? "Include in reports" : "Exclude from reports"}
            </button>
          </form>
          {settings.estimateMode !== "off" && s.transcript_bytes && (
            <form action={generateTitleAction}>
              <input type="hidden" name="sessionId" value={id} />
              <button className="menu-item" type="submit">
                {s.title_source === "generated" ? "Generate title again" : "Generate title"}
              </button>
            </form>
          )}
          {settings.estimateMode !== "off" && s.transcript_bytes && (
            <form action={reestimateAction}>
              <input type="hidden" name="sessionId" value={id} />
              <button className="menu-item" type="submit">
                {est ? "Estimate again" : "Estimate now"}
              </button>
            </form>
          )}
          {est?.edited && est.original_hours != null && (
            <form action={revertEstimateAction}>
              <input type="hidden" name="sessionId" value={id} />
              <button className="menu-item" type="submit">
                Revert to model’s {Number(est.original_hours).toFixed(2)} h
              </button>
            </form>
          )}
          <form action={renameSessionAction} className="menu-form">
            <input type="hidden" name="sessionId" value={id} />
            <div className="menu-title">Rename</div>
            <label className="field">
              <span>Title</span>
              <input type="text" name="title" defaultValue={s.title ?? ""} maxLength={200} required />
            </label>
            <button className="btn sm" type="submit">
              Save title
            </button>
          </form>
          <form action={editEstimateAction} className="menu-form">
            <input type="hidden" name="sessionId" value={id} />
            <div className="menu-title">Set your own estimate</div>
            <label className="field">
              <span>Hours</span>
              <input type="number" name="hours" step="0.25" min="0" defaultValue={est?.hours ?? ""} required />
            </label>
            <label className="field">
              <span>Note (optional)</span>
              <input type="text" name="note" placeholder="Why you changed it" />
            </label>
            <button className="btn primary sm" type="submit">
              Save estimate
            </button>
          </form>
        </ActionMenu>
      </div>

      <div className="kpis">
        <div className="kpi k-attended">
          <div className="kpi-label">Attended</div>
          <div className="kpi-value">{hm(tl?.attendedMs ?? 0)}</div>
          <div className="kpi-note">Idle gaps over {cutoff} min removed</div>
        </div>
        <div className="kpi k-agent">
          <div className="kpi-label">Agent time</div>
          <div className="kpi-value">{hm(tl?.activeMs ?? 0)}</div>
          <div className="kpi-note">
            {s.prompt_count} prompts · {s.tool_count} tool calls
          </div>
        </div>
        <div className="kpi k-dev">
          <div className="kpi-label">Developer-equivalent</div>
          <div className="kpi-value">{est?.hours != null ? `${Number(est.hours).toFixed(2)} h` : "—"}</div>
          <div className="kpi-note">
            {est?.status === "done"
              ? est.edited
                ? "Edited by you"
                : `${est.confidence ?? ""} confidence · ${est.source}`
              : (est?.status ?? "Not estimated yet")}
          </div>
        </div>
        <div className="kpi k-ratio">
          <div className="kpi-label">Wall clock</div>
          <div className="kpi-value">{hm((s.ended_at ?? s.last_event_at).getTime() - s.started_at.getTime())}</div>
          <div className="kpi-note">
            {fmtTime(s.started_at, tz)} – {fmtTime(s.ended_at ?? s.last_event_at, tz)}
          </div>
        </div>
      </div>

      {tokensOn && (
      <div className="section">
        <TokenPanel
          t={tokens}
          showCost={costOn}
          note={
            replies ? (
              <>
                {replies} model replies
                {subagentTokens > 0 && <>, {tok(subagentTokens)} by subagents</>}
              </>
            ) : s.ended_at ? (
              "the hook sends counts after each turn; sessions from before token tracking fill in from their transcript"
            ) : (
              "counts arrive after each turn"
            )
          }
        />
        {usageRows.length > 0 && (
          <details className="card setup" style={{ marginTop: 12 }}>
            <summary>
              <span className="title">By model</span>
              <span className="sub">
                {[...new Set(usageRows.map((u) => u.model ?? "unknown"))].length} model
                {[...new Set(usageRows.map((u) => u.model ?? "unknown"))].length === 1 ? "" : "s"}
                {costOn ? ", priced with the table in Settings" : ""}
              </span>
            </summary>
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th className="r">Replies</th>
                    <th className="r">Output</th>
                    <th className="r">Fresh input</th>
                    <th className="r">Cache writes</th>
                    <th className="r">Cache reads</th>
                    {costOn && <th className="r">API cost</th>}
                  </tr>
                </thead>
                <tbody>
                  {usageRows.map((u) => {
                    const p = priceFor(u.model, prices);
                    const one = addUsage(emptyTokens(), u, prices);
                    return (
                      <tr key={`${u.model}|${u.subagent}`}>
                        <td>
                          <span className="mono small">{u.model ?? "unknown"}</span>
                          {u.subagent && <span className="badge neutral" style={{ marginLeft: 8 }}>subagent</span>}
                        </td>
                        <td className="r">{u.replies}</td>
                        <td className="r" title={tokFull(u.output)}>{tok(u.output)}</td>
                        <td className="r" title={tokFull(u.input)}>{tok(u.input)}</td>
                        <td className="r" title={tokFull(u.cacheWrite5m + u.cacheWrite1h)}>{tok(u.cacheWrite5m + u.cacheWrite1h)}</td>
                        <td className="r" title={tokFull(u.cacheRead)}>{tok(u.cacheRead)}</td>
                        {costOn && <td className="r">{p ? usd(one.costUsd) : <span className="muted" title="No price for this model in Settings">no price</span>}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
      )}

      <div className="session-layout section">
        <aside className="session-side">
          <SidePanel title="Details">
            <dl className="kv">
              <dt>Machine</dt>
              <dd>{s.machine_name}</dd>
              <dt>Folder</dt>
              <dd className="mono">{s.cwd ?? "—"}</dd>
              <dt>Repository</dt>
              <dd className="mono">{s.git_remote_norm ?? "—"}</dd>
              <dt>Branch</dt>
              <dd className="mono">{s.git_branch ?? "—"}</dd>
              <dt>Model</dt>
              <dd className="mono">{s.model ?? usageRows.find((u) => !u.subagent && u.model)?.model ?? "—"}</dd>
              <dt>Changes</dt>
              <dd>
                {s.diff_stats
                  ? `${s.diff_stats.files_changed} files, +${s.diff_stats.insertions} −${s.diff_stats.deletions}, ${s.diff_stats.commits ?? 0} commits`
                  : "—"}
              </dd>
              <dt>Transcript</dt>
              <dd>
                {s.transcript_bytes ? (
                  <a href={`/api/sessions/${id}/transcript`}>
                    {s.transcript_bytes < 10240 ? `${(s.transcript_bytes / 1024).toFixed(1)}` : (s.transcript_bytes / 1024).toFixed(0)} KB
                    compressed, download
                  </a>
                ) : (
                  "Not uploaded yet"
                )}
              </dd>
              <dt>Session ID</dt>
              <dd className="mono tiny">
                {s.session_key}{" "}
                <Link className="small" style={{ fontFamily: "var(--font-body)" }} href={`/settings/logs?range=all&level=debug&session=${encodeURIComponent(s.session_key)}`}>
                  Logs
                </Link>
              </dd>
            </dl>
            <form
              action={assignSessionAction}
              className="stack"
              style={{
                borderTop: "1px solid var(--rule)",
                paddingTop: 14,
                gap: 10,
              }}
            >
              <input type="hidden" name="sessionId" value={id} />
              <label className="field">
                <span>Project</span>
                <select name="projectId" defaultValue={s.project_id ?? "__none"}>
                  <option value="__none">Unassigned</option>
                  {projects
                    .filter((p) => !p.archived || p.id === s.project_id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                <span>Also match future sessions by</span>
                <select name="ruleKind" defaultValue={s.git_remote_norm ? "remote" : "path"}>
                  {s.git_remote_norm && <option value="remote">This git repository (any machine)</option>}
                  {s.cwd && <option value="path">This folder on {s.machine_name}</option>}
                  <option value="none">Just this session</option>
                </select>
              </label>
              <div>
                <button className="btn" type="submit">
                  Assign
                </button>{" "}
                <span className="hint">
                  {s.assignment === "manual" ? "Assigned by hand." : s.assignment === "auto" ? "Matched by a project rule." : ""}
                </span>
              </div>
            </form>
          </SidePanel>
        </aside>
        <div className="session-main">
          <section className="card">
            <div className="card-head">
              <h2>Timeline</h2>
              <span className="sub">{ratio(tl?.activeMs ?? 0, tl?.attendedMs ?? 0)}× agent time per attended hour</span>
            </div>
            {days.length > 1 && (
              <div className="card-pad row" style={{ justifyContent: "space-between", paddingBottom: 0 }}>
                <span className="hint">
                  {fmtDayKey(day, { weekday: "short", month: "short", day: "numeric" })} · day {dayIdx + 1} of {days.length} with activity
                </span>
                <div className="seg">
                  {dayIdx > 0 ? (
                    <Link href={`/sessions/${id}?day=${days[dayIdx - 1]}`} aria-label="Previous day" scroll={false}>
                      <Icon.chevronL width={15} height={15} />
                    </Link>
                  ) : (
                    <button type="button" disabled aria-label="Previous day" style={{ opacity: 0.35 }}>
                      <Icon.chevronL width={15} height={15} />
                    </button>
                  )}
                  {dayIdx < days.length - 1 ? (
                    <Link href={`/sessions/${id}?day=${days[dayIdx + 1]}`} aria-label="Next day" scroll={false}>
                      <Icon.chevronR width={15} height={15} />
                    </Link>
                  ) : (
                    <button type="button" disabled aria-label="Next day" style={{ opacity: 0.35 }}>
                      <Icon.chevronR width={15} height={15} />
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="card-pad">
              <DayTimeline
                day={day}
                tz={tz}
                lanes={[
                  {
                    id: s.id,
                    label: "This session",
                    color: s.project_color,
                    active: tl?.active ?? [],
                    attended: tl?.attended ?? [],
                    live: tl?.live,
                  },
                ]}
              />
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Developer-time estimate</h2>
              {est?.model && <span className="sub mono">{est.model}</span>}
            </div>
            <div className="card-pad stack">
              {est?.status === "error" && <div className="callout red small">The estimate failed: {est.error}</div>}
              {(est?.status === "pending" || est?.status === "running") && (
                <div className="callout small">
                  Estimate {est.status}… {modeNote}
                </div>
              )}
              {!est && <p className="muted small">{s.ended_at ? modeNote : "The estimate runs once the session ends."}</p>}
              {est?.summary && <p style={{ margin: 0 }}>{est.summary}</p>}
              {est?.hours != null && est.low_hours != null && (
                <div className="stat-line">
                  <div>
                    <div className="v">{Number(est.hours).toFixed(2)}</div>
                    <div className="l">hours, best guess</div>
                  </div>
                  <div>
                    <div className="v">
                      {Number(est.low_hours).toFixed(1)}–{Number(est.high_hours).toFixed(1)}
                    </div>
                    <div className="l">range</div>
                  </div>
                  {est.original_hours != null && (
                    <div>
                      <div className="v muted">{Number(est.original_hours).toFixed(2)}</div>
                      <div className="l">model said</div>
                    </div>
                  )}
                </div>
              )}
              {est?.tasks && est.tasks.length > 0 && (
                <ul className="tasks">
                  {est.tasks.map((t, i) => (
                    <li key={i}>
                      <div>
                        <div className="title">{t.task}</div>
                        {t.notes && <div className="sub">{t.notes}</div>}
                      </div>
                      <div className="num">{Number(t.hours).toFixed(2)} h</div>
                    </li>
                  ))}
                </ul>
              )}
              {est?.rationale && (
                <details className="disclose">
                  <summary>Why this number</summary>
                  <div className="prose small" style={{ marginTop: 8, whiteSpace: "pre-wrap" }}>
                    {est.rationale}
                  </div>
                </details>
              )}
            </div>
          </section>

          <section className="card" id="links">
            <div className="card-head">
              <h2>Related links</h2>
              <span className="sub">
                {links.length
                  ? summarized
                    ? "Picked and described with the estimate"
                    : "Found in the transcript"
                  : ""}
              </span>
            </div>
            <div className="card-pad stack">
              {links.length > 0 ? (
                <LinkRows links={links} />
              ) : (
                <p className="muted small" style={{ margin: 0 }}>
                  {s.transcript_bytes
                    ? "No pull requests, tickets or docs turned up in this session."
                    : "Links are found in the transcript once it’s uploaded, at the end of the session."}
                </p>
              )}
              {links.length > 0 && !summarized && settings.estimateMode !== "off" && s.transcript_bytes && (
                <p className="hint" style={{ margin: 0 }}>
                  The estimate adds a note to each link and drops the incidental ones.
                </p>
              )}
              {hiddenLinks.length > 0 && (
                <details className="disclose">
                  <summary>
                    {hiddenLinks.length} hidden link{hiddenLinks.length === 1 ? "" : "s"}
                  </summary>
                  <p className="hint" style={{ margin: "8px 0 0" }}>
                    Pages looked up along the way, links seen only in tool output, and links you removed.
                  </p>
                  <LinkRows links={hiddenLinks} hidden />
                </details>
              )}
              <details className="disclose">
                <summary>Add a link</summary>
                <form action={addLinkAction} className="form-grid" style={{ marginTop: 10 }}>
                  <input type="hidden" name="sessionId" value={id} />
                  <label className="field" style={{ gridColumn: "span 2" }}>
                    <span>URL</span>
                    <input type="url" name="url" required placeholder="https://acme.atlassian.net/browse/ACME-123" />
                  </label>
                  <label className="field">
                    <span>Type</span>
                    <select name="kind" defaultValue="">
                      <option value="">Guess from the URL</option>
                      <option value="pr">Pull request</option>
                      <option value="issue">Issue or ticket</option>
                      <option value="doc">Doc</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="field" style={{ gridColumn: "span 2" }}>
                    <span>Note (optional)</span>
                    <input type="text" name="note" maxLength={300} placeholder="How it relates to the work" />
                  </label>
                  <div>
                    <button className="btn" type="submit">
                      Add link
                    </button>
                  </div>
                </form>
              </details>
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Raw events</h2>
              <span className="sub">{events.length >= 400 ? "Latest 400" : `${events.length} events`}</span>
            </div>
            <div className="card-pad">
              <ul className="event-log">
                {events.map((e) => (
                  <li key={e.id}>
                    <span className="num muted">{fmtTime(e.ts, tz)}</span>
                    <span className="mono">{e.type}</span>
                    <span className="truncate ink2">
                      {[
                        e.tool_name,
                        e.data?.prompt ? `“${e.data.prompt}”` : null,
                        e.data?.notification_type,
                        e.data?.source,
                        e.data?.reason,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
