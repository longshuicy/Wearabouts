import { useEffect, useRef, useState } from "react";
import { GarmentArt } from "./FlatLay";
import { CloseIcon } from "./Icons";
import type { Garment } from "../data/types";

// Full-window view of one piece. An enhanced piece can be flipped to its basic cut-out to
// compare them. Escape, the close button or a click outside the picture closes it.
export function ImageViewer({ g, turn = 0, onClose }: { g: Garment; turn?: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [basic, setBasic] = useState(false);
  const canCompare = !!g.enhanced && !!g.basic_image;
  const shown = canCompare && basic ? { ...g, image: g.basic_image ?? null } : g;

  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="viewer"
      aria-label={`${g.name}, large image`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => e.key === "Escape" && e.stopPropagation() /* keep the sheet underneath open */}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="viewer-bar">
        {canCompare ? (
          <div className="row" role="group" aria-label="Version">
            <button className={`pill pill-sm ${basic ? "" : "is-on"}`} aria-pressed={!basic} onClick={() => setBasic(false)}>Enhanced</button>
            <button className={`pill pill-sm ${basic ? "is-on" : ""}`} aria-pressed={basic} onClick={() => setBasic(true)}>Basic cut-out</button>
          </div>
        ) : (
          <span className="small muted">Basic cut-out</span>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close image"><CloseIcon /></button>
      </div>
      <div className="viewer-art">
        <div className={turn % 180 ? "viewer-turn is-side" : "viewer-turn"} style={{ transform: `rotate(${-turn}deg)` }}><GarmentArt g={shown} /></div>
      </div>
    </dialog>
  );
}
