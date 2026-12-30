import { CATEGORIES } from "../data/categories";
import type { AppConfig, Garment, LaundryRules, Outfit } from "../data/types";
import { readJson } from "./storage";

/** longest: beyond this, worn clothes wait too long. keep: wash with a third left, so there is something to choose from. */
export const LAUNDRY_DEFAULTS = { load: 15, longest: 14, keep: 33 };
export type LaundrySettings = typeof LAUNDRY_DEFAULTS;

export const LOAD_KEY = "wearabouts:laundry-load"; // where the load was kept before it was saved with the plan
export const LOADS = { 10: "Small, 10 pieces", 15: "Medium, 15 pieces", 20: "Large, 20 pieces" };

/** The config with the user's own number of wears per wash. */
export function withWears(config: AppConfig, { wears = {} }: LaundryRules): AppConfig {
  return {
    ...config,
    wear_groups: Object.fromEntries(Object.entries(config.wear_groups).map(([id, g]) =>
      [id, g.wears_before_wash && wears[id] ? { ...g, wears_before_wash: wears[id] } : g])),
  };
}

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

/** How long these looks last, one a day, and how often to wash.
 * An estimate: each day takes the look whose pieces the other looks need least. */
export function laundryPace(looks: Outfit[], garments: Map<string, Garment>, config: AppConfig, { load, longest, keep }: LaundrySettings): LaundryPace {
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
  const ideal = stretch < TOO_FEW ? null : Math.max(1, Math.min(longest, Math.round(load / perDay), Math.floor(stretch * (1 - keep / 100))));
  return {
    looks: looks.length, stretch, ideal, load: Math.round((ideal ?? stretch) * perDay),
    first: CATEGORIES.find((c) => c.id === first)?.many ?? null,
  };
}

/** The pace in each kind of weather, with the user's own rules, coldest first. */
export function laundryByWeather(outfits: Outfit[], garments: Map<string, Garment>, defaults: AppConfig, own: LaundryRules) {
  const config = withWears(defaults, own);
  const savedLoad = readJson<number>(LOAD_KEY);
  const rules = { ...LAUNDRY_DEFAULTS, ...(savedLoad && savedLoad in LOADS && { load: savedLoad }), ...own };
  const looks = outfits.filter((o) => o.complete !== false);
  const rows = Object.entries(config.temperature_bands_c).map(([band, temps]) => ({
    band, temps, ...laundryPace(looks.filter((o) => o.facets.temperature?.includes(band)), garments, config, rules),
  }));
  const firsts = [...new Set(rows.filter((r) => r.ideal !== null).map((r) => r.first?.toLowerCase()).filter((f): f is string => !!f))];
  return { config, rules, rows, firsts };
}
