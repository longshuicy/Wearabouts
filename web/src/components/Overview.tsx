import { useLayoutEffect, useRef, useState } from "react";
import type { Garment } from "../data/types";
import { GarmentArt, tileScales } from "./FlatLay";
import { workingLabel } from "./Working";

const GAP = 4;
const SMALLEST = 48, LARGEST = 120; // px

/** Every piece at once: small pictures without names, sized so that they fit on the screen when they can. */
export function Overview({ items, flag, onOpen, chosen, blocked }: {
  items: Garment[];
  /** why a piece needs attention, if it does */
  flag: (g: Garment) => string | null;
  onOpen: (id: string) => void;
  /** while selecting: the pieces selected so far, and which can't be */
  chosen?: string[] | null;
  blocked?: (g: Garment) => boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(64);
  const count = items.length;
  const scaleOf = tileScales(items);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const width = el.clientWidth;
      const tabs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tabbar")) || 0;
      const below = window.innerWidth < 900 ? tabs : 0;
      const height = window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - below - 16;
      let best = SMALLEST;
      for (let s = LARGEST; s > SMALLEST; s -= 2) {
        const perRow = Math.floor((width + GAP) / (s + GAP));
        if (Math.ceil(count / Math.max(1, perRow)) * (s + GAP) <= height) { best = s; break; }
      }
      setSize(best);
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el.parentElement ?? el);
    window.addEventListener("resize", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [count]);

  return (
    <div ref={box} className="overview" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))`, gap: GAP }}>
      {items.map((g) => {
        const why = workingLabel(g) ?? flag(g);
        const text = why ? `${g.name}: ${why}` : g.name;
        return (
          <button key={g.id} className={`overview-tile ${chosen?.includes(g.id) ? "is-chosen" : ""}`} aria-pressed={chosen ? chosen.includes(g.id) : undefined} disabled={!!chosen && blocked?.(g)} title={text} aria-label={text} onClick={() => onOpen(g.id)}>
            <GarmentArt g={g} small scale={scaleOf(g)} />
            {why && <span className="overview-flag" />}
          </button>
        );
      })}
    </div>
  );
}
