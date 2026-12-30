import { useState } from "react";
import { CATEGORIES } from "../data/categories";
import type { Category, Garment } from "../data/types";
import type { LookCheck } from "../lib/api";
import { capitalize } from "../lib/dates";
import { GarmentArt } from "./FlatLay";
import { TypePills } from "./TypePills";
import { Sheet } from "./Sheet";

/** Swapping this piece, or adding one of this category. */
export interface PickFor {
  swap?: Garment;
  category?: Category;
}

/** Choose a piece for a look: the ones that go with the rest first, then everything else you own
 * with what is odd about it. */
export function PiecePicker({ pick, matches, error, garments, usedUp, onPick, onClose }: {
  pick: PickFor;
  /** best first; null while loading */
  matches: LookCheck["matches"] | null;
  error: string | null;
  garments: Map<string, Garment>;
  /** why the piece would go over its wear limit, if it would */
  usedUp: (g: Garment) => string | null;
  onPick: (g: Garment) => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState<Category | null>(pick.swap?.category ?? pick.category ?? null);
  const [type, setType] = useState<string | null>(null);
  const choose = (c: Category | null) => {
    setCategory(c);
    setType(null);
  };
  const all = (matches ?? []).flatMap((m) => {
    const g = garments.get(m.id);
    return g ? [{ g, why: [...m.problems, usedUp(g)].filter((x): x is string => !!x) }] : [];
  });
  const inCategory = all.filter((x) => !category || x.g.category === category);
  const shown = inCategory.filter((x) => !type || x.g.type === type);
  const good = shown.filter((x) => !x.why.length);
  const odd = shown.filter((x) => x.why.length);

  const tiles = (list: typeof all) => (
    <div className="garment-grid picker-grid">
      {list.map(({ g, why }) => (
        <button key={g.id} className="garment-tile" onClick={() => onPick(g)}>
          <div className="garment-tile-art"><GarmentArt g={g} small /></div>
          <span className="small">{g.name}</span>
          {why.length > 0 && <span className="tiny muted">{capitalize(why.join("; "))}</span>}
        </button>
      ))}
    </div>
  );

  return (
    <Sheet title={pick.swap ? "Swap for" : "Add a piece"} onClose={onClose}>
      {pick.swap && <p className="small muted">Instead of {pick.swap.name}</p>}
      <div className="pill-row" role="group" aria-label="Category">
        <button className={`pill pill-sm ${category ? "" : "is-on"}`} aria-pressed={!category} onClick={() => choose(null)}>All</button>
        {CATEGORIES.filter((c) => all.some((x) => x.g.category === c.id)).map((c) => (
          <button key={c.id} className={`pill pill-sm ${category === c.id ? "is-on" : ""}`} aria-pressed={category === c.id} onClick={() => choose(c.id)}>{c.many}</button>
        ))}
      </div>
      {category && <TypePills category={category} garments={inCategory.map((x) => x.g)} value={type} onChange={setType} />}
      {!matches ? (
        error ? <p className="notice" role="alert">{error}</p> : <p className="loading small">Finding what goes with it…</p>
      ) : !shown.length ? (
        <p className="empty-box">Nothing else here in your wardrobe.</p>
      ) : (
        <>
          {good.length > 0 && <section className="stack-8"><h3 className="eyebrow">Best matches first</h3>{tiles(good)}</section>}
          {odd.length > 0 && <section className="stack-8"><h3 className="eyebrow">Doesn’t quite fit, but you can</h3>{tiles(odd)}</section>}
        </>
      )}
    </Sheet>
  );
}
