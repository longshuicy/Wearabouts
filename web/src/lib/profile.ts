import type { Garment, GarmentColor } from "../data/types";
import { colorMix } from "./colors";

const DRESSINESS = ["Very casual", "Casual", "Smart casual", "Dressy", "Formal"];

/** The profile that needs no AI: colors, styles, dressiness, patterns and shapes, counted from the labels. */
export function wardrobeProfile(garments: Garment[]): { colors: GarmentColor[]; bars: [string, [string, number][]][] } {
  const count = (label: (g: Garment) => string[]) => {
    const n = new Map<string, number>();
    for (const g of garments) for (const v of new Set(label(g))) if (v) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n].sort((x, y) => y[1] - x[1]);
  };
  const dressy = count((g) => (g.formality ? [DRESSINESS[g.formality - 1]] : [])).sort((x, y) => DRESSINESS.indexOf(x[0]) - DRESSINESS.indexOf(y[0]));
  const bars: [string, [string, number][]][] = [
    ["Styles", count((g) => g.styles ?? [])],
    ["Dressiness", dressy],
    ["Patterns", count((g) => [g.pattern?.toLowerCase()])],
    ["Shapes", count((g) => [g.silhouette?.toLowerCase()])],
  ];
  return { colors: colorMix(garments), bars: bars.filter(([, rows]) => rows.length) };
}
