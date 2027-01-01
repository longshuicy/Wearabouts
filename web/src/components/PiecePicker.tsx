import { useState } from "react";
import { CATEGORIES } from "../data/categories";
import type { Category, Garment } from "../data/types";
import type { LookCheck } from "../lib/api";
import { capitalize } from "../lib/dates";
import { matcher } from "../lib/search";
import { GarmentArt } from "./FlatLay";
import { CategoryIcon } from "./Icons";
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
  /** why the piece can't be worn on the look's days: it needs a wash, or is on too often */
  usedUp: (g: Garment) => string | null;
  onPick: (g: Garment) => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState<Category | null>(pick.swap?.category ?? pick.category ?? null);
  const [type, setType] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const choose = (c: Category | null) => {
    setCategory(c);
    setType(null);
  };
  const all = (matches ?? []).flatMap((m) => {
    const g = garments.get(m.id);
    return g ? [{ g, why: [...m.problems, usedUp(g)].filter((x): x is string => !!x) }] : [];
  });
  const inCategory = all.filter((x) => !category || x.g.category === category);
  const matching = matcher(search);
  const found = all.filter((x) => matching(x.g)); // in every category
  const shown = found.filter((x) => (!category || x.g.category === category) && (!type || x.g.type === type));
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
    <Sheet title={pick.swap ? "Swap for" : "Add a piece"} onClose={onClose} large>
      {pick.swap && <p className="small muted">Instead of {pick.swap.name}</p>}
      <input className="field search" type="search" aria-label="Search your pieces" placeholder="Search, e.g. black wool or summer dress" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="pill-row" role="group" aria-label="Category">
        <button className={`pill pill-sm ${category ? "" : "is-on"}`} aria-pressed={!category} onClick={() => choose(null)}>All</button>
        {CATEGORIES.filter((c) => all.some((x) => x.g.category === c.id)).map((c) => (
          <button key={c.id} className={`pill pill-sm ${category === c.id ? "is-on" : ""}`} aria-pressed={category === c.id} aria-label={c.many} data-tip={category === c.id ? undefined : c.many} onClick={() => choose(c.id)}><CategoryIcon category={c.id} />{category === c.id && c.many}</button>
        ))}
      </div>
      {category && <TypePills category={category} garments={inCategory.map((x) => x.g)} value={type} onChange={setType} />}
      {!matches ? (
        error ? <p className="notice" role="alert">{error}</p> : <p className="loading small">Finding what goes with it…</p>
      ) : !shown.length ? (
        <div className="empty-box">
          {search.trim() ? `Nothing here matches “${search.trim()}”.` : "Nothing else here in your wardrobe."}
          {search.trim() && found.length > 0 && <div><button className="text-btn" onClick={() => choose(null)}>Show {found.length} in all categories</button></div>}
        </div>
      ) : (
        <>
          {good.length > 0 && <section className="stack-8"><h3 className="eyebrow">Best matches first</h3>{tiles(good)}</section>}
          {odd.length > 0 && <section className="stack-8"><h3 className="eyebrow">Doesn’t quite fit, but you can</h3>{tiles(odd)}</section>}
        </>
      )}
    </Sheet>
  );
}
