import { tok, tokFull, usd } from "@/lib/format";
import { cacheWrite, inputAll, tokensAll, type TokenTotals } from "@/lib/usage";

/**
 * Token usage for a period, project or session: four counts and, optionally, what the
 * same tokens would cost on the API. The bar under the counts shows how the total
 * splits, which is mostly cache reads in a long Claude Code session.
 */
export function TokenPanel({
  t,
  showCost,
  title = "Tokens",
  note,
  extra,
}: {
  t: TokenTotals;
  showCost: boolean;
  title?: string;
  note?: React.ReactNode;
  extra?: React.ReactNode;
}) {
  const all = tokensAll(t);
  const parts = [
    { k: "out", label: "Output", v: t.output, hint: "Written by the model" },
    { k: "in", label: "Fresh input", v: t.input, hint: "Read without the cache" },
    { k: "cw", label: "Cache writes", v: cacheWrite(t), hint: "Read once and stored in the cache" },
    { k: "cr", label: "Cache reads", v: t.cacheRead, hint: "Read again from the cache, at a fraction of the price" },
  ];
  return (
    <section className="card token-card">
      <div className="card-head">
        <div>
          <h2>{title}</h2>
          <div className="sub">
            {all ? (
              <>
                <span title={`${tokFull(all)} tokens`}>{tok(all)}</span> in total · <span title={`${tokFull(inputAll(t))} tokens`}>{tok(inputAll(t))}</span> read,{" "}
                <span title={`${tokFull(t.output)} tokens`}>{tok(t.output)}</span> written
              </>
            ) : (
              "No token usage recorded yet"
            )}
            {note && <> · {note}</>}
          </div>
        </div>
        {extra}
      </div>
      <div className="token-body">
        <div className="token-grid">
          {parts.map((p) => (
            <div key={p.k} className={`tstat t-${p.k}`} title={`${p.hint}: ${tokFull(p.v)} tokens`}>
              <div className="l">
                <i aria-hidden="true" />
                {p.label}
              </div>
              <div className="v">{tok(p.v)}</div>
            </div>
          ))}
          {showCost && (
            <div className="tstat t-cost" title="What these tokens would cost at the API prices in Settings. A subscription is billed differently.">
              <div className="l">API cost, est.</div>
              <div className="v">{usd(t.costUsd)}</div>
              {t.unpricedTokens > 0 && <div className="n">{tok(t.unpricedTokens)} tokens have no price</div>}
            </div>
          )}
        </div>
        {all > 0 && (
          <div className="token-bar" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round((p.v * 100) / all)}%`).join(", ")}>
            {parts.map((p) => (p.v > 0 ? <span key={p.k} className={`t-${p.k}`} style={{ flexGrow: p.v }} /> : null))}
          </div>
        )}
      </div>
    </section>
  );
}

/** A compact total for table cells; the tooltip splits it. */
export function TokenCell({ t }: { t: Pick<TokenTotals, "input" | "output" | "cacheWrite5m" | "cacheWrite1h" | "cacheRead"> }) {
  const read = inputAll(t);
  if (!read && !t.output) return <span className="muted">–</span>;
  return (
    <span title={`${tokFull(read)} read (input and cache), ${tokFull(t.output)} output`}>
      {tok(read + t.output)}
    </span>
  );
}
