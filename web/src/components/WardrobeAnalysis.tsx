import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAiConfirm } from "./AiConfirm";
import { GarmentArt } from "./FlatLay";
import { LooksLink } from "./LooksLink";
import { useBuild } from "../data/BuildProvider";
import { comboName, isExtra } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Garment } from "../data/types";
import { api } from "../lib/api";
import { capitalize } from "../lib/dates";
import { wardrobeProfile } from "../lib/profile";
import { usage, type Gap } from "../lib/usage";
import { occasionLabel } from "../planner/planner";

// What the wardrobe says about you, in four parts that answer one question each (?part=...).
// Counts, and which pieces and gaps are listed, are worked out here from your pieces and looks as they are now;
// the notes are the AI's, from its last run.

const PARTS = {
  style: "Your style",
  ideas: "Inspiration",
  pieces: "How you use it",
  next: "What’s missing",
} as const;
type Part = keyof typeof PARTS;
const RARE_SHOWN = 8;

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function WardrobeAnalysis({ onOpen }: { onOpen: (id: string) => void }) {
  const { data } = useWardrobe();
  const { pending, setPending, active, held } = useBuild();
  const confirmAi = useAiConfirm();
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [allGaps, setAllGaps] = useState(false);
  const [allRare, setAllRare] = useState(false);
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

  const { uses, most, rare, gaps } = usage(data);
  const clothes = garments.filter((g) => g.category && !isExtra(g));
  const unused = clothes.filter((g) => !uses.get(g.id));
  const valueLabel = (facet: string, v: string) => (facet === "occasion" && config ? occasionLabel(config, v) : capitalize(v.replace(/-/g, " ")));
  const own = (ids: string[]) => ids.map((id) => garmentById.get(id)).filter((g): g is Garment => !!g);
  const row = (ids: string[]) => <Pieces items={own(ids)} onOpen={onOpen} />;

  return (
    <div className="stack-24">
      <div>
        <div className="pill-scroll" role="tablist" aria-label="Analysis">
          {(Object.keys(PARTS) as Part[]).map((p) => (
            <button key={p} role="tab" aria-selected={part === p} aria-controls="analysis-part" className={`pill ${part === p ? "is-on" : ""}`} onClick={() => go(p)}>{PARTS[p]}</button>
          ))}
        </div>
        <div className="row wrap gap-8 muted small part-note">
          <span>
            {!a ? "No wardrobe analysis yet."
              : !a.computed_at ? ""
              : `AI notes from ${new Date(a.computed_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.${a.stale ? " Counts and lists are up to date." : ""}`}
          </span>
          <button className="link-btn" onClick={() => void update()} disabled={!pending?.model || active || held} title={pending?.model ? undefined : "Choose a model for looks and analysis in Settings first"}>
            Update analysis
          </button>
        </div>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}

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
                  {a.style_dna.formulas.filter((f) => own(f.garments).length > 1).map((f) => (
                    <article key={f.garments.join()} className="card stack-8">
                      <h3 className="card-title">{comboName(own(f.garments))}</h3>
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
            <dl className="facts wide">
              <Fact value={garments.length} label={garments.length === 1 ? "piece" : "pieces"} />
              <Fact value={outfits.length} label={outfits.length === 1 ? "look" : "looks"} to={outfits.length ? "/lookbook" : undefined} />
              <Fact value={`${clothes.length ? Math.round(((clothes.length - unused.length) / clothes.length) * 100) : 0}%`} label="of your clothes are in a look" />
              <Fact value={unused.length} label="not in any look yet" to={unused.length ? "/wardrobe?show=unused" : undefined} />
            </dl>
            <Section title="Most used" empty={!most.length && "Nothing yet."}>
              {most.map((p) => <PieceNote key={p.g.id} g={p.g} looks={p.looks} onOpen={onOpen}>{p.note}</PieceNote>)}
            </Section>
            <Section title={`Rarely used (${rare.length})`} note="In one look at most." empty={!rare.length && (outfits.length ? "Every piece is used in several looks." : "No looks yet.")}>
              {(allRare ? rare : rare.slice(0, RARE_SHOWN)).map((p) => (
                <PieceNote key={p.g.id} g={p.g} looks={p.looks} onOpen={onOpen} action={<Link className="text-link" to={`/look/new?with=${p.g.id}`} aria-label={`Build a look with ${p.g.name}`}>Build a look</Link>}>{p.note}</PieceNote>
              ))}
              {rare.length > RARE_SHOWN && <button className="text-btn" onClick={() => setAllRare((v) => !v)}>{allRare ? "Show fewer" : `Show all ${rare.length}`}</button>}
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
            <Section title="Gaps" note="Days and weather you have few looks for." empty={!gaps.length && (outfits.length ? "No gaps found." : "No looks yet.")}>
              {(allGaps ? gaps : gaps.slice(0, 6)).map((m) => (
                <div key={m.facet + m.value} className="note-row stack-2">
                  <div className="row-between align-base"><strong>{valueLabel(m.facet, m.value)}</strong><GapLooks gap={m} label={valueLabel(m.facet, m.value)} /></div>
                  {m.note && <p className="analysis-text">{m.note}</p>}
                </div>
              ))}
              {gaps.length > 6 && <button className="text-btn" onClick={() => setAllGaps((v) => !v)}>{allGaps ? "Show fewer" : `Show all ${gaps.length}`}</button>}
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
          </>
        )}
      </div>
    </div>
  );
}

function Fact({ value, label, to }: { value: number | string; label: string; to?: string }) {
  return <div><dd className="serif">{value}</dd><dt>{to ? <Link to={to}>{label}</Link> : label}</dt></div>;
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

function PieceNote({ g, looks, onOpen, action, children }: { g: Garment; looks: number; onOpen: (id: string) => void; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="note-row row gap-12 align-start">
      <Pieces items={[g]} onOpen={onOpen} />
      <div className="stack-2 grow">
        <div className="row-between align-base"><strong>{g.name}</strong>{looks ? <LooksLink g={g} className="looks-link" /> : <span className="muted small nowrap">0 looks</span>}</div>
        {children && <p className="analysis-text">{children}</p>}
        {action && <div>{action}</div>}
      </div>
    </div>
  );
}

/** Opens the Lookbook with the looks a gap does have. It has no filter for activities. */
function GapLooks({ gap: { facet, value, looks }, label }: { gap: Gap; label: string }) {
  const text = many(looks, "look");
  if (!looks || facet === "activity") return <span className="muted small nowrap">{text}</span>;
  return <Link className="looks-link" to={`/lookbook?f=${encodeURIComponent(`${facet}:${value}`)}`} aria-label={`${label}: see ${text}`}>{text}</Link>;
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return <a className="text-link" href={href} target="_blank" rel="noreferrer">{children} ↗</a>;
}

/** The profile that needs no AI, counted from the labels. */
function Numbers({ garments }: { garments: Garment[] }) {
  const { colors, bars } = wardrobeProfile(garments);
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
        {bars.map(([title, rows]) => (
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
