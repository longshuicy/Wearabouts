import { CATEGORIES } from "../data/categories";
import type { AppConfig, Garment, Outfit } from "../data/types";

/** Beyond this, worn clothes wait too long before they are washed. */
const LONGEST_WAIT = 14; // days
/** Wash with a third of the looks still clean, so there is something to choose from. */
const KEEP_CLEAN = 1 / 3;
/** With fewer days than this, the looks say too little to advise anything. */
const TOO_FEW = 3; // days

export interface LaundryPace {
  looks: number;
  /** days in a row with a clean look, before something has to be washed */
  stretch: number;
  /** days between washes; null with too few looks to say */
  ideal: number | null;
  /** pieces to wash each time at the ideal pace */
  load: number;
  /** the category that runs out first */
  first: string | null;
}

/** Wears until a piece is dirty; Infinity for what isn't washed. */
export function wearsPerWash(g: Garment, { wear_groups, default_group_by_category }: AppConfig): number {
  // The labels often put jeans under "bottoms", which are washed twice as often.
  const group = g.type === "jeans" && !g.user_set?.includes("wear_group") ? "jeans" : g.wear_group;
  return (wear_groups[group] ?? wear_groups[default_group_by_category[g.category]])?.wears_before_wash ?? Infinity;
}

/** How long these looks last, one a day, and how often to wash with `perLoad` pieces in a load.
 * An estimate: each day takes the look whose pieces the other looks need least. */
export function laundryPace(looks: Outfit[], garments: Map<string, Garment>, config: AppConfig, perLoad: number): LaundryPace {
  const wears = new Map<string, number>(); // washable pieces only
  const washable = looks.map((o) => o.garments.filter((id) => {
    const g = garments.get(id);
    const n = g ? wearsPerWash(g, config) : Infinity;
    if (n !== Infinity) wears.set(id, n);
    return n !== Infinity;
  })).filter((ids) => ids.length);
  if (!washable.length) return { looks: looks.length, stretch: 0, ideal: null, load: 0, first: null };

  const used = new Map<string, number>();
  const clean = (id: string) => (used.get(id) ?? 0) < wears.get(id)!;
  let stretch = 0;
  for (;;) {
    const left = washable.filter((ids) => ids.every(clean));
    if (!left.length) break;
    const wanted = new Map<string, number>();
    for (const ids of left) for (const id of ids) wanted.set(id, (wanted.get(id) ?? 0) + 1 / wears.get(id)!);
    const cost = (ids: string[]) => ids.reduce((sum, id) => sum + wanted.get(id)!, 0);
    const best = left.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    for (const id of best) used.set(id, (used.get(id) ?? 0) + 1);
    stretch++;
  }

  const blocked = new Map<string, number>();
  for (const ids of washable)
    for (const c of new Set(ids.filter((id) => !clean(id)).map((id) => garments.get(id)!.category))) blocked.set(c, (blocked.get(c) ?? 0) + 1);
  const first = [...blocked].sort((a, b) => b[1] - a[1])[0]?.[0];

  // What a day adds to the basket: a top is washed after every wear, jeans after every fourth.
  const perDay = washable.reduce((sum, ids) => sum + ids.reduce((s, id) => s + 1 / wears.get(id)!, 0), 0) / washable.length;
  const ideal = stretch < TOO_FEW ? null : Math.max(1, Math.min(LONGEST_WAIT, Math.round(perLoad / perDay), Math.floor(stretch * (1 - KEEP_CLEAN))));
  return {
    looks: looks.length, stretch, ideal, load: Math.round((ideal ?? stretch) * perDay),
    first: CATEGORIES.find((c) => c.id === first)?.many ?? null,
  };
}
