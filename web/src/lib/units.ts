import type { AppConfig, Outfit } from "../data/types";
import { capitalize } from "./dates";

export type Units = AppConfig["preferences"]["units"];

function toDisplay(c: number, units: Units): number {
  return Math.round(units === "fahrenheit" ? (c * 9) / 5 + 32 : c);
}

/** "48°" */
export const deg = (c: number, units: Units) => `${toDisplay(c, units)}°`;

/** "36°–45°", or "below 32°" for a band without a lower end */
export const bandRange = ([lo, hi]: [number, number], units: Units) =>
  lo <= -50 ? `below ${deg(hi, units)}` : hi >= 50 ? `above ${deg(lo, units)}` : `${deg(lo, units)}–${deg(hi, units)}`;

/** "Warm", or "Mild to hot" when it covers more than one band (they are in order, coldest first). */
export function tempSpan(o: Outfit) {
  const t = o.facets.temperature ?? [];
  return capitalize(t.length > 1 ? `${t[0]} to ${t[t.length - 1]}` : (t[0] ?? ""));
}
