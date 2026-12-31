import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { tileScales } from "../components/FlatLay";
import type { Garment } from "../data/types";
import { drawLook, drawPiece } from "./draw";

/** True in the copy that is only measured: pictures are left out, as their frames have a fixed size. */
export const Measuring = createContext(false);

/** The colour behind an element; the pictures aren't transparent. */
function backgroundOf(el: HTMLElement | null): string {
  for (; el; el = el.parentElement) {
    const color = getComputedStyle(el).backgroundColor;
    if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
  }
  return "#fffdf9";
}

/** A picture once it is drawn. data-art says how far it is; usePictures in Magazine.tsx waits for it. */
function Art({ className, label, draw, id }: { className: string; label: string; draw: (background: string) => Promise<string>; id: string }) {
  const measuring = useContext(Measuring);
  const frame = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (measuring) return;
    let live = true;
    draw(backgroundOf(frame.current)).then((s) => live && setSrc(s), () => live && setFailed(true));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measuring, id]);
  return (
    <div ref={frame} className={className} data-art={measuring ? undefined : src || failed ? "done" : "drawing"}>
      {src && <img src={src} alt={label} />}
    </div>
  );
}

const idOf = (gs: Garment[]) => gs.map((g) => g.id + (g.image ?? "")).join("|");

/** A look. px: how many pixels it is drawn with, enough for its size on paper. */
export function Lay({ pieces, label, px = 520 }: { pieces: Garment[]; label: string; px?: number }) {
  return <Art className="mag-lay" label={label} id={`${idOf(pieces)} ${px}`} draw={(bg) => drawLook(pieces, px, bg)} />;
}

/** One piece, in a square. */
function Piece({ g, px = 320, scale }: { g: Garment; px?: number; scale: number }) {
  return <Art className="mag-piece" label={g.name} id={`${idOf([g])} ${px} ${scale.toFixed(2)}`} draw={(bg) => drawPiece(g, px, bg, scale)} />;
}

/** A picture of each piece shown together, sized against the largest of them as in the wardrobe. */
export function piecePictures(items: Garment[], px?: number): (g: Garment) => ReactNode {
  const scaleOf = tileScales(items);
  return (g) => <Piece key={g.id} g={g} px={px} scale={scaleOf(g)} />;
}

/** Pieces in one row. least: as small as when there are this many. */
export function PieceStrip({ items, least = 4 }: { items: Garment[]; least?: number }) {
  if (!items.length) return null;
  return <div className="mag-strip" style={{ gridTemplateColumns: `repeat(${Math.max(items.length, least)}, minmax(0, 1fr))` }}>{items.map(piecePictures(items, 320))}</div>;
}
