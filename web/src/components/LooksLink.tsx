import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Garment } from "../data/types";

/** Opens the Lookbook with only the looks that have this piece. Says how many there are, or shows what is put
 * inside; for a piece in no look that is plain text, or nothing. */
export function LooksLink({ g, className, children }: { g: Garment; className?: string; children?: ReactNode }) {
  const { data } = useWardrobe();
  const n = data?.outfits.filter((o) => o.garments.includes(g.id)).length ?? 0;
  if (!n) return children;
  const looks = `${n} ${n === 1 ? "look" : "looks"}`;
  return (
    <Link className={className} to={`/lookbook?f=${encodeURIComponent(`garment:${g.id}`)}`} title={`See the ${looks} with ${g.name}`} aria-label={`${g.name}: see ${looks}`}>
      {children ?? looks}
    </Link>
  );
}
