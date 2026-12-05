"use client";

import { useState } from "react";
import { addIssuePatternAction } from "@/app/actions";
import { ISSUE_PRESETS } from "@/lib/links";

/** Add an issue link pattern, starting from a common tracker's URL shape. */
export function IssuePatternForm({ projectId }: { projectId: string }) {
  const [preset, setPreset] = useState(ISSUE_PRESETS[0].id);
  const [url, setUrl] = useState(ISSUE_PRESETS[0].url);
  const p = ISSUE_PRESETS.find((x) => x.id === preset);
  const keyed = /\{key\}|\{prefix\}/.test(url);
  return (
    <form action={addIssuePatternAction} className="form-grid" style={{ borderTop: "1px solid var(--rule)", paddingTop: 14 }}>
      <input type="hidden" name="projectId" value={projectId} />
      <label className="field">
        <span>Tracker</span>
        <select
          value={preset}
          onChange={(e) => {
            setPreset(e.target.value);
            const next = ISSUE_PRESETS.find((x) => x.id === e.target.value);
            if (next) setUrl(next.url);
          }}
        >
          {ISSUE_PRESETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.example})
            </option>
          ))}
          <option value="custom">Other tracker</option>
        </select>
      </label>
      <label className="field" style={{ gridColumn: "span 2" }}>
        <span>Link pattern</span>
        <input type="text" name="url" value={url} onChange={(e) => setUrl(e.target.value)} required spellCheck={false} className="mono" />
        <span className="hint">
          {p ? "Replace the example site and names with yours. " : ""}
          <code>{"{key}"}</code> is a key like ACME-123, <code>{"{num}"}</code> a number written as #42.
        </span>
      </label>
      {keyed && (
        <label className="field">
          <span>Key prefixes (optional)</span>
          <input type="text" name="prefixes" placeholder="ACME, OPS" spellCheck={false} />
          <span className="hint">Only keys starting with these. Empty: any key.</span>
        </label>
      )}
      <div>
        <button className="btn" type="submit">
          Add pattern
        </button>
      </div>
    </form>
  );
}
