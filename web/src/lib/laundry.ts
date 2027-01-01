import { CATEGORIES } from "../data/categories";
import type { AppConfig, Garment, LaundryRules, Outfit, WashLog } from "../data/types";
import { addDays } from "./dates";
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

/** The user's rules, with the defaults for the rest. */
export function laundryRules(own: LaundryRules) {
  const savedLoad = readJson<number>(LOAD_KEY);
  return { ...LAUNDRY_DEFAULTS, ...(savedLoad && savedLoad in LOADS && { load: savedLoad }), ...own };
}

/** The pace in each kind of weather, with the user's own rules, coldest first. */
export function laundryByWeather(outfits: Outfit[], garments: Map<string, Garment>, defaults: AppConfig, own: LaundryRules) {
  const config = withWears(defaults, own);
  const rules = laundryRules(own);
  const looks = outfits.filter((o) => o.complete !== false);
  const rows = Object.entries(config.temperature_bands_c).map(([band, temps]) => ({
    band, temps, ...laundryPace(looks.filter((o) => o.facets.temperature?.includes(band)), garments, config, rules),
  }));
  const firsts = [...new Set(rows.filter((r) => r.ideal !== null).map((r) => r.first?.toLowerCase()).filter((f): f is string => !!f))];
  return { config, rules, rows, firsts };
}

// ---------------------------------------------------------------- the hamper

/** How far back wears count; anything older is taken as washed. */
export const WORN_DAYS = 60;

export interface Hamper {
  /** pieces that need a wash, in the order they went in */
  dirty: string[];
  /** worn, but good for more wears before the wash */
  again: { id: string; left: number; of: number }[];
  /** piece → the days it was worn since its last wash */
  wears: Map<string, string[]>;
  /** dirty piece → the day it went in */
  since: Map<string, string>;
}

/** What is waiting to be washed, from what was worn each day (oldest first). */
export function hamper(days: [string, string[]][], garments: Map<string, Garment>, config: AppConfig, wash: WashLog): Hamper {
  const wears = new Map<string, string[]>();
  const dirty: string[] = [];
  const since = new Map<string, string>();
  const limit = (id: string) => wearsPerWash(garments.get(id)!, config);
  for (const [date, ids] of days) {
    for (const id of new Set(ids)) {
      if (!garments.has(id) || limit(id) === Infinity) continue;
      if (wash.washed[id] >= date || wash.unworn[date]?.includes(id)) continue;
      const worn = [...(wears.get(id) ?? []), date];
      wears.set(id, worn);
      if (worn.length === limit(id)) {
        dirty.push(id);
        since.set(id, date);
      }
    }
  }
  const added = Object.keys(wash.added ?? {}).filter((id) => garments.has(id));
  dirty.push(...added.filter((id) => !dirty.includes(id)));
  for (const id of added) if (!since.has(id)) since.set(id, wash.added![id]);
  const again = [...wears].filter(([id, w]) => w.length < limit(id) && !added.includes(id)).map(([id, w]) => ({ id, left: limit(id) - w.length, of: limit(id) }));
  return { dirty, again, wears, since };
}

/** How many more times a piece can be worn before it needs a wash, as of today: the one thing that decides
 * whether the plan can use it. 0 in the hamper; Infinity for what is never washed. */
export function wearsLeft(days: [string, string[]][], garments: Map<string, Garment>, config: AppConfig, wash: WashLog) {
  const { wears } = hamper(days, garments, config, wash);
  return (id: string, date: string): number => {
    const g = garments.get(id);
    if (!g) return Infinity;
    if ((wash.added?.[id] ?? "9999") <= date) return 0; // put in by hand
    return Math.max(0, wearsPerWash(g, config) - (wears.get(id)?.length ?? 0));
  };
}

/** Whether to ask if the laundry was done: something has been in the hamper for the longest wait. */
export function laundryOverdue({ since }: Hamper, wash: WashLog, longest: number, today: string): boolean {
  const waited = (from: string) => addDays(from, longest) <= today;
  return [...since.values()].some(waited) && (!wash.asked || waited(wash.asked));
}

const recent = <T,>(rec: Record<string, T>, keep: (key: string, value: T) => boolean) =>
  Object.fromEntries(Object.entries(rec).filter(([k, v]) => keep(k, v)));

/** These pieces were washed today: everything worn up to yesterday is clean again. */
export function washPieces(wash: WashLog, ids: string[], today: string): WashLog {
  const oldest = addDays(today, -WORN_DAYS);
  const yesterday = addDays(today, -1);
  const added = { ...wash.added };
  for (const id of ids) delete added[id];
  // A piece put in the hamper after today's look was worn: that wear is washed out too.
  const covered = (id: string) => (wash.added?.[id] && wash.added[id] > today ? today : yesterday);
  return {
    ...wash,
    added,
    washed: { ...recent(wash.washed, (_, d) => d >= oldest), ...Object.fromEntries(ids.map((id) => [id, covered(id)])) },
    unworn: recent(wash.unworn, (d) => d >= oldest),
  };
}

/** This piece wasn't worn on that day after all. */
export const notWorn = (wash: WashLog, id: string, date: string): WashLog =>
  ({ ...wash, unworn: { ...wash.unworn, [date]: [...(wash.unworn[date] ?? []), id] } });

/** Put these pieces in the hamper by hand. No look has them from that day until they are washed. */
export const addToHamper = (wash: WashLog, ids: string[], from: string): WashLog =>
  ({ ...wash, added: { ...wash.added, ...Object.fromEntries(ids.map((id) => [id, from])) } });

/** Take a piece out of the hamper unwashed. One that is there for its wears loses the last of them, so it has one left. */
export function takeOut(wash: WashLog, id: string, worn: string[], limit: number): WashLog {
  const added = { ...wash.added };
  delete added[id];
  return worn.slice(limit - 1).reduce<WashLog>((w, date) => notWorn(w, id, date), { ...wash, added });
}

export type Pile = "darks" | "lights" | "colours";

/** Which pile a piece goes in, by the colour there is most of. */
export function pileOf(g: Garment): Pile {
  const main = g.colors.reduce<Garment["colors"][number] | null>((a, c) => (!a || (c.share || 0) > (a.share || 0) ? c : a), null);
  if (!main || !/^#[0-9a-f]{6}$/i.test(main.hex)) return "colours";
  const rgb = [1, 3, 5].map((i) => parseInt(main.hex.slice(i, i + 2), 16) / 255);
  const [max, min] = [Math.max(...rgb), Math.min(...rgb)];
  const light = (max + min) / 2;
  return light < 0.3 ? "darks" : light > 0.72 && max - min < 0.25 ? "lights" : "colours";
}
