import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type { Row, Section } from "./sections";

export const PAPERS = {
  letter: { name: "US Letter", width: 215.9, height: 279.4 },
  a4: { name: "A4", width: 210, height: 297 },
} as const; // mm
export type Paper = keyof typeof PAPERS;

const PX = 96 / 25.4; // CSS pixels in a millimetre
/** Room around the text, in mm. Also in magazine.css (.mag-body). */
const MARGIN = { top: 24, bottom: 20 };

export const pageWidth = (paper: Paper) => PAPERS[paper].width * PX;

/** A page of rows, or of one picture-led layout that fills it (rows: null). */
export interface Page {
  section: Section;
  full?: Section["full"][number];
  rows?: Row[];
}

const FONTS = ['600 20px "Cormorant Garamond"', 'italic 500 20px "Cormorant Garamond"', "400 12px Inter", "600 12px Inter"];

/** Text is measured with its real fonts, or the fallback ones when they can't be loaded. */
export function useFonts(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    const done = () => live && setReady(true);
    void Promise.allSettled(FONTS.map((f) => document.fonts.load(f))).then(done);
    const timer = window.setTimeout(done, 4000);
    return () => { live = false; window.clearTimeout(timer); };
  }, []);
  return ready;
}

/** Splits rows into as few pages as they need, each about equally full, so no page is left half empty.
 * A heading never ends a page. */
function balance(rows: Row[], heights: Map<string, number>, room: number): Row[][] {
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }]; // for the first n rows
  for (let end = 1; end <= rows.length; end++) {
    best[end] = { cost: Infinity, from: end - 1 };
    if (end < rows.length && rows[end - 1].keep) continue;
    let used = 0;
    for (let from = end - 1; from >= 0; from--) {
      used += heights.get(rows[from].key) ?? 0;
      if (used > room && from < end - 1) break;
      const cost = best[from].cost + 1000 + (Math.max(0, room - used) / room) ** 2; // 1000: fewer pages first
      if (cost < best[end].cost) best[end] = { cost, from };
    }
  }
  const pages: Row[][] = [];
  for (let end = rows.length; end > 0; end = best[end].from) pages.unshift(rows.slice(best[end].from, end));
  return pages;
}

/** Splits the sections into pages. The rows are drawn once in `measurer`, off screen, to learn their heights. */
export function usePages(sections: Section[], paper: Paper, measurer: RefObject<HTMLDivElement | null>, fonts: boolean): Page[] {
  const [heights, setHeights] = useState<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    if (!measurer.current) return;
    const next = new Map<string, number>();
    for (const el of measurer.current.querySelectorAll<HTMLElement>("[data-row]")) next.set(el.dataset.row!, el.getBoundingClientRect().height);
    setHeights((old) => (old.size === next.size && [...next].every(([k, h]) => old.get(k) === h) ? old : next));
  }, [sections, paper, fonts, measurer]);

  const room = (PAPERS[paper].height - MARGIN.top - MARGIN.bottom) * PX - 1;
  return sections.flatMap((section) => {
    const full: Page[] = section.full.map((page) => ({ section, full: page }));
    return [...full, ...balance(section.rows, heights, room).map((rows) => ({ section, rows }))];
  });
}
