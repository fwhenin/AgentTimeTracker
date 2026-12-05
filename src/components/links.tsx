import { toggleLinkAction } from "@/app/actions";
import { Icon } from "@/components/icons";
import { HOW_LABEL, KIND_LABEL, type LinkKind } from "@/lib/links";
import type { SessionLink } from "@/lib/session-links";

const KIND_ICON: Record<LinkKind, keyof typeof Icon> = { pr: "pr", issue: "issue", doc: "doc", other: "link" };

export function LinkIcon({ kind, size = 15 }: { kind: LinkKind; size?: number }) {
  const I = Icon[KIND_ICON[kind]];
  return (
    <span className={`link-kind k-${kind}`} title={KIND_LABEL[kind]}>
      <I width={size} height={size} />
    </span>
  );
}

function Anchor({ l, children, className }: { l: SessionLink; children: React.ReactNode; className?: string }) {
  if (!l.url) return <span className={className}>{children}</span>;
  return (
    <a className={className} href={l.url} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** The session page's list: one row per link, with its note and how it showed up. */
export function LinkRows({ links, hidden }: { links: SessionLink[]; hidden?: boolean }) {
  return (
    <ul className="link-list">
      {links.map((l) => (
        <li key={l.id} className={hidden ? "is-hidden" : undefined}>
          <LinkIcon kind={l.kind} />
          <div style={{ minWidth: 0 }}>
            <Anchor l={l} className="link-title">
              {l.title || l.label}
            </Anchor>
            <div className="sub">
              {l.title && l.title.toLowerCase() !== l.label.toLowerCase() && (
                <>
                  <span className="mono">{l.label}</span> ·{" "}
                </>
              )}
              {l.note ? <span className="ink2">{l.note}</span> : <span>{HOW_LABEL[l.how]}</span>}
            </div>
            {!l.url && <div className="hint">No link yet: add an issue link pattern on the project to open it.</div>}
          </div>
          <form action={toggleLinkAction}>
            <input type="hidden" name="linkId" value={l.id} />
            <input type="hidden" name="dismiss" value={hidden ? "0" : "1"} />
            <button className="btn ghost sm" type="submit" aria-label={hidden ? `Show ${l.label}` : `Remove ${l.label}`}>
              {hidden ? "Show" : "Remove"}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

/** Compact chips for tables: the first few links, then a count. */
export function LinkChips({ links, max = 3 }: { links: SessionLink[]; max?: number }) {
  if (!links.length) return null;
  return (
    <div className="link-chips">
      {links.slice(0, max).map((l) => (
        <Anchor key={l.id} l={l} className="chip link-chip">
          <LinkIcon kind={l.kind} size={12} />
          <span className="truncate" title={[l.title, l.note].filter(Boolean).join(" · ") || undefined}>
            {l.label}
          </span>
        </Anchor>
      ))}
      {links.length > max && <span className="chip muted">+{links.length - max}</span>}
    </div>
  );
}
