// Weekly planner. Runs in the browser over one week from Monday, weekdays only unless the weekend is switched on.
// Two rules (docs/laundry.md). Laundry: a garment is only planned while it has wears left before its wash.
// Variety: it appears at most `weekly_limit` times in the week (config wear_groups).
// Looks the user chose are never moved, so those can break either: see wearConflicts and warnings.
import type { AppConfig, Garment, Outfit } from "../data/types";
import { addDays, capitalize, isWeekend, longWeekday, mondayOf, nextDays, weekdayOf, type Weekday } from "../lib/dates";
import type { DayWeather } from "../weather/openMeteo";

export type DayStatus = "locked" | "picked" | "planned" | "empty" | "skipped";

export interface PlannedDay {
  date: string;
  occasion: string; // occasion id
  weather: DayWeather | undefined;
  outfit: Outfit | null;
  status: DayStatus;
  /** set when the pick needed a relaxed rule, e.g. a related occasion */
  compromise: string | null;
  past: boolean;
  /** set when the day is empty: the limiting constraint in plain words */
  reason: string | null;
  /** valid outfits for this day given the rest of the week, best first (for Swap / Something else) */
  ranked: Outfit[];
}

export interface Plan {
  days: PlannedDay[];
  warnings: string[];
}

export interface PlanInput {
  /** the Monday the week starts on */
  start: string;
  /** days before this have passed: they keep the look they had */
  today: string;
  /** the week before, already planned, so this one doesn't repeat it */
  before?: PlannedDay[];
  /** plan Saturday and Sunday too */
  weekend: boolean;
  outfits: Outfit[];
  garments: Map<string, Garment>;
  config: AppConfig;
  routine: Record<Weekday, string>;
  special: Record<string, string>;
  locks: Record<string, string>;
  picks: Record<string, string>;
  /** days that need no outfit: they get none, and use up nothing */
  skipped: string[];
  /** how often a piece can still be worn from today on before it needs a wash; planned days use these up */
  wearsLeft: (garment: string, date: string) => number;
  /** the look each passed day had */
  shown: Record<string, string>;
  favourites: string[];
  seed: number;
  weather: (date: string) => DayWeather | undefined;
}

type Events = Map<string, string[]>; // date → garment ids planned that day

// ---------------------------------------------------------------- wear rules

export function weeklyLimit(g: Garment, { wear_groups, default_group_by_category }: AppConfig): number {
  return (wear_groups[g.wear_group] ?? wear_groups[default_group_by_category[g.category]])?.weekly_limit ?? 7;
}

export interface WearConflict {
  garment: Garment;
  limit: number;
  /** the days it is worn, in order */
  dates: string[];
}

/** Pieces worn more often than their weekly limit, given what each day of one week has on. */
export function overLimit(worn: Map<string, string[]>, garments: Map<string, Garment>, config: AppConfig): WearConflict[] {
  const dates = new Map<string, string[]>();
  for (const [date, ids] of [...worn].sort(([a], [b]) => a.localeCompare(b)))
    for (const id of new Set(ids)) dates.set(id, [...(dates.get(id) ?? []), date]);
  return [...dates].flatMap(([id, on]) => {
    const garment = garments.get(id);
    return garment && on.length > weeklyLimit(garment, config) ? [{ garment, limit: weeklyLimit(garment, config), dates: on }] : [];
  });
}

/** What would go over its limit if `outfit` were put on `date`. Counts only the days the user
 * chose and the ones gone by, because the rest of the week is planned around them.
 * `chosen`: date → outfit id, of any week. */
export function wearConflicts(
  date: string, outfit: Outfit, chosen: Record<string, string>,
  outfits: Map<string, Outfit>, garments: Map<string, Garment>, config: AppConfig,
): WearConflict[] {
  const worn = new Map([[date, outfit.garments]]);
  for (const d of nextDays(mondayOf(date), 7)) {
    const other = d === date ? undefined : chosen[d] === outfit.id ? outfit : outfits.get(chosen[d]); // it may be being changed
    if (other) worn.set(d, other.garments);
  }
  return overLimit(worn, garments, config).filter((c) => c.dates.includes(date));
}

class WearRules {
  private readonly input: PlanInput;
  constructor(input: PlanInput) {
    this.input = input;
  }

  limit(g: Garment): number {
    return weeklyLimit(g, this.input.config);
  }

  uses(gid: string, events: Events): number {
    let n = 0;
    for (const ids of events.values()) if (ids.includes(gid)) n++;
    return n;
  }

  atLimit(g: Garment, events: Events): boolean {
    return this.uses(g.id, events) >= this.limit(g);
  }

  /** No wear left for this day, after the other days from today on. What was worn before today is already counted. */
  needsWash(gid: string, date: string, events: Events): boolean {
    const { today, before, wearsLeft } = this.input;
    if (date < today) return false;
    const left = wearsLeft(gid, date);
    if (left === Infinity) return false;
    let n = 1;
    for (const [d, ids] of events) if (d >= today && d !== date && ids.includes(gid)) n++;
    for (const d of before ?? []) if (d.date >= today && d.outfit?.garments.includes(gid)) n++;
    return n > left;
  }
}

// ---------------------------------------------------------------- matching

interface Fit {
  tier: number; // 0 strict · 1 temperature/weather relaxed · 2 related occasion
  score: number;
  compromise: string | null;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

function occasionFit(o: Outfit, occasion: string, config: AppConfig): 0 | 1 | 2 {
  const tags = o.facets.occasion ?? [];
  if (tags.includes(occasion)) return 0;
  if (o.workout_only) return 2; // leggings stay on active days
  const related = config.occasions.find((x) => x.id === occasion)?.related ?? [];
  return tags.some((t) => related.includes(t)) ? 1 : 2;
}

/** 0 = suits the day's apparent temperature, 1 = an adjacent band away, 2 = no. Plus distance in °C. */
function tempFit(o: Outfit, w: DayWeather | undefined): [0 | 1 | 2, number] {
  if (!w) return [0, 0];
  const [lo, hi] = o.temp_c;
  const dist = w.feelsHigh < lo ? lo - w.feelsHigh : w.feelsLow > hi ? w.feelsLow - hi : 0;
  return [dist === 0 ? 0 : dist <= 6 ? 1 : 2, dist];
}

const wetMiss = (o: Outfit, w: DayWeather | undefined) => {
  if (!w) return false;
  const wet = w.conditions.find((c) => c === "rainy" || c === "snowy");
  return !!wet && !(o.facets.weather ?? []).includes(wet);
};

function fit(o: Outfit, date: string, occasion: string, input: PlanInput, events: Events): Fit | null {
  const w = input.weather(date);
  const occ = occasionFit(o, occasion, input.config);
  const [temp, dist] = tempFit(o, w);
  const wet = wetMiss(o, w);
  if (occ === 2 || temp === 2) return null;
  const tier = occ === 1 ? 2 : temp === 1 || wet ? 1 : 0;

  let compromise: string | null = null;
  if (occ === 1) compromise = "Borrowed from a related occasion — nothing is tagged for this one yet.";
  else if (temp === 1 && w) compromise = w.feelsHigh < o.temp_c[0] ? "A little light for the cold; add a layer." : "A little warm for the day.";
  else if (wet) compromise = "Not made for the rain — watch the shoes.";

  const center = w ? (w.feelsLow + w.feelsHigh) / 2 : (o.temp_c[0] + o.temp_c[1]) / 2;
  const oCenter = (o.temp_c[0] + o.temp_c[1]) / 2;
  let score = -tier * 10 - dist / 3 - Math.abs(center - oCenter) / 15;
  score += o.scores.comfort * 0.5 + o.scores.style * 0.5 + o.scores.versatility * 0.2;
  if (w?.conditions.includes("windy") && o.facets.weather?.includes("windy")) score += 0.3;
  if (w?.conditions.includes("temperature-swing") && o.facets.weather?.includes("temperature-swing")) score += 0.3;

  // Diversity: avoid the same pieces on neighbouring days.
  for (const back of [-2, -1, 1, 2]) {
    const day = addDays(date, back);
    const near = events.get(day) ?? input.before?.find((d) => d.date === day)?.outfit?.garments ?? [];
    score -= o.garments.filter((g) => near.includes(g)).length * (Math.abs(back) === 1 ? 1.2 : 0.6);
  }
  if (input.before?.some((d) => d.outfit?.id === o.id)) score -= 3;
  if (input.favourites.includes(o.id)) score += 0.3;
  if (input.seed > 0) score += hash(`${input.seed}:${date}:${o.id}`) * 1.5;
  return { tier, score, compromise };
}

function rankFor(date: string, occasion: string, input: PlanInput, events: Events): { outfit: Outfit; fit: Fit }[] {
  const rules = new WearRules(input);
  return input.outfits
    .filter((o) => o.complete !== false) // a handmade look with something missing is only worn by choice
    .filter((o) => o.garments.every((gid) => {
      const g = input.garments.get(gid);
      return !g || (!rules.atLimit(g, events) && !rules.needsWash(gid, date, events));
    }))
    .map((o) => ({ outfit: o, fit: fit(o, date, occasion, input, events) }))
    .filter((x): x is { outfit: Outfit; fit: Fit } => x.fit !== null)
    .sort((a, b) => a.fit.tier - b.fit.tier || b.fit.score - a.fit.score);
}

/** Any one look that suits the weather, whatever the occasion or the plan. When none does, the nearest there is. The same seed keeps its look while that still suits, so a newer forecast rarely changes it. */
export function randomLook(outfits: Outfit[], w: DayWeather | undefined, seed: number): Outfit | undefined {
  const whole = outfits.filter((o) => o.complete !== false);
  const misses = (o: Outfit) => tempFit(o, w)[0] * 2 + Number(wetMiss(o, w)); // warmth matters more than rain
  const draw = (o: Outfit) => hash(`${seed}:${o.id}`);
  return (whole.length ? whole : [...outfits]).sort((a, b) => misses(a) - misses(b) || draw(a) - draw(b))[0];
}

// ---------------------------------------------------------------- reasons

export function occasionLabel(config: AppConfig, occasion: string) {
  return config.occasions.find((o) => o.id === occasion)?.label ?? capitalize(occasion.replace(/-/g, " "));
}

/** Fits a small cell */
const SHORT: Record<string, string> = {
  workday: "Work", presentation: "Present", conference: "Conf", wfh: "WFH", "work-to-dinner": "Work+",
  active: "Active", travel: "Travel", friends: "Friends", "date-night": "Date", neighborhood: "Local",
  errands: "Errands", home: "Home", lounge: "Lounge", "low-energy": "Rest",
};

export const shortOccasion = (occasion: string) => SHORT[occasion] ?? capitalize(occasion);

function emptyReason(date: string, occasion: string, input: PlanInput, rules: WearRules, events: Events): string {
  const w = input.weather(date);
  if (!input.outfits.some((o) => o.complete !== false && occasionFit(o, occasion, input.config) < 2))
    return `Nothing in the lookbook suits ${occasionLabel(input.config, occasion)} yet.`;
  const suitable = input.outfits.filter((o) => o.complete !== false && occasionFit(o, occasion, input.config) < 2 && tempFit(o, w)[0] < 2);
  if (suitable.length === 0) return `No look for ${occasionLabel(input.config, occasion)} suits this weather.`;

  // Some would do if they were clean: name what to wash for the one that needs least.
  const dirty = suitable
    .map((o) => o.garments.map((id) => input.garments.get(id)).filter((g): g is Garment => !!g))
    .filter((gs) => !gs.some((g) => rules.atLimit(g, events)))
    .map((gs) => gs.filter((g) => rules.needsWash(g.id, date, events)))
    .sort((a, b) => a.length - b.length)[0];
  if (dirty?.length) return `Nothing clean fits. Wash first: ${dirty.map((g) => g.name.toLowerCase()).join(", ")}.`;

  // Everything suitable is blocked by weekly limits: name the piece that's used up.
  const counts = new Map<string, { g: Garment; n: number }>();
  for (const o of suitable)
    for (const gid of o.garments) {
      const g = input.garments.get(gid);
      if (g && rules.atLimit(g, events)) counts.set(g.id, { g, n: (counts.get(g.id)?.n ?? 0) + 1 });
    }
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (!top) return "Nothing fits this day.";
  const limit = rules.limit(top.g);
  return `The ${top.g.name.toLowerCase()} is already used ${limit === 1 ? "on another day" : `${limit} times`} this week.`;
}

// ---------------------------------------------------------------- beam search

interface Beam {
  chosen: { outfit: Outfit | null; fit: Fit | null }[];
  score: number;
  events: Events;
}

const BEAM_WIDTH = 50;
const BRANCH = 6;

export function plan(input: PlanInput): Plan {
  const dates = nextDays(input.start, 7).filter((d) => input.weekend || !isWeekend(d));
  const rules = new WearRules(input);
  const byId = new Map(input.outfits.map((o) => [o.id, o]));
  const occasionOf = (d: string) => input.special[d] ?? input.routine[weekdayOf(d)] ?? "workday";
  const skipped = new Set(input.skipped);
  const fixedFor = (d: string): Outfit | null => {
    if (skipped.has(d)) return null;
    const id = input.locks[d] ?? input.picks[d] ?? (d < input.today ? input.shown[d] : undefined);
    return id ? (byId.get(id) ?? null) : null;
  };

  // Locked and picked days claim their garments first, so free days plan around them.
  const fixedEvents: Events = new Map();
  for (const d of dates) {
    const f = fixedFor(d);
    if (f) fixedEvents.set(d, f.garments);
  }

  let beams: Beam[] = [{ chosen: [], score: 0, events: fixedEvents }];
  for (const d of dates) {
    const fixed = fixedFor(d);
    const next: Beam[] = [];
    for (const b of beams) {
      if (fixed) {
        next.push({ chosen: [...b.chosen, { outfit: fixed, fit: null }], score: b.score, events: b.events });
        continue;
      }
      if (skipped.has(d)) {
        next.push({ ...b, chosen: [...b.chosen, { outfit: null, fit: null }] });
        continue;
      }
      const ranked = rankFor(d, occasionOf(d), input, b.events).slice(0, BRANCH);
      if (ranked.length === 0) next.push({ chosen: [...b.chosen, { outfit: null, fit: null }], score: b.score - 20, events: b.events });
      for (const r of ranked) {
        const events = new Map(b.events).set(d, r.outfit.garments);
        next.push({ chosen: [...b.chosen, { outfit: r.outfit, fit: r.fit }], score: b.score + r.fit.score, events });
      }
    }
    beams = next.sort((a, b) => b.score - a.score).slice(0, BEAM_WIDTH);
  }
  const best = beams[0];

  // A day's alternatives are whatever fits given every *other* day's look.
  const days: PlannedDay[] = dates.map((d, i) => {
    const { outfit, fit: f } = best.chosen[i];
    const occasion = occasionOf(d);
    const others: Events = new Map(best.events);
    others.delete(d);
    return {
      date: d,
      occasion,
      weather: input.weather(d),
      outfit,
      status: skipped.has(d) ? "skipped" : fixedFor(d) && input.locks[d] ? "locked" : fixedFor(d) && input.picks[d] ? "picked" : outfit ? "planned" : "empty",
      compromise: f?.compromise ?? null,
      past: d < input.today,
      reason: outfit || skipped.has(d) ? null : d < input.today ? "This day has passed." : emptyReason(d, occasion, input, rules, others),
      ranked: skipped.has(d) ? [] : rankFor(d, occasion, input, others).map((r) => r.outfit),
    };
  });

  return { days, warnings: [...warnings(days.filter((d) => !d.past)), ...limitWarnings(days, input), ...washWarnings(days, input)] };
}

// ---------------------------------------------------------------- warnings

/** Only the user's own choices can go over a limit. Said while there is still a day to change. */
function limitWarnings(days: PlannedDay[], input: PlanInput): string[] {
  const worn = new Map<string, string[]>();
  for (const d of days) if (d.outfit) worn.set(d.date, d.outfit.garments);
  return overLimit(worn, input.garments, input.config)
    .filter((c) => c.dates.some((d) => d >= input.today))
    .map((c) => `${c.garment.name}: planned for ${listDays(c.dates)}, more than ${c.limit === 1 ? "once" : c.limit === 2 ? "twice" : `${c.limit} times`} a week.`);
}

/** Locked and picked looks stay when a piece runs out of wears: say what to wash, and by when. */
function washWarnings(days: PlannedDay[], input: PlanInput): string[] {
  const worn = new Map<string, number>();
  const by = new Map<string, string>(); // piece → the first day it is dirty
  for (const d of [...(input.before ?? []), ...days]) {
    if (d.date < input.today) continue;
    for (const id of new Set(d.outfit?.garments)) {
      worn.set(id, (worn.get(id) ?? 0) + 1);
      if (worn.get(id)! > input.wearsLeft(id, d.date) && !by.has(id)) by.set(id, d.date);
    }
  }
  return [...by].flatMap(([id, date]) => {
    const g = input.garments.get(id);
    return g && days.some((d) => d.date === date) ? [`${g.name}: needs a wash before ${date === input.today ? "you wear it today" : longWeekday(date)}.`] : [];
  });
}

export function listDays(dates: string[]) {
  const names = dates.map(longWeekday);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function warnings(days: PlannedDay[]): string[] {
  const out: string[] = [];
  const byReason = new Map<string, string[]>();
  for (const d of days) if (d.reason) byReason.set(d.reason, [...(byReason.get(d.reason) ?? []), d.date]);
  for (const [reason, ds] of byReason)
    out.push(`${listDays(ds)} ${ds.length > 1 ? "are" : "is"} open: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`);

  const wet = days.filter((d) => d.outfit && wetMiss(d.outfit, d.weather)).map((d) => d.date);
  if (wet.length) out.push(`No rain-friendly look for ${listDays(wet)}.`);
  return out;
}
