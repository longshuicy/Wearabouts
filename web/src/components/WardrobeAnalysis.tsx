import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAiConfirm } from "./AiConfirm";
import { GarmentArt } from "./FlatLay";
import { useBuild } from "../data/BuildProvider";
import { isExtra } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Garment } from "../data/types";
import { api } from "../lib/api";
import { colorMix } from "../lib/colors";
import { capitalize } from "../lib/dates";
import { occasionLabel } from "../planner/planner";

// What the wardrobe says about you, in four parts that answer one question each (?part=...).
// Counts are worked out here from your pieces as they are now; the notes are the AI's, from its last run.

const PARTS = {
  style: "Your style",
  ideas: "Inspiration",
  pieces: "How you use it",
  next: "What’s missing",
} as const;
type Part = keyof typeof PARTS;

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function WardrobeAnalysis({ onOpen }: { onOpen: (id: string) => void }) {
  const { data } = useWardrobe();
  const { pending, setPending, active, held } = useBuild();
  const confirmAi = useAiConfirm();
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [allGaps, setAllGaps] = useState(false);
  if (!data) return null;
  const { garments, outfits, analysis: a, config, garmentById } = data;
  const wanted = params.get("part") ?? "";
  const part: Part = wanted in PARTS ? (wanted as Part) : "style";
  const go = (p: Part) => setParams({ tab: "analysis", ...(p !== "style" && { part: p }) }, { replace: true });

  async function update() {
    setError(null);
    const ok = await confirmAi("Update your wardrobe analysis?", "Update analysis", [{ task: "looks", text: "Rewrite the wardrobe analysis (up to 7 requests). Your looks stay as they are" }]);
    if (!ok) return;
    try {
      setPending(await api.refreshAnalysis());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const uses = new Map<string, number>();
  for (const o of outfits) for (const id of o.garments) uses.set(id, (uses.get(id) ?? 0) + 1);
  const clothes = garments.filter((g) => g.category && !isExtra(g));
  const unused = clothes.filter((g) => !uses.get(g.id));
  const name = (id: string) => garmentById.get(id)?.name ?? "A piece you removed";
  const valueLabel = (facet: string, v: string) => (facet === "occasion" && config ? occasionLabel(config, v) : capitalize(v.replace(/-/g, " ")));
  const own = (ids: string[]) => ids.map((id) => garmentById.get(id)).filter((g): g is Garment => !!g);
  const row = (ids: string[]) => <Pieces items={own(ids)} onOpen={onOpen} />;

  return (
    <div className="stack-24">
      <div className="row-between wrap">
        <p className="muted analysis-text">
          {!a ? "No wardrobe analysis yet."
            : a.stale ? "Your wardrobe or looks have changed since this was written."
            : a.computed_at ? `Written ${new Date(a.computed_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.` : ""}
        </p>
        <button className="pill pill-sm" onClick={() => void update()} disabled={!pending?.model || active || held} title={pending?.model ? undefined : "Choose a model for looks and analysis in Settings first"}>
          Update analysis
        </button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}

      <dl className="facts">
        <Fact value={garments.length} label={garments.length === 1 ? "piece" : "pieces"} />
        <Fact value={outfits.length} label={outfits.length === 1 ? "look" : "looks"} />
        <Fact value={`${clothes.length ? Math.round(((clothes.length - unused.length) / clothes.length) * 100) : 0}%`} label="of your clothes are in a look" />
        <Fact value={unused.length} label="not in any look yet" />
      </dl>

      <div className="pill-scroll" role="tablist" aria-label="Analysis">
        {(Object.keys(PARTS) as Part[]).map((p) => (
          <button key={p} role="tab" aria-selected={part === p} aria-controls="analysis-part" className={`pill ${part === p ? "is-on" : ""}`} onClick={() => go(p)}>{PARTS[p]}</button>
        ))}
      </div>

      <div id="analysis-part" role="tabpanel" aria-label={PARTS[part]} className="analysis-part">
        {part === "style" && (
          <>
            {a && (
              <Section title={a.style_dna.headline || "In short"} wide>
                <p className="analysis-lead">{a.style_dna.summary}</p>
                <Tags label="Shapes" items={a.style_dna.silhouettes} />
                <Tags label="Styles" items={a.style_dna.aesthetics} />
              </Section>
            )}
            <Section title="By the numbers" wide><Numbers garments={clothes} /></Section>
            {!!a?.style_dna.traits?.length && (
              <Section title="Up close" wide>
                <dl className="traits">
                  {a.style_dna.traits.map((t) => <div key={t.aspect}><dt>{capitalize(t.aspect)}</dt><dd>{t.note}</dd></div>)}
                </dl>
              </Section>
            )}
            {!!a?.style_dna.formulas?.length && (
              <Section title="Combinations that work for you" wide>
                <div className="card-grid">
                  {a.style_dna.formulas.map((f) => (
                    <article key={f.name} className="card stack-8">
                      <h3 className="card-title">{f.name}</h3>
                      {row(f.garments)}
                      <p className="analysis-text">{f.note}</p>
                    </article>
                  ))}
                </div>
              </Section>
            )}
          </>
        )}

        {part === "ideas" && (a?.inspiration ? (
          <>
            <Section title="Styles to try" note="From closest to how you dress now, to a small stretch. The pieces are yours." wide>
              <div className="card-grid">
                {a.inspiration.styles.map((s) => (
                  <article key={s.name} className="card stack-8">
                    <h3 className="card-title">{s.name}</h3>
                    {row(s.garments)}
                    <p className="analysis-text">{s.why}</p>
                    <p className="analysis-text"><strong>Try it:</strong> {s.try_it}</p>
                    <Outside href={`https://www.pinterest.com/search/pins/?q=${encodeURIComponent(`${s.name} outfits`)}`}>See pictures</Outside>
                  </article>
                ))}
              </div>
            </Section>
            <Section title="Brands to look at" note="For ideas, not a shopping list. Suggested by the AI from what it knows, so check them yourself." wide>
              <div className="card-grid">
                {a.inspiration.brands.map((b) => (
                  <article key={b.name} className="card stack-6">
                    <div className="row-between align-base">
                      <h3 className="card-title">{b.name}</h3>
                      <span className="muted small">{capitalize(b.price)}</span>
                    </div>
                    <p className="analysis-text">{b.known_for}</p>
                    <p className="analysis-text muted">{b.why}</p>
                    <Outside href={`https://www.google.com/search?q=${encodeURIComponent(`${b.name} clothing`)}`}>Look it up</Outside>
                  </article>
                ))}
              </div>
            </Section>
            {a.inspiration.searches.length > 0 && (
              <Section title="Search for pictures" note="Opens Pinterest." wide>
                <div className="pill-row">
                  {a.inspiration.searches.map((q) => (
                    <a key={q} className="pill" href={`https://www.pinterest.com/search/pins/?q=${encodeURIComponent(q)}`} target="_blank" rel="noreferrer">{q}</a>
                  ))}
                </div>
              </Section>
            )}
          </>
        ) : (
          <p className="empty-box wide">
            Styles, brands and picture searches picked for your wardrobe will appear here the next time the AI updates your analysis.
            {!pending?.model && <> First choose a model in <Link to="/settings">Settings</Link>.</>}
          </p>
        ))}

        {part === "pieces" && (
          <>
            <Section title="Most used" empty={!a?.heavy_lifters.length && "Nothing yet."}>
              {a?.heavy_lifters.map((h) => (
                <PieceNote key={h.garment} g={garmentById.get(h.garment)} name={name(h.garment)} side={many(uses.get(h.garment) ?? 0, "look")} onOpen={onOpen}>{h.note}</PieceNote>
              ))}
            </Section>
            <Section title="Ideas for rarely used pieces" empty={!a?.forgotten.length && "Every piece is used in several looks."}>
              {a?.forgotten.map((f) => (
                <PieceNote key={f.garment} g={garmentById.get(f.garment)} name={name(f.garment)} side={many(uses.get(f.garment) ?? 0, "look")} onOpen={onOpen}>{f.note}</PieceNote>
              ))}
            </Section>
            <Section title={`Not in any look yet (${unused.length})`} wide empty={!unused.length && "Everything you own is in a look."}>
              <Pieces items={unused} onOpen={onOpen} />
            </Section>
            <Section title="Similar pieces" wide empty={!a?.redundant.length && "No near-duplicates."}>
              <div className="card-grid">
                {a?.redundant.map((r, i) => (
                  <article key={i} className="card stack-8">
                    {row(r.garments)}
                    <p className="analysis-text">{r.note.replace(/\s*\(?\bimg-\d+\b\)?/g, "")}</p>
                  </article>
                ))}
              </div>
            </Section>
          </>
        )}

        {part === "next" && (
          <>
            <Section title="Gaps" note="Days and weather you have few looks for." empty={!a?.missing_links.length && "No gaps found."}>
              {(allGaps ? a?.missing_links : a?.missing_links.slice(0, 6))?.map((m) => (
                <div key={m.facet + m.value} className="note-row stack-2">
                  <div className="row-between align-base"><strong>{valueLabel(m.facet, m.value)}</strong><span className="muted small nowrap">{many(m.outfits, "look")}</span></div>
                  <p className="analysis-text">{m.note}</p>
                </div>
              ))}
              {(a?.missing_links.length ?? 0) > 6 && <button className="text-btn" onClick={() => setAllGaps((v) => !v)}>{allGaps ? "Show fewer" : `Show all ${a?.missing_links.length}`}</button>}
            </Section>
            <Section title="Worth adding" note="Ranked by how many new looks each one adds." empty={!a?.worth_adding.length && "No suggestions. Nothing would add enough new looks."}>
              {[...(a?.worth_adding ?? [])].sort((x, y) => x.priority - y.priority).map((w) => (
                <div key={w.name} className="note-row stack-6">
                  <div className="row-between align-base"><strong>{w.name}</strong><span className="unlocks">+{many(w.new_outfits, "look")}</span></div>
                  <p className="analysis-text">{w.why}</p>
                  {w.pairs_with.length > 0 && <><span className="muted small">Goes with</span>{row(w.pairs_with)}</>}
                </div>
              ))}
            </Section>
            <Section title="Laundry" wide empty={!a?.laundry.length && "You have enough clean clothes for a week."}>
              {a?.laundry.map((l) => <p key={l.title} className="analysis-text"><strong>{l.title}.</strong> {l.note}</p>)}
            </Section>
          </>
        )}
      </div>
    </div>
  );
}

function Fact({ value, label }: { value: number | string; label: string }) {
  return <div><dd className="serif">{value}</dd><dt>{label}</dt></div>;
}

function Section({ title, note, wide = false, empty, children }: { title: string; note?: string; wide?: boolean; empty?: string | false; children?: ReactNode }) {
  return (
    <section className={`stack-12 ${wide ? "wide" : ""}`}>
      <div className="stack-2">
        <h2 className="serif section-title">{title}</h2>
        {note && !empty && <p className="analysis-text muted">{note}</p>}
      </div>
      {empty ? <p className="analysis-text muted">{empty}</p> : children}
    </section>
  );
}

function Tags({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return <p className="analysis-text"><span className="muted">{label}:</span> {items.join(", ").toLowerCase()}</p>;
}

/** Small pictures of pieces; click one to open it. */
function Pieces({ items, onOpen }: { items: Garment[]; onOpen: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="piece-row">
      {items.map((g) => (
        <button key={g.id} className="overview-tile" title={g.name} aria-label={g.name} onClick={() => onOpen(g.id)}><GarmentArt g={g} small /></button>
      ))}
    </div>
  );
}

function PieceNote({ g, name, side, onOpen, children }: { g?: Garment; name: string; side: string; onOpen: (id: string) => void; children: ReactNode }) {
  return (
    <div className="note-row row gap-12 align-start">
      {g && <Pieces items={[g]} onOpen={onOpen} />}
      <div className="stack-2 grow">
        <div className="row-between align-base"><strong>{name}</strong><span className="muted small nowrap">{side}</span></div>
        <p className="analysis-text">{children}</p>
      </div>
    </div>
  );
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return <a className="text-link" href={href} target="_blank" rel="noreferrer">{children} ↗</a>;
}

const DRESSINESS = ["Very casual", "Casual", "Smart casual", "Dressy", "Formal"];

/** The profile that needs no AI: colors, styles, dressiness, patterns and shapes, counted from the labels. */
function Numbers({ garments }: { garments: Garment[] }) {
  const colors = colorMix(garments);
  const count = (label: (g: Garment) => string[]) => {
    const n = new Map<string, number>();
    for (const g of garments) for (const v of new Set(label(g))) if (v) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n].sort((x, y) => y[1] - x[1]);
  };
  const dressy = count((g) => (g.formality ? [DRESSINESS[g.formality - 1]] : [])).sort((x, y) => DRESSINESS.indexOf(x[0]) - DRESSINESS.indexOf(y[0]));
  const bars: [string, [string, number][]][] = [
    ["Styles", count((g) => g.styles ?? [])],
    ["Dressiness", dressy],
    ["Patterns", count((g) => [g.pattern?.toLowerCase()])],
    ["Shapes", count((g) => [g.silhouette?.toLowerCase()])],
  ];
  return (
    <div className="stack-16">
      {colors.length > 0 && (
        <div className="stack-6">
          <div className="color-bar" role="img" aria-label={`Color mix: ${colors.slice(0, 5).map((c) => `${c.name} ${Math.round(c.share * 100)}%`).join(", ")}`}>
            {colors.map((c) => <span key={c.name} style={{ flex: c.share * 100, background: c.hex }} title={`${c.name} ${Math.round(c.share * 100)}%`} />)}
          </div>
          <span className="analysis-text muted">{colors.slice(0, 5).map((c) => `${capitalize(c.name)} ${Math.round(c.share * 100)}%`).join(" · ")}</span>
        </div>
      )}
      <div className="bar-groups">
        {bars.filter(([, rows]) => rows.length).map(([title, rows]) => (
          <div key={title} className="stack-6">
            <h3 className="card-title">{title}</h3>
            {rows.slice(0, 5).map(([text, n]) => (
              <div key={text} className="bar-row" title={many(n, "piece")}>
                <span>{capitalize(text)}</span>
                <span className="bar"><span style={{ width: `${(n / garments.length) * 100}%` }} /></span>
                <span className="muted">{Math.round((n / garments.length) * 100)}%</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
