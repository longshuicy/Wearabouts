import type { AppConfig } from "../data/types";

export type Units = AppConfig["preferences"]["units"];

function toDisplay(c: number, units: Units): number {
  return Math.round(units === "fahrenheit" ? (c * 9) / 5 + 32 : c);
}

/** "48°" */
export const deg = (c: number, units: Units) => `${toDisplay(c, units)}°`;
