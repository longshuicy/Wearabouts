import { CATEGORIES } from "../data/categories";
import type { Garment } from "../data/types";

/** Lower case, hyphens as spaces, "gray" as "grey", and plurals as singulars, so either spelling is found. */
const words = (s: string) =>
  s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).map((w) => (w === "gray" ? "grey" : w.length > 3 ? w.replace(/s$/, "") : w));

/** Whether a piece has every word of the search somewhere in its name or labels: "black wool", "summer dress". */
export function matcher(search: string): (g: Garment) => boolean {
  const wanted = words(search);
  if (!wanted.length) return () => true;
  return (g) => {
    const category = CATEGORIES.find((c) => c.id === g.category);
    const have = words(
      [g.name, category?.one, category?.many, g.type, g.subcategory, g.pattern, g.texture, g.material, g.silhouette, g.length,
        ...g.colors.map((c) => c.name), ...(g.styles ?? []), ...(g.seasons ?? []), ...(g.occasions ?? [])].filter(Boolean).join(" "),
    );
    if (have.includes("shirt") && have.includes("t")) have.push("tshirt", "tee");
    return wanted.every((w) => have.some((h) => h.startsWith(w)));
  };
}
