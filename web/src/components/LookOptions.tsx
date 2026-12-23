import type { Look } from "../data/types";

const LOOKS: { id: Look; text: string }[] = [
  { id: "ironed", text: "Iron out wrinkles" },
  { id: "neat", text: "Lay sleeves and legs straight" },
  { id: "crisp", text: "Crisp, sharp finish" },
];

/** What an enhanced picture should look like; each option adds a paragraph to the AI's instructions. */
export function LookOptions({ value, disabled, onChange }: { value: Look[]; disabled: boolean; onChange: (look: Look[]) => void }) {
  return (
    <div className="look-options" role="group" aria-label="Look of the enhanced picture">
      {LOOKS.map(({ id, text }) => (
        <label key={id} className="row small">
          <input
            type="checkbox"
            checked={value.includes(id)}
            disabled={disabled}
            onChange={(e) => onChange(LOOKS.map((l) => l.id).filter((l) => (l === id ? e.target.checked : value.includes(l))))}
          />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}
