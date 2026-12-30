import { useWardrobe } from "../data/WardrobeProvider";
import { typeLabel } from "../data/categories";
import type { Category, Garment } from "../data/types";

/** Narrow one category down to a type ("Jeans", "Shorts"). Nothing to show when all are the same type. */
export function TypePills({ category, garments, value, onChange }: {
  category: Category;
  /** the pieces of this category */
  garments: Garment[];
  value: string | null;
  onChange: (type: string | null) => void;
}) {
  const { data } = useWardrobe();
  const count = (t: string | null) => garments.filter((g) => (g.type ?? null) === t).length;
  const types = (data?.config?.types?.[category] ?? []).filter((t) => count(t) > 0);
  if (types.length + (count(null) ? 1 : 0) < 2) return null;
  return (
    <div className="pill-scroll" role="group" aria-label="Type">
      <button className={`pill pill-sm ${value === null ? "is-on" : ""}`} aria-pressed={value === null} onClick={() => onChange(null)}>All types</button>
      {types.map((t) => (
        <button key={t} className={`pill pill-sm ${value === t ? "is-on" : ""}`} aria-pressed={value === t} onClick={() => onChange(t)}>
          {typeLabel(t)} <span className="count">({count(t)})</span>
        </button>
      ))}
    </div>
  );
}
