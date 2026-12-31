import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useWardrobe, type Wardrobe } from "../data/WardrobeProvider";
import { todayKey } from "../lib/dates";
import { readJson, writeJson } from "../lib/storage";
import { Lay, Measuring } from "../magazine/Art";
import { buildSections, favouriteLooks, piecesOf, SECTION_NAMES, type SectionId } from "../magazine/sections";
import { PAPERS, pageWidth, useFonts, usePages, type Paper } from "../magazine/usePages";
import { randomLook } from "../planner/planner";
import { useStore } from "../store/store";
import { useForecast } from "../weather/ForecastProvider";
import "../magazine/magazine.css";

const KEY = "wearabouts:magazine";
interface Options { paper: Paper | null; hidden: SectionId[]; onlyFavourites: boolean }
const LETTER = /-(US|CA|MX)$/i; // where US Letter is the usual paper
const DEFAULTS: Options = { paper: null, hidden: [], onlyFavourites: false };

/** The whole wardrobe as a magazine, shown page by page. The browser's print dialog saves it as a PDF. */
export default function Magazine() {
  const { data, error } = useWardrobe();
  if (!data) return <p className="page loading">{error ? `Can't open the wardrobe: ${error}` : "Opening the wardrobe…"}</p>;
  return <Issue data={data} />;
}

function Issue({ data }: { data: Wardrobe }) {
  const { state, units } = useStore();
  const { day, status } = useForecast();
  const [options, setOptions] = useState<Options>(() => ({ ...DEFAULTS, ...readJson<Partial<Options>>(KEY) }));
  const set = (change: Partial<Options>) => {
    const next = { ...options, ...change };
    setOptions(next);
    writeJson(KEY, next);
  };
  const paper = options.paper && options.paper in PAPERS ? options.paper : LETTER.test(navigator.language) ? "letter" : "a4";
  const { favourites, laundry } = state;
  const liked = favouriteLooks({ data, favourites });
  const onlyFavourites = options.onlyFavourites && liked.length > 0;

  const all = useMemo(() => buildSections({ data, favourites, onlyFavourites, laundry, units }), [data, favourites, onlyFavourites, laundry, units]);
  const sections = useMemo(() => all.filter((s) => !options.hidden.includes(s.id)), [all, options.hidden]);
  const measurer = useRef<HTMLDivElement>(null);
  const issue = useRef<HTMLDivElement>(null);
  const fonts = useFonts();
  const pages = usePages(sections, paper, measurer, fonts);
  const pictures = usePictures(issue, pages.length);
  const ready = fonts && pictures.left === 0 && !(data.config && status === "loading"); // the forecast can change the cover

  const month = new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" });
  useEffect(() => { // the browser offers the title as the file name
    const before = document.title;
    document.title = `Wearabouts ${month}`;
    return () => { document.title = before; };
  }, [month]);

  // Two pages side by side when there is room, as in an open magazine.
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = issue.current;
    if (!el) return;
    const fit = () => setZoom(Math.min(1, (el.clientWidth >= 900 ? (el.clientWidth - 4) / 2 : el.clientWidth) / pageWidth(paper)));
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [paper]);

  const { width, height } = PAPERS[paper];
  const size = { "--mag-w": `${width}mm`, "--mag-h": `${height}mm`, "--mag-zoom": zoom } as CSSProperties;
  const firstPage = (id: SectionId) => pages.findIndex((p) => p.section.id === id) + 3; // after the cover and the contents
  const [seed] = useState(Math.random); // another cover each time the magazine is opened
  const today = todayKey();
  const cover = useMemo(() => randomLook(data.outfits, day(today), seed), [data, today, day, seed]);
  const title = cover?.name ?? (data.analysis?.style_dna.headline || "Everything you own");

  return (
    <div className="mag" style={size}>
      <style>{`@page { size: ${width}mm ${height}mm; margin: 0; }`}</style>

      <div className="page mag-tools">
        <div className="row-between wrap">
          <div className="page-lead">
            <h1 className="serif page-title">Your magazine</h1>
            <p className="muted small" role="status">{ready ? `${pages.length + 2} pages` : `Preparing pictures… ${pictures.all - pictures.left} of ${pictures.all}`}</p>
          </div>
          <div className="row gap-8 wrap">
            <Link className="pill" to="/wardrobe">Back to the wardrobe</Link>
            <button className="pill pill-dark" disabled={!ready} onClick={() => window.print()}>Save as PDF</button>
          </div>
        </div>
        <div className="mag-options">
          <fieldset>
            <legend className="eyebrow">Sections</legend>
            <div className="pill-row">
              {all.map((s) => {
                const on = !options.hidden.includes(s.id);
                return (
                  <button key={s.id} className={`pill pill-sm ${on ? "is-on" : ""}`} aria-pressed={on}
                    onClick={() => set({ hidden: on ? [...options.hidden, s.id] : options.hidden.filter((x) => x !== s.id) })}>{SECTION_NAMES[s.id]}</button>
                );
              })}
            </div>
          </fieldset>
          <label className="stack-6">
            <span className="eyebrow">Paper</span>
            <select value={paper} onChange={(e) => set({ paper: e.target.value as Paper })}>
              {Object.entries(PAPERS).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
            </select>
          </label>
          <label className="stack-6">
            <span className="eyebrow">Lookbook</span>
            <select value={onlyFavourites ? "favourites" : "all"} disabled={!liked.length} onChange={(e) => set({ onlyFavourites: e.target.value === "favourites" })}>
              <option value="all">All looks</option>
              <option value="favourites">Favorites only</option>
            </select>
          </label>
        </div>
        <p className="small muted">
          In the print window, choose “Save as PDF”. Your weekly plan, location and forecast are never included.
          {!liked.length && " Mark looks as favorites to give each one its own page."}
        </p>
      </div>

      <div ref={measurer} className="mag-measure" aria-hidden="true">
        <Measuring.Provider value={true}>
          {sections.flatMap((s) => s.rows).map((r) => <div key={r.key} data-row={r.key} className="mag-row">{r.node}</div>)}
        </Measuring.Provider>
      </div>

      <div ref={issue} className="mag-issue">
        <Sheet className="mag-cover">
          <p className="mag-masthead">Wearabouts</p>
          <p className="mag-dateline"><span>{month}</span><span>The wardrobe issue</span></p>
          {cover && <Lay pieces={piecesOf(data, cover.garments)} label={cover.name} px={1500} />}
          <div className="mag-cover-line">
            <h2 className={title.length > 24 ? "is-long" : ""}>{title}</h2>
            <span>{all.find((s) => s.id === "lookbook")?.about}</span>
          </div>
        </Sheet>
        <Sheet className="mag-contents">
          <h2>Contents</h2>
          <ol>
            {sections.map((s) => <li key={s.id}><b>{firstPage(s.id)}</b><div><strong>{s.title}</strong><span>{s.about}</span></div>{!!s.art?.length && <Lay pieces={s.art} label="" />}</li>)}
          </ol>
        </Sheet>
        {pages.map((p, i) => (
          <Sheet key={p.full?.key ?? p.rows![0].key} number={i + 3} title={p.section.title} className={p.full ? "mag-full" : `mag-body ${p.rows!.some((r) => r.grow) ? "" : "is-text"}`}>
            {p.full ? p.full.node : p.rows!.map((r) => <div key={r.key} className={`mag-row ${r.grow ? "is-grow" : r.keep ? "is-head" : ""}`}>{r.node}</div>)}
          </Sheet>
        ))}
      </div>
    </div>
  );
}

function Sheet({ number, title, className, children }: { number?: number; title?: string; className: string; children: ReactNode }) {
  return (
    <section className={`mag-sheet ${className}`}>
      {children}
      {number && <footer className={number % 2 ? "is-right" : ""}><b>{number}</b><span>{title}</span></footer>}
    </section>
  );
}

/** How many pictures are still to come; printing before that would leave holes. */
function usePictures(root: { current: HTMLElement | null }, pages: number) {
  const [count, setCount] = useState({ all: 0, left: 1 });
  useEffect(() => {
    const check = () => {
      const art = [...(root.current?.querySelectorAll<HTMLElement>("[data-art]") ?? [])];
      const next = { all: art.length, left: art.filter((el) => el.dataset.art !== "done" || el.querySelector("img")?.complete === false).length };
      setCount((old) => (old.all === next.all && old.left === next.left ? old : next));
    };
    check();
    const timer = window.setInterval(check, 300);
    return () => window.clearInterval(timer);
  }, [root, pages]);
  return count;
}
