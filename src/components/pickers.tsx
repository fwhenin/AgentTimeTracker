import { SWATCHES } from "@/lib/format";
import type { TagLite } from "@/lib/lookups";

export function SwatchPicker({ name = "color", value = "sage" }: { name?: string; value?: string }) {
  return (
    <div className="pick" role="radiogroup" aria-label="Colour">
      {SWATCHES.map((s) => (
        <label key={s} title={s}>
          <input type="radio" name={name} value={s} defaultChecked={s === value} />
          <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${s})` }}>
            <span className="sw" />
            {s}
          </span>
        </label>
      ))}
    </div>
  );
}

export function TagPicker({ tags, selected = [], name = "tags" }: { tags: TagLite[]; selected?: string[]; name?: string }) {
  if (!tags.length) return <span className="hint">No tags yet. Create them with the Tags button on the Projects page.</span>;
  return (
    <div className="pick">
      {tags.map((t) => (
        <label key={t.id}>
          <input type="checkbox" name={name} value={t.id} defaultChecked={selected.includes(t.id)} />
          <span className="chip" style={{ ["--swatch" as string]: `var(--sw-${t.color})` }}>
            <span className="sw" />
            {t.name}
          </span>
        </label>
      ))}
    </div>
  );
}
