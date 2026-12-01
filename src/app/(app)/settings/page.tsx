import Link from "next/link";
import { requireUid } from "@/lib/auth";
import {
  checkApiKeyAction,
  deleteMachineAction,
  removeApiKeyAction,
  renameMachineAction,
  resetPricesAction,
  revokeKeyAction,
  saveApiKeyAction,
  savePricesAction,
  saveSettingsAction,
} from "@/app/actions";
import { CodeBox } from "@/components/copy";
import { ImportSnippet, NewMachineForm, RotateKeyForm, UpdateSnippet } from "@/components/key-forms";
import { sql } from "@/lib/db";
import { DEFAULT_GUIDANCE } from "@/lib/estimate";
import type { SP } from "@/lib/filters";
import { relTime } from "@/lib/format";
import { appUrl, getSettings, priceTable } from "@/lib/settings";
import { priceFor } from "@/lib/usage";
import { keyStatus } from "@/lib/api-keys";
import { LATEST_HOOK_VERSION, hookOutdated } from "@/lib/hook-version";
import { HelpButton, ResetIntrosButton } from "@/components/help";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const uid = await requireUid();
  const settings = await getSettings(uid);
  const server = appUrl();
  const prices = priceTable(settings);
  const seenModels = await sql<{ model: string }[]>`select distinct model from token_usage where user_id = ${uid} and model is not null`;
  const unpriced = seenModels.map((r) => r.model).filter((m) => !priceFor(m, prices)).sort();
  const machines = await sql<
    { id: string; name: string; hostname: string | null; os: string | null; last_seen_at: Date | null; hook_version: string | null; sessions: number; key_id: string | null; prefix: string | null; key_used: Date | null }[]
  >`select m.id, m.name, m.hostname, m.os, m.last_seen_at, m.hook_version,
      (select count(*)::int from sessions s where s.machine_id = m.id) as sessions,
      k.id as key_id, k.prefix, k.last_used_at as key_used
    from machines m
    left join lateral (select * from api_keys k where k.machine_id = m.id and k.revoked_at is null order by created_at desc limit 1) k on true
    where m.user_id = ${uid}
    order by m.created_at`;
  const keys = await keyStatus(uid);
  const keyMsg: Record<string, { tone: "green" | "red" | "neutral"; text: string }> = {
    saved: { tone: "green", text: "Key saved. Anthropic accepted it." },
    unchecked: { tone: "neutral", text: "Key saved. Anthropic couldn't be reached to check it, so the first estimate will tell." },
    format: { tone: "red", text: "That doesn't look like an Anthropic API key. They start with sk-ant-." },
    rejected: { tone: "red", text: "Anthropic rejected that key, so it wasn't saved." },
    "rejected-stored": { tone: "red", text: "Anthropic rejected your saved key. Replace it below." },
    ok: { tone: "green", text: "Your key works." },
    unreachable: { tone: "neutral", text: "Anthropic couldn't be reached. Try again in a minute." },
    removed: { tone: "neutral", text: "Your key was removed." },
  };
  const km = typeof sp.key === "string" ? keyMsg[sp.key] : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Settings <HelpButton /></div>
          <h1>Machines, estimates and time</h1>
        </div>
        {sp.saved && <span className="toast">Settings saved.</span>}
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Computers</h2>
          <span className="sub">Each computer that runs Claude Code gets its own key.</span>
        </div>
        <div className="card-pad stack">
          {machines.length > 0 && (
            <div className="table-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Computer</th>
                    <th>Key</th>
                    <th className="r">Sessions</th>
                    <th>Last seen</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {machines.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <form action={renameMachineAction} className="row" style={{ gap: 6 }}>
                          <input type="hidden" name="machineId" value={m.id} />
                          <input type="text" name="name" defaultValue={m.name} aria-label="Computer name" style={{ maxWidth: 220 }} />
                          <button className="btn ghost sm" type="submit">
                            Rename
                          </button>
                        </form>
                        <div className="sub">{[m.hostname, m.os].filter(Boolean).join(" · ") || "Not connected yet"}</div>
                        {m.last_seen_at && (
                          <div className="sub">
                            Hook {m.hook_version ?? "version unknown"}{" "}
                            {hookOutdated(m.hook_version) ? (
                              <a className="badge" href="#update-hook">
                                update to {LATEST_HOOK_VERSION}
                              </a>
                            ) : (
                              <span className="badge green">up to date</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        {m.prefix ? (
                          <>
                            <span className="mono">{m.prefix}…</span>
                            <div className="sub">used {relTime(m.key_used)}</div>
                          </>
                        ) : (
                          <span className="badge red">No active key</span>
                        )}
                      </td>
                      <td className="r">{m.sessions}</td>
                      <td>{relTime(m.last_seen_at)}</td>
                      <td>
                        <details className="disclose">
                          <summary className="small">Manage</summary>
                          <div className="stack" style={{ marginTop: 10, gap: 10, minWidth: 260 }}>
                            <RotateKeyForm machineId={m.id} server={server} />
                            {m.key_id && (
                              <form action={revokeKeyAction}>
                                <input type="hidden" name="keyId" value={m.key_id} />
                                <button className="btn sm danger" type="submit">
                                  Revoke key
                                </button>
                              </form>
                            )}
                            <form action={deleteMachineAction} className="row" style={{ gap: 6 }}>
                              <input type="hidden" name="machineId" value={m.id} />
                              <input type="text" name="confirm" placeholder="type delete" aria-label="Type delete to confirm" style={{ maxWidth: 120 }} />
                              <button className="btn sm danger" type="submit">
                                Delete with sessions
                              </button>
                            </form>
                          </div>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <NewMachineForm server={server} />
          <details className="disclose" id="update-hook" open={machines.some((m) => m.last_seen_at && hookOutdated(m.hook_version))}>
            <summary className="small">Update the hook on a computer</summary>
            <div style={{ marginTop: 10 }}>
              <UpdateSnippet server={server} />
            </div>
          </details>
          <details className="disclose">
            <summary className="small">Import past sessions from a computer</summary>
            <div style={{ marginTop: 10 }}>
              <ImportSnippet server={server} />
            </div>
          </details>
          <details className="disclose">
            <summary className="small">Uninstall from a computer</summary>
            <div style={{ marginTop: 10 }}>
              <div className="stack" style={{ gap: 8 }}>
                <span className="hint">macOS / Linux</span>
                <CodeBox code="node ~/.agent-time-tracker/install.mjs --uninstall" />
                <span className="hint">Windows (PowerShell)</span>
                <CodeBox code="node $HOME\.agent-time-tracker\install.mjs --uninstall" />
                <span className="hint">Add --purge to also delete the saved key.</span>
              </div>
            </div>
          </details>
        </div>
      </section>

      <section className="card section" id="api-key">
        <div className="card-head">
          <div>
            <h2>Your Anthropic API key</h2>
            <div className="sub">Used only for your own sessions when estimates and titles run on this server.</div>
          </div>
          {keys.source === "user" && <span className="badge green">Saved</span>}
        </div>
        <div className="card-pad stack">
          {km && <div className={`callout ${km.tone === "neutral" ? "" : km.tone}`}>{km.text}</div>}
          {keys.source === "user" ? (
            <div className="spread">
              <div>
                <div className="mono">sk-ant-…{keys.hint}</div>
                <div className="hint">
                  Added {relTime(keys.updatedAt)}
                  {keys.checkedAt && (keys.checkError ? ` · last check failed: ${keys.checkError}` : ` · checked ${relTime(keys.checkedAt)}`)}
                </div>
              </div>
              <div className="row">
                <form action={checkApiKeyAction}>
                  <button className="btn sm" type="submit">
                    Check it
                  </button>
                </form>
                <form action={removeApiKeyAction}>
                  <button className="btn ghost sm" type="submit">
                    Remove
                  </button>
                </form>
              </div>
            </div>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              {keys.sharedAvailable
                ? "You have no key of your own, so the app's shared key is used for your sessions. Add yours to have them billed to your own account."
                : "Add a key to run estimates and titles on this server. Without one, choose “On each computer” below to use your Claude subscription instead."}
            </p>
          )}
          <form action={saveApiKeyAction} className="row" style={{ alignItems: "end" }}>
            <label className="field" style={{ flex: 1, minWidth: 220 }}>
              <span>{keys.source === "user" ? "Replace with a new key" : "API key"}</span>
              <input type="password" name="apiKey" placeholder="sk-ant-…" autoComplete="off" spellCheck={false} required className="mono" />
            </label>
            <button className="btn primary" type="submit">
              Save key
            </button>
          </form>
          <p className="hint" style={{ margin: 0 }}>
            The key is checked with Anthropic, then stored encrypted. It is never shown again or sent to your browser, only its last four characters. Other
            users can&apos;t see or use it. Create one in the Anthropic Console under API keys.
          </p>
        </div>
      </section>

      <form action={saveSettingsAction} className="stack section">
        <section className="card">
          <div className="card-head">
            <h2>Developer-time estimates</h2>
          </div>
          <div className="card-pad stack">
            <div className="field">
              <span className="label">Where estimates run</span>
              <div className="stack" style={{ gap: 10 }}>
                <label className="check" style={{ alignItems: "flex-start" }}>
                  <input type="radio" name="estimateMode" value="server" defaultChecked={settings.estimateMode === "server"} />
                  <span>
                    <strong>On this server</strong> with an Anthropic API key.{" "}
                    {keys.source === "user" ? (
                      <span className="badge green">your key …{keys.hint}</span>
                    ) : keys.source === "shared" ? (
                      <span className="badge neutral">app&apos;s shared key</span>
                    ) : (
                      <span className="badge red">no key yet</span>
                    )}
                    <div className="hint">
                      Runs as soon as a session ends. Billed to {keys.source === "shared" ? "the app's shared key" : "your key"}.{" "}
                      <a href="#api-key">Manage your key</a>
                    </div>
                  </span>
                </label>
                <label className="check" style={{ alignItems: "flex-start" }}>
                  <input type="radio" name="estimateMode" value="local" defaultChecked={settings.estimateMode === "local"} />
                  <span>
                    <strong>On each computer</strong> with Claude Code.
                    <div className="hint">
                      The hook runs <code>claude -p</code> in the background after a session ends, using your Claude subscription. No API key needed.
                    </div>
                  </span>
                </label>
                <label className="check">
                  <input type="radio" name="estimateMode" value="off" defaultChecked={settings.estimateMode === "off"} />
                  <span>
                    <strong>Off</strong>
                  </span>
                </label>
              </div>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>Server model</span>
                <input type="text" name="estimateModel" defaultValue={settings.estimateModel} className="mono" />
              </label>
              <label className="field">
                <span>Claude Code model (local)</span>
                <input type="text" name="localClaudeModel" defaultValue={settings.localClaudeModel} placeholder="Claude Code’s default" className="mono" />
              </label>
            </div>
            <label className="field">
              <span>Who is the “developer”?</span>
              <textarea name="estimateGuidance" rows={3} defaultValue={settings.estimateGuidance} placeholder={DEFAULT_GUIDANCE} />
              <span className="hint">Guides every estimate. A project can set its own. Leave empty for the default shown.</span>
            </label>
            <label className="check">
              <input type="checkbox" name="uploadTranscripts" defaultChecked={settings.uploadTranscripts} /> Upload session transcripts (needed for
              estimates)
            </label>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Time</h2>
          </div>
          <div className="card-pad form-grid">
            <label className="field">
              <span>Time zone</span>
              <input type="text" name="timezone" defaultValue={settings.timezone} className="mono" />
              <span className="hint">Decides where days start and end in reports.</span>
            </label>
            <label className="field">
              <span>Idle cutoff (minutes)</span>
              <input type="number" name="idleCutoffMinutes" min={1} max={480} defaultValue={settings.idleCutoffMinutes} />
              <span className="hint">Default for projects without their own.</span>
            </label>
            <label className="field">
              <span>Close quiet sessions after (minutes)</span>
              <input type="number" name="staleAfterMinutes" min={5} max={1440} defaultValue={settings.staleAfterMinutes} />
              <span className="hint">For sessions that never sent a SessionEnd.</span>
            </label>
          </div>
        </section>
        <div>
          <button className="btn primary" type="submit">
            Save settings
          </button>
        </div>
      </form>

      <form action={savePricesAction} className="card section" id="prices">
        <div className="card-head">
          <div>
            <h2>Tokens and API cost</h2>
            <div className="sub">
              Off by default, and only for you. While it&apos;s on, token counts are read from your transcripts and shown beside the time. The cost is what the same
              tokens would cost on the Anthropic API, in US dollars per million tokens. A Claude subscription is billed differently, so treat it as a yardstick.
            </div>
          </div>
        </div>
        <div className="card-pad stack">
          <label className="check">
            <input type="checkbox" name="trackTokens" defaultChecked={settings.trackTokens} /> Track token usage
          </label>
          {!settings.trackTokens && (
            <p className="hint" style={{ margin: 0 }}>
              Nothing about tokens is collected while this is off. Turning it on fills in your past sessions from the transcripts already stored here, and the hook
              starts sending counts after its next turn.
            </p>
          )}
          {settings.trackTokens && (
          <>
          <label className="check">
            <input type="checkbox" name="showCost" defaultChecked={settings.showCost} /> Show the estimated API cost next to token counts
          </label>
          {unpriced.length > 0 && (
            <div className="callout small">
              No price yet for {unpriced.map((m, i) => (
                <span key={m}>
                  {i > 0 && ", "}
                  <span className="mono">{m}</span>
                </span>
              ))}
              . Add a row for it below; its tokens are left out of the cost until then.
            </div>
          )}
          <input type="hidden" name="rows" value={prices.length + 3} />
          <details className="disclose" open={unpriced.length > 0 || !!settings.tokenPrices}>
            <summary>
              Price table, {prices.length} models{settings.tokenPrices ? ", changed by you" : ", API list prices"}
            </summary>
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table className="ledger price-table">
              <thead>
                <tr>
                  <th>Model id starts with</th>
                  <th className="r">Input</th>
                  <th className="r">Output</th>
                  <th className="r">Cache write 5 min</th>
                  <th className="r">Cache write 1 h</th>
                  <th className="r">Cache read</th>
                </tr>
              </thead>
              <tbody>
                {[...prices, null, null, null].map((p, i) => (
                  <tr key={i}>
                    <td>
                      <input type="text" name={`model_${i}`} defaultValue={p?.model ?? ""} placeholder={p ? undefined : "claude-…"} className="mono" aria-label="Model id prefix" />
                    </td>
                    {(
                      [
                        ["input", p?.input],
                        ["output", p?.output],
                        ["cw5", p?.cacheWrite5m],
                        ["cw1", p?.cacheWrite1h],
                        ["cr", p?.cacheRead],
                      ] as const
                    ).map(([k, v]) => (
                      <td key={k} className="r">
                        <input type="number" name={`${k}_${i}`} defaultValue={v ?? ""} step="any" min={0} aria-label={k} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            The longest matching prefix wins, so <span className="mono">claude-opus-4</span> covers dated ids like <span className="mono">claude-opus-4-20250514</span> while{" "}
            <span className="mono">claude-opus-4-8</span> has its own row. Clear a model to remove its row. Left empty, cache prices follow the usual multiples of the input
            price (1.25×, 2× and 0.1×). {settings.tokenPrices ? "You have changed this table." : "These are the API list prices from November 2026."}
          </p>
          </details>
          </>
          )}
          <div className="row">
            <button className="btn primary" type="submit">
              Save
            </button>
            {settings.trackTokens && settings.tokenPrices && (
              <button className="btn" type="submit" formAction={resetPricesAction} formNoValidate>
                Reset to list prices
              </button>
            )}
          </div>
        </div>
      </form>

      <section className="card section" id="logs">
        <div className="card-head">
          <h2>Logs</h2>
          <span className="sub">What the server did with each computer’s events, estimates and sign-ins. Search by Claude session id or filter by computer.</span>
        </div>
        <div className="card-pad">
          <Link className="btn" href="/settings/logs">
            Open logs
          </Link>
        </div>
      </section>

      <section className="card section">
        <div className="card-head">
          <h2>Help</h2>
          <span className="sub">Each page has a short intro the first time you open it. The ? next to a page title shows it again.</span>
        </div>
        <div className="card-pad">
          <ResetIntrosButton />
        </div>
      </section>
    </>
  );
}
