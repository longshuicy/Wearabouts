import type { Garment, GarmentColor } from "../data/types";

/** The colour mix of these pieces, biggest first. Each piece counts once, split over its colours,
 * as in the analysis (pipeline/analyze_wardrobe.py). */
export function colorMix(garments: Garment[], top = 12): GarmentColor[] {
  const mix = new Map<string, { share: number; hexes: Map<string, number> }>();
  for (const g of garments) {
    const total = g.colors.reduce((n, c) => n + (c.share || 0), 0);
    for (const c of g.colors) {
      const weight = total ? (c.share || 0) / total : 1 / g.colors.length;
      const name = c.name.trim().toLowerCase();
      const seen = mix.get(name) ?? { share: 0, hexes: new Map<string, number>() };
      seen.share += weight;
      seen.hexes.set(c.hex, (seen.hexes.get(c.hex) ?? 0) + weight);
      mix.set(name, seen);
    }
  }
  const all = [...mix.values()].reduce((n, c) => n + c.share, 0) || 1;
  return [...mix]
    .map(([name, c]) => ({ name, share: c.share / all, hex: [...c.hexes].sort((a, b) => b[1] - a[1])[0][0] }))
    .filter((c) => c.share > 0)
    .sort((a, b) => b.share - a.share)
    .slice(0, top);
}

/** For sorting by main colour: round the colour wheel from red, then neutrals from light to dark. */
export const colorOrder = (g: Garment) => hexOrder(g.colors[0]?.hex);
export function hexOrder(hex: string | undefined): number {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return 1000;
  const [r, gr, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, gr, b), min = Math.min(r, gr, b), d = max - min;
  const light = (max + min) / 2;
  const saturation = d ? d / (1 - Math.abs(2 * light - 1)) : 0;
  if (saturation < 0.22 || light < 0.16 || light > 0.92) return 500 + (1 - light) * 100;
  const hue = max === r ? ((gr - b) / d + 6) % 6 : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4;
  return ((hue * 60 + 15) % 360) + (1 - light) / 10; // from pinkish red, so reds aren't split over both ends
}
