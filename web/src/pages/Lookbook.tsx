import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FlatLay, Swatches } from "../components/FlatLay";
import { BuildBanner } from "../components/BuildBanner";
import { CloseIcon, FilterIcon } from "../components/Icons";
import { Sheet } from "../components/Sheet";
import { useUnits } from "../components/WeatherLine";
import { useWardrobe, type Wardrobe } from "../data/WardrobeProvider";
import type { Outfit } from "../data/types";
import { capitalize } from "../lib/dates";
import { matcher } from "../lib/search";
import { deg, tempSpan } from "../lib/units";
import { occasionLabel } from "../planner/planner";

const FACETS = ["occasion", "palette", "temperature", "weather", "style", "comfort", "effort", "made", "garment"] as const;
const LISTED = FACETS.filter((f) => f !== "garment"); // one piece is found with the search, or a link from it
type Facet = (typeof FACETS)[number];
type Sel = string[]; // "facet:value"

const keyOf = (f: Facet, v: string) => `${f}:${v}`;
const split = (k: string) => k.split(/:(.*)/s).slice(0, 2) as [Facet, string];

// Find Your Look — faceted outfit catalog. OR within a facet, AND across facets.
export default function Lookbook() {
  const { data } = useWardrobe();
  const units = useUnits();
  const [params, setParams] = useSearchParams();
  const [sheet, setSheet] = useState(false);

  // Filters live in the URL, so "See similar" links and the back button just work.
  const sel: Sel = params.getAll("f");
  const search = params.get("q") ?? "";
  const show = (next: Sel, q: string) => {
    const p = new URLSearchParams();
    next.forEach((k) => p.append("f", k));
    if (q) p.set("q", q);
    setParams(p, { replace: true });
  };
  const setSel = (next: Sel) => show(next, search);

  const values = useMemo(() => (data ? facetValues(data) : null), [data]);
  if (!data?.config || !values) return <p className="page loading">Opening the lookbook…</p>;
  const config = data.config;

  const label = (f: Facet, v: string) => {
    if (f === "occasion") return occasionLabel(config, v);
    if (f === "made") return "Made by you";
    if (f === "garment") return data.garmentById.get(v)?.name ?? v;
    if (f === "temperature") {
      const [lo, hi] = config.temperature_bands_c[v] ?? [];
      const range = lo <= -40 ? `under ${deg(hi, units)}` : hi >= 45 ? `over ${deg(lo, units)}` : `${deg(lo, units)}–${deg(hi, units)}`;
      return `${capitalize(v)} ${range}`;
    }
    return capitalize(v.replace(/-/g, " "));
  };

  const matches = (o: Outfit, s: Sel) =>
    FACETS.every((f) => {
      const picked = s.filter((k) => k.startsWith(f + ":")).map((k) => split(k)[1]);
      return picked.length === 0 || picked.some((v) => values.of(o, f).includes(v));
    });
  // The same search as in the Wardrobe: looks with a piece that has all the words. Every count below follows it.
  const found = new Set(data.garments.filter(matcher(search)).map((g) => g.id));
  const outfits = search.trim() ? data.outfits.filter((o) => o.garments.some((id) => found.has(id))) : data.outfits;
  const results = outfits.filter((o) => matches(o, sel));

  const toggle = (k: string) => {
    setSel(sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k]);
  };
  const clearAll = () => show([], "");

  // Every value your looks have stays in its place; one that would show nothing now is dimmed.
  const groups = LISTED.map((f) => {
    const without = sel.filter((k) => !k.startsWith(f + ":"));
    const opts = values.all[f]
      .filter((v) => sel.includes(keyOf(f, v)) || data.outfits.some((o) => values.of(o, f).includes(v)))
      .map((v) => ({ v, k: keyOf(f, v), count: outfits.filter((o) => values.of(o, f).includes(v) && matches(o, without)).length }));
    return { f, opts };
  }).filter((g) => g.opts.length > 0);

  // When nothing matches, say which single filter is in the way.
  let why = "";
  if (search.trim() && outfits.length === 0) why = `No look has a piece that matches “${search.trim()}”.`;
  else if (results.length === 0 && sel.length) {
    const best = sel
      .map((k) => ({ k, n: outfits.filter((o) => matches(o, sel.filter((x) => x !== k))).length }))
      .sort((a, b) => b.n - a.n)[0];
    why = best.n
      ? `Nothing fits all of these at once. Removing “${label(...split(best.k))}” would show ${best.n} ${best.n === 1 ? "look" : "looks"}.`
      : "Nothing in your wardrobe fits this combination yet.";
  }

  const resultLabel = `${results.length} ${results.length === 1 ? "look" : "looks"}`;
  const filters = (
    <>
      {groups.map(({ f, opts }) => (
        <fieldset key={f} className="facet">
          <legend className="eyebrow">{capitalize(f)}</legend>
          <div className="pill-row">
            {opts.map(({ v, k, count }) => {
              const on = sel.includes(k);
              return (
                <button key={k} className={`pill ${on ? "is-on" : ""}`} aria-pressed={on} disabled={!count && !on} onClick={() => toggle(k)}>
                  {label(f, v)} <span className="count">({count})</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
    </>
  );

  return (
    <div className="page lookbook">
      <header className="row-between wrap">
        <div className="page-lead">
          <h1 className="serif page-title">Find Your Look</h1>
          <span className="muted small" role="status">{resultLabel}</span>
        </div>
        <Link className="pill pill-dark" to="/look/new">+ Build a look</Link>
      </header>

      <BuildBanner page="lookbook" />

      <div className="lookbook-layout">
        <aside className="filters-side desktop-only" aria-label="Filters">
          <div className="row-between">
            <span className="serif section-title">Filters</span>
            {sel.length > 0 && <button className="text-btn" onClick={clearAll}>Clear all</button>}
          </div>
          {filters}
        </aside>

        <div className="stack-16">
          <input className="field search" type="search" aria-label="Search looks by piece" placeholder="Search by piece, e.g. black wool or summer dress" value={search} onChange={(e) => show(sel, e.target.value)} />
          <div className="mobile-only">
            <button className="pill pill-outline" onClick={() => setSheet(true)}>
              <FilterIcon /> Filters{sel.length ? ` · ${sel.length}` : ""}
            </button>
          </div>

          {sel.length > 0 && (
            <div className="chips">
              {sel.map((k) => (
                <button key={k} className="chip" onClick={() => toggle(k)} aria-label={`Remove filter ${label(...split(k))}`}>
                  {label(...split(k))}
                  <CloseIcon size={14} />
                </button>
              ))}
              <button className="text-btn underline" onClick={clearAll}>Clear all</button>
            </div>
          )}

          {results.length > 0 ? (
            <div className="look-grid">
              {results.map((o) => (
                <LookCard key={o.id} o={o} data={data} tags={[o.handmade ? "Made by you" : "", occasionLabel(config, o.facets.occasion?.[0] ?? ""), tempSpan(o)]} />
              ))}
            </div>
          ) : (
            <p className="empty-box">{why || "No looks yet. Build one yourself here, or let the AI build some from the Wardrobe page."}</p>
          )}
        </div>
      </div>

      {sheet && (
        <Sheet
          title="Filters"
          onClose={() => setSheet(false)}
          actions={sel.length > 0 ? <button className="text-btn" onClick={clearAll}>Clear all</button> : undefined}
        >
          {filters}
          <button className="btn btn-primary btn-lg sheet-cta" onClick={() => setSheet(false)}>Show {resultLabel}</button>
        </Sheet>
      )}
    </div>
  );
}

function LookCard({ o, data, tags }: { o: Outfit; data: Wardrobe; tags: string[] }) {
  const pieces = o.garments.map((id) => data.garmentById.get(id)).filter((g) => !!g);
  return (
    <Link to={`/outfit/${o.id}`} className="look-card">
      <div className="look-lay">
        <FlatLay garments={pieces} small label={o.name} />
      </div>
      <span className="serif look-name">{o.name}</span>
      <Swatches colors={o.palette} size={12} />
      <span className="look-tags">{tags.filter(Boolean).join(" · ")}</span>
    </Link>
  );
}

function facetValues(data: Wardrobe) {
  const of = (o: Outfit, f: Facet): string[] => (f === "garment" ? o.garments : f === "made" ? (o.handmade ? ["you"] : []) : (o.facets[f] ?? []));
  const cfg = data.config!;
  const vocab: Record<Facet, string[]> = {
    occasion: cfg.occasions.map((x) => x.id),
    temperature: cfg.facets.temperature ?? Object.keys(cfg.temperature_bands_c),
    weather: cfg.facets.weather ?? [],
    palette: cfg.facets.palette ?? [],
    style: cfg.facets.style ?? [],
    comfort: cfg.facets.comfort ?? [],
    effort: cfg.facets.effort ?? [],
    made: ["you"],
    garment: [],
  };
  return { all: vocab, of };
}
