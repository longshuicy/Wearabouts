import { useEffect, useMemo, useState } from "react";
import { useWardrobe } from "../data/WardrobeProvider";
import { addDays, isWeekend, mondayOf, todayKey } from "../lib/dates";
import { WORN_DAYS } from "../lib/laundry";
import { readJson, writeJson } from "../lib/storage";
import { useStore } from "../store/store";
import { useForecast } from "../weather/ForecastProvider";
import type { Outfit } from "../data/types";
import { plan, wearConflicts, type Plan, type WearConflict } from "./planner";

// date → the look that day had, for this week up to today. Kept in this browser only: it is noted
// without the user doing anything, so saving it with the plan would clash with their real changes.
const SHOWN_KEY = "wearabouts:shown";

// date → the pieces of that day's look, for the hamper. Unlike SHOWN_KEY it goes back further, and it
// keeps the pieces themselves, since building looks again deletes old looks.
const WORN_KEY = "wearabouts:worn";

/** A look was replaced: days gone by that had it show the new one. */
export function replaceShown(outfit: string, by: string) {
  const shown = readJson<Record<string, string>>(SHOWN_KEY) ?? {};
  writeJson(SHOWN_KEY, Object.fromEntries(Object.entries(shown).map(([d, o]) => [d, o === outfit ? by : o])));
}

/** Monday of the current week; the next one when only a weekend that isn't planned is left. */
export function useThisMonday(): string {
  const { state } = useStore();
  const today = todayKey();
  return addDays(mondayOf(today), !state.weekend && isWeekend(today) ? 7 : 0);
}

/** Which pieces would go over their weekly limit if this look were put on this day. */
export function useWearConflicts(): (date: string, outfit: Outfit) => WearConflict[] {
  const { data } = useWardrobe();
  const { state } = useStore();
  return (date, outfit) => {
    if (!data?.config) return [];
    const today = todayKey();
    const gone = Object.entries(readJson<Record<string, string>>(SHOWN_KEY) ?? {}).filter(([d]) => d < today);
    const chosen = Object.fromEntries(
      Object.entries({ ...Object.fromEntries(gone), ...state.picks, ...state.locks }).filter(([d]) => (state.weekend || !isWeekend(d)) && !state.skipped.includes(d)));
    return wearConflicts(date, outfit, chosen, data.outfitById, data.garmentById, data.config);
  };
}

/** The plan for this week or the next. */
export function usePlan(nextWeek = false): Plan | null {
  const { data } = useWardrobe();
  const { state, routine } = useStore();
  const [shown] = useState(() => readJson<Record<string, string>>(SHOWN_KEY) ?? {});
  const { day, status } = useForecast();
  const today = todayKey();
  const monday = useThisMonday();
  const result = useMemo(() => {
    if (!data?.config) return null;
    const config = data.config;
    const week = (start: string, before?: Plan) =>
      plan({
        start,
        today,
        before: before?.days,
        weekend: state.weekend,
        outfits: data.outfits,
        garments: data.garmentById,
        config,
        routine,
        special: state.special,
        locks: state.locks,
        picks: state.picks,
        skipped: state.skipped,
        shown,
        favourites: state.favourites,
        seed: state.seeds[start] ?? state.seed,
        weather: day,
      });
    const current = week(monday);
    return nextWeek ? week(addDays(monday, 7), current) : current;
  }, [data, state, routine, day, today, monday, nextWeek, shown]);

  // Remember today's look, so it stays the same once the day has passed.
  useEffect(() => {
    if (!result || nextWeek || status === "loading") return;
    for (const d of result.days) if (d.date <= today && d.outfit) shown[d.date] = d.outfit.id;
    for (const d of result.days) if (d.status === "skipped") delete shown[d.date]; // noted before it was skipped
    for (const date of Object.keys(shown)) if (date < monday) delete shown[date];
    writeJson(SHOWN_KEY, shown);
    const worn = readJson<Record<string, string[]>>(WORN_KEY) ?? {};
    // A day gone by keeps what was noted on the day; today's look can still change.
    for (const d of result.days) if (d.outfit && (d.date === today || (d.date < today && !worn[d.date]))) worn[d.date] = d.outfit.garments;
    for (const d of result.days) if (d.status === "skipped") delete worn[d.date];
    for (const date of Object.keys(worn)) if (date < addDays(today, -WORN_DAYS)) delete worn[date];
    writeJson(WORN_KEY, worn);
  }, [result, nextWeek, status, today, monday, shown]);
  return result;
}

/** The pieces worn on each day gone by, oldest first: the planned looks count as worn. Today's look
 * counts from tomorrow, a skipped day never. A look locked or picked on any device comes before what this browser noted. */
export function useWornDays(): [string, string[]][] {
  const { data } = useWardrobe();
  const { state } = useStore();
  const thisWeek = usePlan();
  return useMemo(() => {
    const today = todayKey();
    const days: Record<string, string[]> = {};
    for (const d of thisWeek?.days ?? []) if (d.outfit) days[d.date] = d.outfit.garments;
    Object.assign(days, readJson<Record<string, string[]>>(WORN_KEY));
    for (const [d, id] of Object.entries({ ...state.picks, ...state.locks })) {
      const look = data?.outfitById.get(id);
      if (look && (state.weekend || !isWeekend(d))) days[d] = look.garments;
    }
    return Object.entries(days).filter(([d]) => !state.skipped.includes(d) && d < today && d >= addDays(today, -WORN_DAYS)).sort(([a], [b]) => a.localeCompare(b));
  }, [data, state, thisWeek]);
}
