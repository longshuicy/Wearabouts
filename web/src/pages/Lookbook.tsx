import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FlatLay, Swatches } from "../components/FlatLay";
import { BuildBanner } from "../components/BuildBanner";
import { CloseIcon, FilterIcon } from "../components/Icons";
import { Sheet } from "../components/Sheet";
import { useUnits } from "../components/WeatherLine";
import { useWardrobe, type Wardrobe } from "../data/WardrobeProvider";
import type { Outfit } from "../data/types";
import { capitalize, todayKey } from "../lib/dates";
import { deg } from "../lib/units";
import { occasionLabel } from "../planner/planner";
import { useForecast } from "../weather/ForecastProvider";

const FACETS = ["occasion", "temperature", "weather", "palette", "style", "comfort", "effort", "garment"] as const;
type Facet = (typeof FACETS)[number];
type Sel = string[]; // "facet:value"

const keyOf = (f: Facet, v: string) => `${f}:${v}`;
let autoApplied = false;
const split = (k: string) => k.split(/:(.*)/s).slice(0, 2) as [Facet, string];

// Find Your Look — faceted outfit catalog. OR within a facet, AND across facets.
export default function Lookbook() {
  const { data } = useWardrobe();
  const units = useUnits();
  const { day } = useForecast();
  const [params, setParams] = useSearchParams();
  const [sheet, setSheet] = useState(false);

  // Filters live in the URL, so "See similar" links and the back button just work.
  const sel: Sel = params.getAll("f");
  const setSel = (next: Sel) => {
    const p = new URLSearchParams();
    next.forEach((k) => p.append("f", k));
    setParams(p, { replace: true });
  };

  // Apply today's temperature automatically, once per visit to the app, until the user changes filters.
  const todayBands = day(todayKey())?.bands;
  useEffect(() => {
    if (autoApplied || !todayBands?.length) return;
    autoApplied = true;
    if (params.getAll("f").length === 0) {
      const p = new URLSearchParams();
      todayBands.forEach((b) => p.append("f", keyOf("temperature", b)));
      setParams(p, { replace: true });
    }
  }, [todayBands, params, setParams]);

  const values = useMemo(() => (data ? facetValues(data) : null), [data]);
  if (!data?.config || !values) return <p className="page loading">Opening the lookbook…</p>;
  const config = data.config;

  const label = (f: Facet, v: string) => {
    if (f === "occasion") return occasionLabel(config, v);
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
  const results = data.outfits.filter((o) => matches(o, sel));

  const toggle = (k: string) => {
    autoApplied = true;
    setSel(sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k]);
  };
  const clearAll = () => {
    autoApplied = true;
    setSel([]);
  };

  const groups = FACETS.map((f) => {
    const without = sel.filter((k) => !k.startsWith(f + ":"));
    const opts = values.all[f]
      .map((v) => ({ v, k: keyOf(f, v), count: data.outfits.filter((o) => values.of(o, f).includes(v) && matches(o, without)).length }))
      .filter((x) => x.count > 0 || sel.includes(x.k));
    return { f, opts };
  }).filter((g) => g.opts.length > 0);

  // When nothing matches, say which single filter is in the way.
  let why = "";
  if (results.length === 0 && sel.length) {
    const best = sel
      .map((k) => ({ k, n: data.outfits.filter((o) => matches(o, sel.filter((x) => x !== k))).length }))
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
                <button key={k} className={`pill ${on ? "is-on" : ""}`} aria-pressed={on} onClick={() => toggle(k)}>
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
      <header className="stack-6">
        <span className="eyebrow">Lookbook</span>
        <h1 className="serif page-title">Find Your Look</h1>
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
          <div className="row-between">
            <button className="pill pill-outline mobile-only" onClick={() => setSheet(true)}>
              <FilterIcon /> Filters{sel.length ? ` · ${sel.length}` : ""}
            </button>
            <span className="muted small">{resultLabel}</span>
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
                <LookCard key={o.id} o={o} data={data} tags={[occasionLabel(config, o.facets.occasion?.[0] ?? ""), tempSpan(o)]} />
              ))}
            </div>
          ) : (
            <p className="empty-box">{why || "No looks yet. Run the pipeline to generate some."}</p>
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

/** "Warm", or "Mild to hot" when it covers more than one band (they are in order, coldest first). */
function tempSpan(o: Outfit) {
  const t = o.facets.temperature ?? [];
  return capitalize(t.length > 1 ? `${t[0]} to ${t[t.length - 1]}` : (t[0] ?? ""));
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
  const of = (o: Outfit, f: Facet): string[] => (f === "garment" ? o.garments : (o.facets[f] ?? []));
  const cfg = data.config!;
  const vocab: Record<Facet, string[]> = {
    occasion: cfg.occasions.map((x) => x.id),
    temperature: cfg.facets.temperature ?? Object.keys(cfg.temperature_bands_c),
    weather: cfg.facets.weather ?? [],
    palette: cfg.facets.palette ?? [],
    style: cfg.facets.style ?? [],
    comfort: cfg.facets.comfort ?? [],
    effort: cfg.facets.effort ?? [],
    garment: data.garments.map((g) => g.id),
  };
  return { all: vocab, of };
}
