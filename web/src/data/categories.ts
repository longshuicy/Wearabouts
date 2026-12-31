import type { Category, Garment, Outfit } from "./types";
import { capitalize } from "../lib/dates";

/** in one look; as in backend/api/looks.py */
export const MAX_PIECES = 10;

export const CATEGORIES: { id: Category; one: string; many: string }[] = [
  { id: "top", one: "Top", many: "Tops" },
  { id: "bottom", one: "Bottom", many: "Bottoms" },
  { id: "dress", one: "Dress", many: "Dresses" },
  { id: "outerwear", one: "Outerwear", many: "Outerwear" },
  { id: "shoes", one: "Shoes", many: "Shoes" },
  { id: "accessory", one: "Accessory", many: "Accessories" },
  { id: "jewelry", one: "Jewelry", many: "Jewelry" },
  { id: "bag", one: "Bag", many: "Bags" },
  { id: "umbrella", one: "Umbrella", many: "Umbrellas" },
];

/** They finish a look; it is complete without them. As EXTRAS in pipeline/common.py. */
const EXTRAS: Category[] = ["accessory", "jewelry", "bag", "umbrella"];
export const isExtra = (g: Garment) => EXTRAS.includes(g.category);

/** The looks with exactly these clothes and shoes, whatever accessories they have. As dedupe_key in pipeline/validate_outfits.py. */
export function sameClothes(garments: string[], outfits: Outfit[], byId: Map<string, Garment>): Outfit[] {
  const key = (ids: string[]) => ids.filter((id) => byId.has(id) && !isExtra(byId.get(id)!)).sort().join();
  const wanted = key(garments);
  return wanted ? outfits.filter((o) => key(o.garments) === wanted) : [];
}

/** "Long-sleeve tee"; "Other" for the rest of a category. */
export const typeLabel = (type: string) => (type.startsWith("other ") ? "Other" : capitalize(type));
/** What to call a piece: its type, or the AI's own word when the type says little. */
export const typeOf = (g: Garment) => capitalize(g.type && !g.type.startsWith("other ") ? g.type : g.subcategory);

/** "Jeans, shirt, loafers": a combination, named by the clothes and shoes in it. Two pairs of shoes are a choice. */
export function comboName(pieces: Garment[]): string {
  const types = (list: Garment[]) => [...new Set(list.map((g) => typeOf(g).toLowerCase()).filter(Boolean))];
  const main = pieces.filter((g) => !isExtra(g));
  const named = main.length ? main : pieces;
  const shoes = types(named.filter((g) => g.category === "shoes")).join(" or ");
  return capitalize([...types(named.filter((g) => g.category !== "shoes")), shoes].filter(Boolean).join(", "));
}

/** Cut out and labelled, so it can go in a look. */
export const canBeInLook = (g: Garment | undefined) => !!g?.category && (g.status ?? "ready") === "ready";
