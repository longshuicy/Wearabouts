import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Working, workingLabel } from "../components/Working";
import { useAiConfirm } from "../components/AiConfirm";
import { EnhanceStopped } from "../components/EnhanceStopped";
import { GarmentArt } from "../components/FlatLay";
import { GarmentSheet } from "../components/GarmentSheet";
import { AiMark } from "../components/Icons";
import { PauseButton } from "../components/PauseButton";
import { LooksPanel } from "../components/LooksPanel";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Category, Garment } from "../data/types";
import { api } from "../lib/api";
import { capitalize } from "../lib/dates";
import { occasionLabel } from "../planner/planner";

const CATS: { id: Category | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "top", label: "Tops" },
  { id: "bottom", label: "Bottoms" },
  { id: "dress", label: "Dresses" },
  { id: "outerwear", label: "Outerwear" },
  { id: "shoes", label: "Shoes" },
  { id: "accessory", label: "Accessories" },
];

// The Wardrobe Audit — collection plus editorial analysis, in the spec's order.
export default function Wardrobe() {
  const { data, error, reload } = useWardrobe();
  const [cat, setCat] = useState<Category | "all" | "check">("all");
  const [allLinks, setAllLinks] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [uploading, setUploading] = useState<{ now: number; of: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const confirmAi = useAiConfirm();
  const fileInput = useRef<HTMLInputElement>(null);

  async function addPhotos(list: FileList | File[] | null) {
    const files = Array.from(list ?? []).filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
    if (!files.length) return;
    const n = files.length === 1 ? "1 photo" : `${files.length} photos`;
    const ok = await confirmAi(`Add ${n}?`, `Add ${n}`, [
      { task: "labelling", text: `Label ${n}` },
      { task: "enhance", text: `Enhance ${n}`, images: files.length, automatic: true },
      { task: "looks", text: "Build new looks from all your new pieces, then update the analysis (several requests)", automatic: true },
    ]);
    if (!ok) return;
    // One photo per request: any number can be picked, and a bad one doesn't stop the rest.
    setUploadError(null);
    const failed: string[] = [];
    try {
      for (const [i, file] of files.entries()) {
        setUploading({ now: i + 1, of: files.length });
        try {
          await api.uploadPhotos([file]);
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          failed.push(why.includes(file.name) ? why : `${file.name}: ${why}`);
        }
        if (i % 10 === 9) await reload().catch(() => undefined); // show progress
      }
      await reload();
    } finally {
      setUploading(null);
    }
    if (failed.length) {
      const added = files.length - failed.length;
      const shown = failed.slice(0, 10).join("; ") + (failed.length > 10 ? `; and ${failed.length - 10} more` : "");
      setUploadError(`Added ${added} of ${n}. Not added: ${shown}. Add only these again, so you don't get duplicates.`);
    }
  }
  // Leaving mid-upload would drop the photos not sent yet, so the browser asks first.
  const busyUploading = !!uploading;
  useEffect(() => {
    if (!busyUploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busyUploading]);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (uploading) return;
    void addPhotos(e.dataTransfer.files);
  };

  if (!data) return <p className="page loading">{error ? `Can't open the wardrobe: ${error}` : "Opening the wardrobe…"}</p>;
  const { garments, outfits, analysis, config, garmentById } = data;
  const name = (id: string) => garmentById.get(id)?.name ?? id;
  const looksWith = (id: string) => outfits.filter((o) => o.garments.includes(id));
  const cats = CATS.filter((c) => c.id === "all" || garments.some((g) => g.category === c.id));
  const needsCheck = garments.filter((g) => (g.status === "ready" && g.reviewed === false) || g.label_check);
  const shownCat = cat === "check" && !needsCheck.length ? "all" : cat; // the last one was just checked
  const items = shownCat === "all" ? garments : shownCat === "check" ? needsCheck : garments.filter((g) => g.category === shownCat);
  const links = analysis?.missing_links ?? [];
  const toCheck = garments.filter((g) => g.status === "ready" && g.reviewed === false).length;
  const odd = garments.filter((g) => g.label_check).length;
  const working = garments.filter((g) => g.status === "processing" || g.status === "labelling").length;
  const open = openId ? garmentById.get(openId) ?? null : null;
  const valueLabel = (facet: string, v: string) => (facet === "occasion" && config ? occasionLabel(config, v) : capitalize(v.replace(/-/g, " ")));

  return (
    <div className="page wardrobe">
      <header className="stack-6">
        <span className="eyebrow">Wardrobe</span>
        <h1 className="serif page-title">The Wardrobe Audit</h1>
        <p className="muted small">
          {garments.length} {garments.length === 1 ? "piece" : "pieces"}, {outfits.length} {outfits.length === 1 ? "look" : "looks"} between them.
          {toCheck > 0 && ` ${toCheck} new ${toCheck === 1 ? "piece" : "pieces"} to check.`}
          {odd > 0 && ` ${odd} ${odd === 1 ? "has a label that doesn't" : "have a label that doesn't"} fit the name.`}
          {working > 0 && ` Working on ${working}…`}
        </p>
      </header>

      <LooksPanel />

      <section
        className={`stack-12 audit-wide drop-target ${dragging ? "is-dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className="row-between">
          <h2 className="serif section-title">The Collection</h2>
          <button className="pill pill-dark" onClick={() => fileInput.current?.click()} disabled={!!uploading}>
            {uploading ? `Adding ${uploading.now} of ${uploading.of}…` : "+ Add pieces"}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*,.heic,.heif"
            multiple
            hidden
            onChange={(e) => {
              void addPhotos(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        <p className="small muted">Drop any number of photos here, one piece per photo. The background is removed, and the AI turns clothes upright and fills in the labels; you can correct anything after.</p>
        <PauseButton />
        <EnhanceStopped link />
        {uploadError && <p className="notice" role="alert">{uploadError}</p>}
        <div className="pill-scroll" role="group" aria-label="Category">
          {cats.map((c) => (
            <button key={c.id} className={`pill ${shownCat === c.id ? "is-on" : ""}`} aria-pressed={shownCat === c.id} onClick={() => setCat(c.id)}>
              {c.label}
            </button>
          ))}
          {needsCheck.length > 0 && (
            <button className={`pill ${shownCat === "check" ? "is-on" : ""}`} aria-pressed={shownCat === "check"} onClick={() => setCat("check")}>
              Needs a check ({needsCheck.length})
            </button>
          )}
        </div>
        <div className="garment-grid">
          {items.map((g) => (
            <button key={g.id} className="garment-tile" onClick={() => setOpenId(g.id)} aria-label={`${g.name}: ${workingLabel(g) ?? tileStatus(g) ?? "edit"}${g.enhanced ? ", AI-enhanced picture" : ""}`}>
              <div className="garment-tile-art">
                <GarmentArt g={g} small />
                <span className="tile-count" title="Looks this piece appears in">{looksWith(g.id).length}</span>
                <Working label={workingLabel(g)} />
                {tileStatus(g) && <span className={`tile-badge is-${tileTone(g)}`}>{tileStatus(g)}</span>}
              </div>
              <span className="small">{g.enhanced ? <MarkedName name={g.name} /> : g.name}</span>
            </button>
          ))}
        </div>
      </section>
      {open && <GarmentSheet garment={open} config={config} onClose={() => setOpenId(null)} />}

      {!analysis ? (
        <p className="empty-box">No wardrobe analysis yet.</p>
      ) : (
        <div className="audit-columns">
          <Section title="Your style">
            <div className="color-bar" role="img" aria-label={`Colour mix: ${analysis.stats.colors.slice(0, 4).map((c) => c.name).join(", ")}`}>
              {analysis.stats.colors.map((c) => (
                <span key={c.hex + c.name} style={{ flex: c.share, background: c.hex }} title={c.name} />
              ))}
            </div>
            <dl className="dna">
              <dt>Summary</dt>
              <dd>{analysis.style_dna.summary}</dd>
              {analysis.style_dna.silhouettes.length > 0 && (
                <>
                  <dt>Shapes</dt>
                  <dd>{analysis.style_dna.silhouettes.join(", ")}</dd>
                </>
              )}
              {analysis.style_dna.aesthetics.length > 0 && (
                <>
                  <dt>Styles</dt>
                  <dd>{analysis.style_dna.aesthetics.join(", ")}</dd>
                </>
              )}
            </dl>
          </Section>

          <Section title="Most used" empty={!analysis.heavy_lifters.length && "Nothing yet."}>
            {analysis.heavy_lifters.map((h, i) => {
              const g = garmentById.get(h.garment);
              return (
                <div key={h.garment} className="rank-row">
                  <span className="serif rank">{i + 1}</span>
                  {g && <span className="rank-art"><GarmentArt g={g} small /></span>}
                  <span className="stack-2 grow">
                    <span className="garment-name">{name(h.garment)}</span>
                    {h.note && <span className="muted small">{h.note}</span>}
                  </span>
                  <span className="muted small">{h.outfits} {h.outfits === 1 ? "look" : "looks"}</span>
                </div>
              );
            })}
          </Section>

          <Section title="Rarely used" empty={!analysis.forgotten.length && "Every piece is used in several looks."}>
            {analysis.forgotten.map((f) => {
              const g = garmentById.get(f.garment);
              const look = looksWith(f.garment)[0];
              return (
                <div key={f.garment} className="card row gap-12 align-start">
                  {g && <span className="forgotten-art"><GarmentArt g={g} small /></span>}
                  <div className="stack-4">
                    <span className="garment-name">{name(f.garment)}</span>
                    <span className="muted small">In {f.outfits} {f.outfits === 1 ? "look" : "looks"}</span>
                    <span className="small-body">{f.note}</span>
                    {look && <Link className="text-link" to={`/outfit/${look.id}`}>See {look.name}</Link>}
                  </div>
                </div>
              );
            })}
          </Section>

          <Section title="Similar pieces" empty={!analysis.redundant.length && "No near-duplicates."}>
            {analysis.redundant.map((r, i) => (
              <p key={i} className="body">
                <strong>{r.garments.map(name).join(", ")}.</strong> {r.note}
              </p>
            ))}
          </Section>

          <Section title="Laundry" empty={!analysis.laundry.length && "You have enough clean clothes for a week."}>
            {analysis.laundry.map((l) => (
              <p key={l.title} className="body"><strong>{l.title}.</strong> {l.note}</p>
            ))}
          </Section>

          <Section title="Gaps" empty={!links.length && "No gaps found."}>
            {(allLinks ? links : links.slice(0, 6)).map((m) => (
              <div key={m.facet + m.value} className="link-row">
                <span className="eyebrow link-facet">{valueLabel(m.facet, m.value)}</span>
                <span className="small-body">{m.note}</span>
              </div>
            ))}
            {links.length > 6 && (
              <button className="text-btn" onClick={() => setAllLinks((v) => !v)}>
                {allLinks ? "Show fewer" : `Show all ${links.length}`}
              </button>
            )}
          </Section>

          <Section title="Worth adding" empty={!analysis.worth_adding.length && "No suggestions. Nothing would add enough new looks."}>
            <p className="muted small">Ranked by how many new looks each one adds.</p>
            {[...analysis.worth_adding].sort((a, b) => a.priority - b.priority).map((a, i) => (
              <div key={a.name} className="add-row">
                <span className="serif rank big">{i + 1}</span>
                <div className="stack-4 grow">
                  <div className="row-between align-base">
                    <span className="garment-name">{a.name}</span>
                    <span className="unlocks">+{a.new_outfits} {a.new_outfits === 1 ? "look" : "looks"}</span>
                  </div>
                  <span className="small-body">{a.why}</span>
                  {a.pairs_with.length > 0 && <span className="muted small">Pairs with {a.pairs_with.map((p) => name(p).toLowerCase()).join(", ")}</span>}
                </div>
              </div>
            ))}
          </Section>
        </div>
      )}

    </div>
  );
}

function Section({ title, children, empty }: { title: string; children?: ReactNode; empty?: string | false }) {
  return (
    <section className="audit-section">
      <h2 className="serif section-title">{title}</h2>
      {empty ? <p className="muted small-body">{empty}</p> : children}
    </section>
  );
}

/** The name with the AI mark, which stays on the same line as the last word. */
function MarkedName({ name }: { name: string }) {
  const cut = name.lastIndexOf(" ") + 1;
  return <>{name.slice(0, cut)}<span className="nowrap">{name.slice(cut)} <AiMark /></span></>;
}

function tileTone(g: Garment): string {
  return g.status === "failed" ? "failed" : tileStatus(g) === "Paused" ? "paused" : "check";
}

function tileStatus(g: Garment): string | null {
  if (g.status === "failed") return "Failed";
  if (g.status === "paused" || g.enhance_status === "paused") return "Paused";
  if (g.status === "ready" && g.reviewed === false) return "Check me";
  if (g.label_check) return "Check label";
  return null;
}
