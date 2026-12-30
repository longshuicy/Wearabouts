import type { Category } from "./types";

/** in one look; as in backend/api/looks.py */
export const MAX_PIECES = 10;

export const CATEGORIES: { id: Category; one: string; many: string }[] = [
  { id: "top", one: "Top", many: "Tops" },
  { id: "bottom", one: "Bottom", many: "Bottoms" },
  { id: "dress", one: "Dress", many: "Dresses" },
  { id: "outerwear", one: "Outerwear", many: "Outerwear" },
  { id: "shoes", one: "Shoes", many: "Shoes" },
  { id: "accessory", one: "Accessory", many: "Accessories" },
];
