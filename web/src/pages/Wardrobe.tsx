import { useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Working, workingLabel } from "../components/Working";
import { useAiConfirm } from "../components/AiConfirm";
import { EnhanceStopped } from "../components/EnhanceStopped";
import { GarmentArt, tileScales } from "../components/FlatLay";
import { GarmentSheet } from "../components/GarmentSheet";
import { AiMark, CategoryIcon } from "../components/Icons";
import { PauseButton } from "../components/PauseButton";
import { TypePills } from "../components/TypePills";
import { Overview } from "../components/Overview";
import { WardrobeAnalysis } from "../components/WardrobeAnalysis";
import { Hamper } from "../components/Hamper";
import { LaundryPaceTable } from "../components/LaundryPace";
import { LooksLink } from "../components/LooksLink";
import { LooksPanel } from "../components/LooksPanel";
import { canBeInLook, CATEGORIES, isExtra, MAX_PIECES } from "../data/categories";
import { useBuild } from "../data/BuildProvider";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Category, Garment } from "../data/types";
import { api } from "../lib/api";
import { colorMix, colorOrder } from "../lib/colors";
import { capitalize } from "../lib/dates";
import { readJson, writeJson } from "../lib/storage";
import { matcher } from "../lib/search";

const SORTS = { newest: "Newest", name: "Name", color: "Color", used: "Most used" } as const;
type Sort = keyof typeof SORTS;
const SORT_KEY = "wearabouts:wardrobe-sort";
const VIEW_KEY = "wearabouts:wardrobe-view";

const TABS = ["collection", "analysis", "laundry", "looks"] as const;
type Tab = (typeof TABS)[number];

// Four tabs: the pieces (Collection), what the AI makes of them (Analysis, ?tab=analysis), what needs
// washing (Laundry, ?tab=laundry) and building looks from them (New looks, ?tab=looks). The other tabs show a build only while it
// is running or paused, because pieces are locked then; a failed one just marks the New looks tab.
export default function Wardrobe() {
  const { data, error, reload } = useWardrobe();
  const [cat, setCat] = useState<Category | "all" | "check">("all");
  const [type, setType] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const tab: Tab = TABS.find((t) => t === asked) ?? "collection";
  const { pending, active, held } = useBuild();
  const failed = pending?.job?.status === "failed";
  const [sort, setSort] = useState<Sort>(() => {
    const saved = readJson<string>(SORT_KEY);
    return saved && saved in SORTS ? (saved as Sort) : "newest";
  });
  // "all": everything at once, as small pictures. "large": fewer, with names.
  const [view, setView] = useState<"all" | "large">(() => (readJson<string>(VIEW_KEY) === "large" ? "large" : "all"));
  const [search, setSearch] = useState("");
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
  const { outfits, config, garmentById } = data;
  const garments = data.garments.filter(matcher(search)); // every count below follows the search
  const cats = [
    { id: "all" as const, many: "All", count: garments.length },
    ...CATEGORIES.map((c) => ({ ...c, count: garments.filter((g) => g.category === c.id).length })),
  ];
  const uses = new Map<string, number>();
  for (const o of outfits) for (const id of o.garments) uses.set(id, (uses.get(id) ?? 0) + 1);
  const used = (g: Garment) => uses.get(g.id) ?? 0;
  const unused = garments.filter((g) => g.category && !isExtra(g) && !used(g)); // as counted on the Analysis tab
  const showUnused = params.get("show") === "unused"; // in the address, so Analysis can link to it
  const needsCheck = garments.filter((g) => (g.status === "ready" && g.reviewed === false) || g.label_check);
  const shownCat = showUnused ? "unused" : cat === "check" && !needsCheck.length ? "all" : cat; // the last one was just checked
  const ofCat = shownCat === "all" ? garments : shownCat === "check" ? needsCheck : shownCat === "unused" ? unused : garments.filter((g) => g.category === shownCat);
  const shownType = ofCat.some((g) => g.type === type) ? type : null; // its last piece may just have been changed
  const inCat = shownType ? ofCat.filter((g) => g.type === shownType) : ofCat;
  const shownCategory = CATEGORIES.find((c) => c.id === shownCat);
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  // Selecting pieces for a new look: in the address (?pick=), so going back from the look editor keeps them.
  const picked = params.get("pick");
  const chosen = picked === null ? null : picked.split(",").filter((id) => canBeInLook(garmentById.get(id)));
  const blocked = (g: Garment) => !!chosen && !chosen.includes(g.id) && (chosen.length >= MAX_PIECES || !canBeInLook(g));
  const tap = (id: string) => {
    if (!chosen) setOpenId(id);
    else setParam("pick", (chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]).join(","));
  };
  const pick = (c: typeof cat) => {
    setCat(c);
    setType(null);
    if (showUnused) setParam("show", null);
  };
  const newest = [...inCat].reverse(); // the backend sends them in the order they were added
  const items =
    sort === "name" ? newest.sort((a, b) => a.name.localeCompare(b.name))
    : sort === "color" ? newest.sort((a, b) => colorOrder(a) - colorOrder(b))
    : sort === "used" ? newest.sort((a, b) => used(b) - used(a))
    : newest;
  const scaleOf = tileScales(items);
  const colors = colorMix(inCat);
  const extras = new Set(data.garments.filter(isExtra).map((g) => g.id)); // looks aren't built around those
  const ready = [...(pending?.new ?? []), ...(pending?.changed ?? [])].filter((id) => !extras.has(id)).length;
  const working = data.garments.filter((g) => g.status === "processing" || g.status === "labelling").length;
  const open = openId ? garmentById.get(openId) ?? null : null;

  return (
    <div
      className={`page wardrobe drop-target ${dragging ? "is-dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <header>
        <div className="row-between wrap">
          <div className="page-lead">
            <h1 className="serif page-title">Wardrobe</h1>
            <p className="muted small">
              {data.garments.length} {data.garments.length === 1 ? "piece" : "pieces"} · {outfits.length} {outfits.length === 1 ? "look" : "looks"}
              {working > 0 && ` · working on ${working}…`}
            </p>
          </div>
          <div className="row gap-8">
            {data.garments.length > 0 && <Link className="pill" to="/magazine" title="Your whole wardrobe as a magazine, to save or print">Export as PDF</Link>}
            <button className="pill pill-dark" onClick={() => fileInput.current?.click()} disabled={!!uploading} title="One piece per photo. You can also drop photos on this page.">
              {uploading ? `Adding ${uploading.now} of ${uploading.of}…` : "+ Add pieces"}
            </button>
          </div>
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
      </header>

      <PauseButton />
      <EnhanceStopped link />
      {uploadError && <p className="notice" role="alert">{uploadError}</p>}
      {tab !== "looks" && (active || held) && <LooksPanel slim />}

      <div className="page-tabs" role="tablist" aria-label="Wardrobe">
        {TABS.map((t) => (
          <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="wardrobe-panel" onClick={() => setParams(t === "collection" ? {} : { tab: t }, { replace: true })}>
            {t === "looks" ? <>New looks{ready > 0 && <span className="count" title={`${ready} new or corrected pieces to build looks from`}> ({ready})</span>}{failed && <span className="overview-flag tab-flag" role="img" aria-label="The last run didn’t work" title="The last run didn’t work" />}</> : capitalize(t)}
          </button>
        ))}
      </div>

      {tab === "collection" && <section id="wardrobe-panel" role="tabpanel" aria-labelledby="tab-collection" className="stack-12">
        <div className="collection-bar">
          <input className="field search" type="search" aria-label="Search your pieces" placeholder="Search, e.g. black wool or summer dress" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="view-switch" role="group" aria-label="View">
            {([["all", "All at once"], ["large", "Large"]] as const).map(([v, text]) => (
              <button key={v} aria-pressed={view === v} onClick={() => {
                setView(v);
                writeJson(VIEW_KEY, v);
              }}>{text}</button>
            ))}
          </div>
          <label className="row gap-8 small">
            <span className="muted sort-label">Sort by</span>
            <select aria-label="Sort by" value={sort} onChange={(e) => {
              setSort(e.target.value as Sort);
              writeJson(SORT_KEY, e.target.value);
            }}>
              {Object.entries(SORTS).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
            </select>
          </label>
          <button className={`pill ${chosen ? "is-on" : ""}`} aria-pressed={!!chosen} title="Select pieces to build a look from" onClick={() => setParam("pick", chosen ? null : "")}>Select</button>
        </div>
        <div className="pill-scroll" role="group" aria-label="Category">
          {needsCheck.length > 0 && (
            <button className={`pill pill-sm pill-check ${shownCat === "check" ? "is-on" : ""}`} aria-pressed={shownCat === "check"} onClick={() => pick("check")}>
              Needs a check <span className="count">({needsCheck.length})</span>
            </button>
          )}
          {(unused.length > 0 || showUnused) && (
            <button className={`pill pill-sm ${showUnused ? "is-on" : ""}`} aria-pressed={showUnused} onClick={() => {
              setType(null);
              setParam("show", "unused");
            }}>
              Not in a look <span className="count">({unused.length})</span>
            </button>
          )}
          {cats.map((c) => (
            <button key={c.id} className={`pill pill-sm ${shownCat === c.id ? "is-on" : ""}`} aria-pressed={shownCat === c.id} aria-label={`${c.many} (${c.count})`} data-tip={c.id === "all" || shownCat === c.id ? undefined : c.many} onClick={() => pick(c.id)}>
              {c.id !== "all" && <CategoryIcon category={c.id} />}{(c.id === "all" || shownCat === c.id) && c.many} <span className="count">({c.count})</span>
            </button>
          ))}
        </div>
        {shownCategory && <TypePills category={shownCategory.id} garments={ofCat} value={shownType} onChange={setType} />}
        {inCat.length === 0 && (
          <p className="empty-box">
            {showUnused && !search.trim() ? "Every piece is in a look." : search.trim() ? `Nothing${shownCategory ? ` in ${shownCategory.many.toLowerCase()}` : ""} matches “${search.trim()}”.` : shownCategory && garments.length ? `No ${shownCategory.many.toLowerCase()} yet. Add photos, one piece per photo.` : "No pieces yet. Add photos of your clothes, one piece per photo."}
          </p>
        )}
        {colors.length > 0 && <div className="collection-bar">
          {colors.length > 0 && (
            <div className="grow row gap-12">
              <div className="color-bar is-slim grow" role="img" aria-label={`Color mix: ${colors.slice(0, 4).map((c) => `${c.name} ${Math.round(c.share * 100)}%`).join(", ")}`}>
                {colors.map((c) => (
                  <span key={c.name} style={{ flex: c.share * 100, background: c.hex }} title={`${c.name} ${Math.round(c.share * 100)}%`} />
                ))}
              </div>
              <span className="muted small nowrap">Mostly {colors.slice(0, 3).map((c) => c.name).join(", ")}</span>
            </div>
          )}
        </div>}
        {view === "all" ? (
          <Overview items={items} flag={tileStatus} onOpen={tap} chosen={chosen} blocked={blocked} />
        ) : <div className="garment-grid">
          {items.map((g) => (
            <div key={g.id} className="tile-cell">
            <button className={`garment-tile ${chosen?.includes(g.id) ? "is-chosen" : ""}`} onClick={() => tap(g.id)} aria-pressed={chosen ? chosen.includes(g.id) : undefined} disabled={blocked(g)} aria-label={`${g.name}: ${workingLabel(g) ?? tileStatus(g) ?? (chosen ? "select" : "edit")}${g.enhanced ? ", AI-enhanced picture" : ""}`}>
              <div className="garment-tile-art">
                <GarmentArt g={g} small scale={scaleOf(g)} />
                <Working label={workingLabel(g)} />
                {tileStatus(g) && <span className={`tile-badge is-${tileTone(g)}`}>{tileStatus(g)}</span>}
              </div>
              <span className="small">{g.enhanced ? <MarkedName name={g.name} /> : g.name}</span>
            </button>
            {chosen || !used(g) ? <span className="tile-count" title="Looks this piece appears in">{used(g)}</span> : <LooksLink g={g} className="tile-count" />}
            </div>
          ))}
        </div>}
        {chosen && (
          <div className="select-bar" role="region" aria-label="Selected pieces">
            <span className="small nowrap" role="status">{chosen.length ? `${chosen.length} selected${chosen.length >= MAX_PIECES ? ", the most a look can have" : ""}` : "Tap pieces to select them"}</span>
            <div className="piece-row grow">
              {chosen.map((id) => {
                const g = garmentById.get(id)!;
                return <button key={id} className="overview-tile" title={`Remove ${g.name}`} aria-label={`Remove ${g.name}`} onClick={() => tap(id)}><GarmentArt g={g} small /></button>;
              })}
            </div>
            <div className="row gap-8">
              <button className="text-btn" onClick={() => setParam("pick", null)}>Cancel</button>
              {chosen.length > 0
                ? <Link className="pill pill-dark" to={`/look/new?with=${chosen.join(",")}`}>Build a look</Link>
                : <button className="pill pill-dark" disabled>Build a look</button>}
            </div>
          </div>
        )}
      </section>}
      {open && <GarmentSheet garment={open} config={config} onClose={() => setOpenId(null)} />}

      {tab === "laundry" && (
        <div id="wardrobe-panel" role="tabpanel" aria-labelledby="tab-laundry" className="laundry-tab">
          {config && <Hamper config={config} />}
          {config && <LaundryPaceTable outfits={outfits} garments={garmentById} config={config} />}
          {!!data.analysis?.laundry.length && <h2 className="card-title">Notes from your last analysis</h2>}
          {data.analysis?.laundry.map((l) => <p key={l.title} className="analysis-text"><strong>{l.title}.</strong> {l.note}</p>)}
        </div>
      )}
      {tab === "looks" && <div id="wardrobe-panel" role="tabpanel" aria-labelledby="tab-looks"><LooksPanel /></div>}
      {tab === "analysis" && <div id="wardrobe-panel" role="tabpanel" aria-labelledby="tab-analysis"><WardrobeAnalysis onOpen={setOpenId} /></div>}
    </div>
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
