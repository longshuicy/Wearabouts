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

/** Splits the sections into pages. The rows are drawn once in `measurer`, off screen, to learn their heights. */
export function usePages(sections: Section[], paper: Paper, measurer: RefObject<HTMLDivElement | null>, fonts: boolean): Page[] {
  const [heights, setHeights] = useState<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    if (!measurer.current) return;
    const next = new Map<string, number>();
    for (const el of measurer.current.querySelectorAll<HTMLElement>("[data-row]")) next.set(el.dataset.row!, el.getBoundingClientRect().height);
    setHeights((old) => (old.size === next.size && [...next].every(([k, h]) => old.get(k) === h) ? old : next));
  }, [sections, paper, fonts, measurer]);

  const room = (PAPERS[paper].height - MARGIN.top - MARGIN.bottom) * PX;
  return sections.flatMap((section) => {
    const pages: Page[] = section.full.map((full) => ({ section, full }));
    let rows: Row[] = [], used = 0;
    section.rows.forEach((row, i) => {
      // A heading needs room for what follows it too, so it never ends a page.
      let need = 0;
      for (let j = i; j < section.rows.length; j++) {
        need += heights.get(section.rows[j].key) ?? 0;
        if (!section.rows[j].keep) break;
      }
      if (rows.length && used + need > room) {
        pages.push({ section, rows });
        rows = [];
        used = 0;
      }
      rows.push(row);
      used += heights.get(row.key) ?? 0;
    });
    if (rows.length) pages.push({ section, rows });
    return pages;
  });
}
