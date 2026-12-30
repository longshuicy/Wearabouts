import { useLayoutEffect, useRef, useState } from "react";
import { CATEGORIES } from "../data/categories";
import type { Garment } from "../data/types";
import { GarmentArt } from "./FlatLay";
import { workingLabel } from "./Working";

const GAP = 4;
const SMALLEST = 48, LARGEST = 120; // px

/** Every piece at once: small pictures without names, sized so that they fit on the screen when they can. */
export function Overview({ items, grouped, flag, onOpen }: {
  items: Garment[];
  /** show the category names between the pieces */
  grouped: boolean;
  /** why a piece needs attention, if it does */
  flag: (g: Garment) => string | null;
  onOpen: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(64);
  const groups = grouped
    ? [...CATEGORIES.map((c) => ({ id: c.id as string, name: c.many, items: items.filter((g) => g.category === c.id) })),
        { id: "none", name: "No category", items: items.filter((g) => !CATEGORIES.some((c) => c.id === g.category)) }].filter((x) => x.items.length)
    : [{ id: "all", name: "", items }];
  const cells = items.length + (grouped ? groups.length * 2 : 0); // a name takes two places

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
        // One place per row may stay empty, when a name doesn't fit at its end.
        if (Math.ceil(cells / Math.max(1, perRow - (grouped ? 0.5 : 0))) * (s + GAP) <= height) { best = s; break; }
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
  }, [cells, grouped]);

  return (
    <div ref={box} className="overview" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))`, gap: GAP }}>
      {groups.map((x) => [
        x.name && <h2 key={`name-${x.id}`} className="overview-name">{x.name}<span>{x.items.length}</span></h2>,
        ...x.items.map((g) => {
          const why = workingLabel(g) ?? flag(g);
          const text = why ? `${g.name}: ${why}` : g.name;
          return (
            <button key={g.id} className="overview-tile" title={text} aria-label={text} onClick={() => onOpen(g.id)}>
              <GarmentArt g={g} small />
              {why && <span className="overview-flag" />}
            </button>
          );
        }),
      ])}
    </div>
  );
}
