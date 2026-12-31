import { canBeInLook, isExtra } from "../data/categories";
import type { Analysis, AppConfig, Garment, Outfit } from "../data/types";
import { capitalize } from "./dates";

// Which pieces the looks use most and least, and what there are few looks for. Counted from the looks as they
// are now, so a new look counts at once; the AI only adds a note, from the last time it wrote the analysis.

/** A piece in this many looks or fewer is rarely used. */
const RARE = 1;
const MOST = 5;
/** Fewer looks than this, or than this share of them all, is a gap. */
const THIN = 3;
const THIN_SHARE = 0.05;
const GAP_FACETS = ["occasion", "temperature", "weather"];

export interface PieceUse { g: Garment; looks: number; note?: string }
export interface Gap { facet: string; value: string; looks: number; note?: string }
export interface Usage {
  /** piece → how many looks it is in; missing: none */
  uses: Map<string, number>;
  most: PieceUse[];
  /** least used first; without accessories, as looks aren't built around those */
  rare: PieceUse[];
  gaps: Gap[];
}

/** The note without what it says about the number of outfits, once that number has changed. */
function current(note: string | undefined, then: number | undefined, now: number): string | undefined {
  if (!note || then === now) return note;
  return note.split(/(?<=[.;!?])\s+/).filter((part) => !/\boutfits?\b/i.test(part)).map(capitalize).join(" ") || undefined;
}

export function usage({ garments, outfits, analysis, config }: { garments: Garment[]; outfits: Outfit[]; analysis: Analysis | null; config: AppConfig | null }): Usage {
  const uses = new Map<string, number>();
  for (const o of outfits) for (const id of o.garments) uses.set(id, (uses.get(id) ?? 0) + 1);
  if (!outfits.length) return { uses, most: [], rare: [], gaps: [] };

  const pieces = garments.filter(canBeInLook);
  const noted = (list: { garment: string; outfits: number; note: string }[] = []) => {
    const notes = new Map(list.map((x) => [x.garment, x]));
    return (g: Garment): PieceUse => {
      const looks = uses.get(g.id) ?? 0, n = notes.get(g.id);
      return { g, looks, note: current(n?.note, n?.outfits, looks) };
    };
  };
  const notedFirst = (a: PieceUse, b: PieceUse) => Number(!!b.note) - Number(!!a.note);
  const most = pieces.map(noted(analysis?.heavy_lifters)).filter((p) => p.looks > RARE)
    .sort((a, b) => b.looks - a.looks || notedFirst(a, b)).slice(0, MOST);
  const rare = pieces.filter((g) => !isExtra(g)).map(noted(analysis?.forgotten)).filter((p) => p.looks <= RARE)
    .sort((a, b) => a.looks - b.looks || notedFirst(a, b));

  const links = analysis?.missing_links ?? [];
  const values = (facet: string) => (facet === "occasion" ? config?.occasions.map((o) => o.id) : config?.facets[facet]) ?? [];
  const thin = Math.max(THIN, outfits.length * THIN_SHARE);
  // Those of other facets, such as a palette, only matter when the AI found them worth a note.
  const gaps = [
    ...GAP_FACETS.flatMap((facet) => values(facet).map((value) => ({ facet, value }))),
    ...links.filter((m) => !GAP_FACETS.includes(m.facet)),
  ].map(({ facet, value }): Gap => {
    const looks = outfits.filter((o) => (o.facets as Record<string, string[] | undefined>)[facet]?.includes(value)).length;
    const link = links.find((m) => m.facet === facet && m.value === value);
    return { facet, value, looks, note: current(link?.note, link?.outfits, looks) };
  }).filter((m) => m.looks < thin).sort((a, b) => a.looks - b.looks);
  return { uses, most, rare, gaps };
}
