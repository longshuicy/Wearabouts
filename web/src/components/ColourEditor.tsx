import { useId } from "react";
import type { GarmentColor } from "../data/types";

// Common names with a matching shade: typing or picking one sets the swatch too.
const NAMED: Record<string, string> = {
  white: "#FFFFFF", cream: "#F2EAD3", beige: "#E8DCC8", tan: "#D2B48C", camel: "#C1A578", khaki: "#8A7A5C",
  brown: "#7A5230", "dark brown": "#4A2F22", rust: "#A0522D", taupe: "#9A9184",
  black: "#1A1A1A", charcoal: "#3A3A3A", grey: "#808080", "light grey": "#B8B8B8", silver: "#C0C0C0",
  navy: "#1A2A4A", "dark blue": "#22406B", blue: "#3F6FA8", "light blue": "#A9C8E4", teal: "#1F6F6A",
  "dark green": "#24382C", green: "#3F8048", "light green": "#A8D08D", "olive green": "#6B6B32", "sage green": "#94A58E",
  red: "#C2272D", burgundy: "#5C1F2B", coral: "#E87A6A", orange: "#D97742", mustard: "#C9982B", yellow: "#EBCF4A", gold: "#C5A059",
  pink: "#E3A6B4", "dusty rose": "#C08A86", magenta: "#A83A62", purple: "#6A4A8C", lavender: "#B7A9D6",
};

/** Edit a piece's colours: a swatch to pick the shade and a name for each, the main one first. */
export function ColourEditor({ colors, onChange }: { colors: GarmentColor[]; onChange: (colors: GarmentColor[]) => void }) {
  const names = useId();
  const edit = (i: number, patch: Partial<GarmentColor>) => onChange(colors.map((c, n) => (n === i ? { ...c, ...patch } : c)));
  return (
    <div className="stack-8">
      <datalist id={names}>{Object.keys(NAMED).map((n) => <option key={n} value={n} />)}</datalist>
      {colors.map((c, i) => (
        <div key={i} className="colour-row">
          <input type="color" value={c.hex} aria-label={`Shade of ${c.name || "the new colour"}`} title="Pick the shade" onChange={(e) => edit(i, { hex: e.target.value.toUpperCase() })} />
          <input
            className="field"
            list={names}
            maxLength={40}
            value={c.name}
            placeholder="e.g. dark green"
            aria-label={i === 0 ? "Main colour" : `Colour ${i + 1}`}
            onChange={(e) => {
              const name = e.target.value;
              const hex = NAMED[name.trim().toLowerCase()];
              edit(i, hex ? { name, hex } : { name });
            }}
          />
          {colors.length > 1 && (
            <button className="link-btn" onClick={() => onChange(colors.filter((_, n) => n !== i))} aria-label={`Remove ${c.name || "this colour"}`}>Remove</button>
          )}
        </div>
      ))}
      {colors.length < 5 && (
        <button className="link-btn colour-add" onClick={() => onChange([...colors, { name: "", hex: "#808080", share: colors.length ? 0.1 : 1 }])}>+ Add a colour</button>
      )}
    </div>
  );
}
