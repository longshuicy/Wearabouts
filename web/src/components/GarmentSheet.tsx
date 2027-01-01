import { useEffect, useRef, useState } from "react";
import { useAiConfirm, type AiJob } from "./AiConfirm";
import { ColourEditor } from "./ColourEditor";
import { ConfirmDialog } from "./ConfirmDialog";
import { GarmentArt } from "./FlatLay";
import { LookOptions } from "./LookOptions";
import { LooksLink } from "./LooksLink";
import { ExpandIcon } from "./Icons";
import { ImageViewer } from "./ImageViewer";
import { Sheet } from "./Sheet";
import { times } from "./WearLimits";
import { Working, workingLabel } from "./Working";
import { useBuild } from "../data/BuildProvider";
import { CATEGORIES } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import type { AppConfig, Garment, GarmentColor, Look } from "../data/types";
import { api, type LabelPatch } from "../lib/api";
import { capitalize } from "../lib/dates";

// Review and correct one piece. Anything you change is stored as yours and always wins over
// the AI's labels, even after a re-label. Saving marks the piece as checked.

const LAYERS = ["base", "mid", "outer"];
const SLEEVES = ["sleeveless", "short", "long", "wide"];
const LENGTHS = { cropped: "Cropped (not with leggings)", regular: "Regular, to the hips", long: "Long, covers the hips" };
const SEASONS = ["spring", "summer", "fall", "winter"];
const TEXT: [keyof Garment, string][] = [
  ["material", "Material"],
  ["care", "Care"],
  ["pattern", "Pattern"],
  ["texture", "Texture"],
  ["silhouette", "Silhouette"],
];
const SCALES: [keyof Garment, string, [string, string]][] = [
  ["formality", "Formality", ["casual", "formal"]],
  ["warmth", "Warmth", ["light", "very warm"]],
  ["comfort", "Comfort", ["stiff", "cosy"]],
];
const LISTS = ["styles", "seasons", "occasions"] as const;

type Draft = Partial<Record<keyof Garment, unknown>>;

const label = (s: string) => capitalize(s.replace(/-/g, " "));
const named = (colors: GarmentColor[]) => colors.filter((c) => c.name.trim()); // a row left empty isn't saved
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function GarmentSheet({ garment, config, onClose }: { garment: Garment; config: AppConfig | null; onClose: () => void }) {
  const { data, reload, updateGarment } = useWardrobe();
  const { locked } = useBuild(); // looks are being built: only the picture can be changed
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [enhanceOn, setEnhanceOn] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [usualLook, setUsualLook] = useState<Look[]>([]); // from Settings
  const [look, setLook] = useState<Look[] | null>(null); // changed here, not used yet
  const [deleting, setDeleting] = useState(false); // asking whether to
  const [viewing, setViewing] = useState(false);
  const [turn, setTurn] = useState(0); // unsaved rotation, in degrees counter-clockwise; may pass 360
  const confirmAi = useAiConfirm();
  useEffect(() => {
    api.settings().then((s) => {
      setEnhanceOn(s.ai.enhance.enabled);
      setUsualLook(s.ai.enhance.look);
    }, () => setEnhanceOn(false));
  }, []);

  const g = garment;
  const mine = new Set(g.user_set ?? []);
  const value = (k: keyof Garment) => (k in draft ? draft[k] : g[k]);
  const set = (k: keyof Garment, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  const changes: LabelPatch = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === "colors" ? named(v as GarmentColor[]) : v]).filter(([k, v]) => !same(v, g[k as keyof Garment])));
  const labelsChanged = Object.keys(changes).length > 0;
  const turned = turn % 360 !== 0;
  const dirty = labelsChanged || turned;
  const savedTurn = g.image_settings?.rotate ?? 0;
  const homeTurn = g.rotate_home ?? savedTurn;
  const norm = (deg: number) => ((deg % 360) + 360) % 360;
  const working = g.status === "processing" || g.status === "labelling";

  async function run<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      after?.(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // "Needs a check" puts a checked piece back to "Check me", keeping any edits.
  const save = (reviewed = true) =>
    run(() => api.correct(g.id, {
      reviewed,
      ...(labelsChanged && { fields: changes }),
      ...(turned && { image_settings: { rotate: norm(savedTurn + turn) } }),
    }), (r) => {
      updateGarment(r);
      setDraft({});
      setTurn(0);
      if (!(labelsChanged && r.label_check)) onClose(); // stay to ask about the label that doesn't fit
      if (labelsChanged) void reload(); // a correction can drop looks that no longer hold
    });
  // The name says one thing and a label another. Either answer is the user's own label from then on.
  const check = g.label_check;
  const answerCheck = (fits: boolean) => {
    if (!check) return;
    const fields: LabelPatch = { [check.field]: fits ? check.value : g[check.field] };
    if (fits && check.field === "category") {
      fields.wear_group = config?.default_group_by_category[check.value] ?? null;
      fields.subcategory = check.value;
    }
    void run(() => api.correct(g.id, { fields, reviewed: g.reviewed ?? false }), (r) => {
      updateGarment(r);
      if (fits) void reload();
    });
  };
  const undo = (k: keyof Garment) =>
    run(() => api.correct(g.id, { fields: { [k]: null } }), (r) => {
      updateGarment(r);
      setDraft((d) => {
        const next = { ...d };
        delete next[k];
        return next;
      });
    });
  // Everything below that can reach an AI provider asks first; see AiConfirm.
  async function runPaid(title: string, action: string, jobs: AiJob[], fn: () => Promise<Garment>, after = updateGarment) {
    if (await confirmAi(title, action, jobs)) await run(fn, after);
  }
  const pieceEnhance = g.image_settings?.enhance !== false;
  const LABEL_JOB: AiJob = { task: "labelling", text: "Label this piece" };
  const ENHANCE_JOB: AiJob = { task: "enhance", text: "Enhance 1 image", images: 1 };
  const enhanceIfOn = pieceEnhance ? [{ ...ENHANCE_JOB, automatic: true }] : []; // only when Settings enhances new photos by itself
  const relabel = () => runPaid("Ask the AI to label this again?", "Ask the AI", [LABEL_JOB], () => api.reprocess(g.id, "label"));
  const retry = () => runPaid("Try this photo again?", "Try again", [LABEL_JOB, ...enhanceIfOn], () => api.reprocess(g.id, "image"));
  const start = () => runPaid("Process this photo?", "Process", [LABEL_JOB, ...enhanceIfOn], () => api.reprocess(g.id, g.image ? "label" : "image"));
  const replacePhoto = (file: File) =>
    runPaid("Use this new photo?", "Use photo", [LABEL_JOB, ...enhanceIfOn], () => api.replacePhoto(g.id, file));
  const enhancing = g.enhance_status === "queued" || g.enhance_status === "running";
  const savedLook = g.image_settings?.enhance_look ?? usualLook;
  const lookChanged = look !== null && !same(look, savedLook);
  const newLook = lookChanged ? { enhance_look: look } : {};
  const savedHint = g.image_settings?.enhance_note ?? "";
  // Free: the cut-out and any enhanced picture are recoloured, without the photo and without AI.
  const setLight = (light: "auto" | "yellow" | "off") =>
    run(() => api.correct(g.id, { image_settings: { light } }), updateGarment);
  const setPieceEnhance = (on: boolean) =>
    // Turning it back on is free when an enhanced version was kept.
    runPaid("Enhance this piece?", "Enhance", on && g.enhance_status !== "done" ? [ENHANCE_JOB] : [], () =>
      api.correct(g.id, { image_settings: { enhance: on } }));
  const hintChanged = hint !== null && hint.trim() !== savedHint;
  // One button for all of it: what is typed and ticked right now is what the AI gets.
  const reenhance = () => {
    const changes = { ...newLook, ...(hintChanged && { enhance_note: hint.trim() }) };
    return runPaid(g.enhanced ? "Enhance this piece again?" : "Enhance this piece?", g.enhanced ? "Enhance again" : "Enhance", [ENHANCE_JOB], () =>
      Object.keys(changes).length ? api.correct(g.id, { image_settings: changes }) : api.reprocess(g.id, "enhance"), (r) => {
      updateGarment(r);
      setLook(null);
      setHint(null);
    });
  };
  const usedIn = data?.outfits.filter((o) => o.garments.includes(g.id)).length ?? 0;
  const remove = (ok: boolean) => {
    setDeleting(false);
    if (!ok) return;
    void run(() => api.remove(g.id), () => {
      onClose();
      void reload();
    });
  };

  const occasions = config?.occasions ?? [];
  const listOptions: Record<(typeof LISTS)[number], { id: string; text: string }[]> = {
    styles: (config?.facets.style ?? []).map((s) => ({ id: s, text: label(s) })),
    seasons: SEASONS.map((s) => ({ id: s, text: label(s) })),
    occasions: occasions.map((o) => ({ id: o.id, text: o.label })),
  };
  const toggle = (k: (typeof LISTS)[number], id: string) => {
    const cur = (value(k) as string[]) ?? [];
    set(k, cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };
  // A bag isn't worn or washed like the top it was taken for, so the wear group follows the category.
  const setCategory = (c: string) =>
    setDraft((d) => ({ ...d, category: c, wear_group: config?.default_group_by_category[c] ?? value("wear_group"), subcategory: g.subcategory }));
  const types = config?.types?.[String(value("category"))] ?? [];
  const typed = "subcategory" in changes ? String(changes.subcategory) : (g.type ?? "");
  const type = types.includes(typed) ? typed : "";
  const Mark = ({ k }: { k: keyof Garment }) =>
    mine.has(k) && !(k in draft) ? (
      <button className="link-btn yours" onClick={() => undo(k)} disabled={busy || locked} title="Use the AI's label again">
        yours · undo
      </button>
    ) : null;

  return (
    <Sheet title={g.reviewed ? "Edit piece" : "Check this piece"} onClose={onClose}>
      <div className="edit-head">
        {g.image ? (
          <button className="edit-art" onClick={() => setViewing(true)} aria-label="View larger image" title="View larger">
            <span key={g.image} className="edit-turn" style={{ transform: `rotate(${-turn}deg)` }}><GarmentArt g={g} /></span>
            <Working label={workingLabel(g)} />
            <span className="edit-expand"><ExpandIcon size={14} /></span>
          </button>
        ) : (
          <div className="edit-art"><GarmentArt g={g} /><Working label={workingLabel(g)} /></div>
        )}
        {viewing && g.image && <ImageViewer g={g} turn={turn} onClose={() => setViewing(false)} />}
        <div className="stack-8">
          <div className="row" role="group" aria-label="Photo">
            <button className="pill pill-sm" onClick={() => setTurn((t) => t + 90)} disabled={busy || working || !g.image} title="Rotate left">↺ Rotate</button>
            <button className="pill pill-sm" onClick={() => setTurn((t) => t - 90)} disabled={busy || working || !g.image} title="Rotate right" aria-label="Rotate right">↻</button>
          </div>
          {turned ? (
            <span className="small muted" role="status">
              Preview, not saved yet. <button className="link-btn" onClick={() => setTurn(0)} disabled={busy}>Undo</button>
            </span>
          ) : norm(savedTurn - homeTurn) !== 0 && (
            <button className="link-btn" onClick={() => setTurn(norm(homeTurn - savedTurn + 180) - 180)} disabled={busy || working || !g.image}>
              Restore original rotation
            </button>
          )}
          <button className="pill pill-sm" onClick={() => photoInput.current?.click()} disabled={busy || enhancing || locked} title={enhancing ? "Wait for the enhancement to finish" : undefined}>New photo</button>
          <input
            ref={photoInput}
            type="file"
            accept="image/*,.heic,.heif"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void replacePhoto(f);
            }}
          />
          <button className="pill pill-sm" onClick={relabel} disabled={busy || working || locked || !g.image}>Ask the AI again</button>
          <LooksLink g={g} className="looks-link" />
        </div>
      </div>

      {locked && (
        <p className="notice" role="status">
          New looks are being built from your pieces, so this one's details are locked until that finishes. You can pause or stop the build on the Wardrobe page.
        </p>
      )}
      {check && !locked && (
        <div className="notice stack-8" role="status">
          <span>
            This sounds like a {check.sounds_like}, but its {check.field} is “{label(String(g[check.field]))}”. The wrong {check.field} leads to odd looks.
          </span>
          <span className="row gap-8 wrap">
            <button className="pill pill-sm pill-dark" onClick={() => answerCheck(true)} disabled={busy}>Change to {label(check.value)}</button>
            <button className="pill pill-sm" onClick={() => answerCheck(false)} disabled={busy}>Keep {label(String(g[check.field]))}</button>
          </span>
        </div>
      )}
      {g.status === "paused" && (
        <div className="notice row-between">
          <span>{g.image ? "Paused. It hasn't been labelled yet." : "Paused. Its background hasn't been removed yet."}</span>
          <button className="text-btn" onClick={start} disabled={busy || locked}>Start this one</button>
        </div>
      )}
      {g.status === "failed" && (
        <div className="notice row-between">
          <span>Didn't work: {g.error}</span>
          <button className="text-btn" onClick={retry} disabled={busy || locked}>Try again</button>
        </div>
      )}
      {g.status === "ready" && g.error && <p className="notice">{g.error}</p>}
      {error && <p className="notice" role="alert">{error}</p>}

      {g.image && (
        <label className="form-row">
          <span className="small muted">Photo light</span>
          <select
            value={g.image_settings?.light ?? "auto"}
            disabled={busy || working || enhancing || turned}
            onChange={(e) => void setLight(e.target.value as "auto" | "yellow" | "off")}
          >
            <option value="auto">Auto: even out the colors</option>
            <option value="yellow">Yellow light: remove more yellow</option>
            <option value="off">As photographed: no correction</option>
          </select>
        </label>
      )}

      {enhanceOn && g.image && (
        <div className="enhance-box stack-8">
          <div className="row-between">
            <label className="row small">
              <input type="checkbox" checked={pieceEnhance} disabled={busy || working || enhancing} onChange={(e) => setPieceEnhance(e.target.checked)} />
              <span>AI enhancement</span>
            </label>
            <span className={`small ${enhancing && pieceEnhance ? "enhancing-now" : "muted"}`}>
              {enhancing && pieceEnhance && <span className="spinner is-small" aria-hidden="true" />}
              {!pieceEnhance
                ? "Showing the basic cut-out"
                : enhancing
                  ? "Enhancing…"
                  : g.enhance_status === "paused"
                    ? "Paused"
                    : g.enhance_status === "failed"
                    ? "Didn't work"
                    : g.enhanced
                      ? "Showing the enhanced version"
                      : "Not enhanced yet"}
            </span>
          </div>
          {pieceEnhance && enhancing && (
            <p className="small muted" role="status">
              {g.enhance_status === "queued" ? "Waiting its turn." : "This usually takes under half a minute."} You can edit the details below or press Done; the picture updates when it's ready.
            </p>
          )}
          {pieceEnhance && g.enhance_status === "failed" && g.enhance_error && <p className="small muted">{g.enhance_error}</p>}
          {pieceEnhance && (
            <>
              <LookOptions value={look ?? savedLook} disabled={busy || enhancing} onChange={setLook} />
              <div className="row">
                <input
                  className="field"
                  placeholder="Tell the AI what to do, e.g. keep the hem frayed"
                  aria-label="Your request for this piece"
                  maxLength={300}
                  value={hint ?? savedHint}
                  onChange={(e) => setHint(e.target.value)}
                  disabled={busy || enhancing}
                />
              </div>
              {!enhancing && (
                <button className="text-btn" onClick={reenhance} disabled={busy || working}>
                  {hintChanged && hint.trim() ? "Enhance with this request" : g.enhance_status === "failed" ? "Try again" : g.enhanced ? "Enhance again" : "Enhance now"}
                </button>
              )}
            </>
          )}
        </div>
      )}

      <fieldset className="form-rows edit-form plain-fieldset" disabled={locked}>
        <label className="form-row">
          <span className="small muted">Name</span>
          <input className="field" value={String(value("name") ?? "")} onChange={(e) => set("name", e.target.value)} />
          <Mark k="name" />
        </label>
        <label className="form-row">
          <span className="small muted">Category</span>
          <select value={String(value("category") ?? "")} onChange={(e) => setCategory(e.target.value)}>
            {!value("category") && <option value="">Choose…</option>}
            {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.one}</option>)}
          </select>
          <Mark k="category" />
        </label>
        {types.length > 0 && (
          <label className="form-row">
            <span className="small muted">Type</span>
            <select value={type} onChange={(e) => set("subcategory", e.target.value)}>
              {!type && <option value="">Choose…</option>}
              {types.map((t) => <option key={t} value={t}>{label(t)}</option>)}
            </select>
            <Mark k="subcategory" />
          </label>
        )}
        <div className="form-row form-row-wide">
          <div className="row-between">
            <span className="small muted">Colours, main one first</span>
            <Mark k="colors" />
          </div>
          <ColourEditor colors={(value("colors") as GarmentColor[]) ?? []} onChange={(c) => set("colors", c)} />
        </div>
        {TEXT.map(([k, text]) => (
          <label key={k} className="form-row">
            <span className="small muted">{text}</span>
            <input className="field" value={String(value(k) ?? "")} onChange={(e) => set(k, e.target.value)} />
            <Mark k={k} />
          </label>
        ))}
        <label className="form-row">
          <span className="small muted">Layer</span>
          <select value={String(value("layer") ?? "")} onChange={(e) => set("layer", e.target.value)}>
            {!value("layer") && <option value="">Choose…</option>}
            {LAYERS.map((l) => <option key={l} value={l}>{label(l)}</option>)}
          </select>
          <Mark k="layer" />
        </label>
        {["top", "dress", "outerwear"].includes(String(value("category"))) && (
          <label className="form-row">
            <span className="small muted">Sleeves</span>
            <select value={String(value("sleeves") ?? "")} onChange={(e) => set("sleeves", e.target.value)}>
              {!value("sleeves") && <option value="">Choose…</option>}
              {SLEEVES.map((s) => <option key={s} value={s}>{s === "wide" ? "Wide (no cardigan over it)" : label(s)}</option>)}
            </select>
            <Mark k="sleeves" />
          </label>
        )}
        {value("category") === "top" && (
          <label className="form-row">
            <span className="small muted">Length</span>
            <select value={String(value("length") ?? "")} onChange={(e) => set("length", e.target.value)}>
              {!value("length") && <option value="">Choose…</option>}
              {Object.entries(LENGTHS).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
            </select>
            <Mark k="length" />
          </label>
        )}
        <label className="form-row">
          <span className="small muted">Repeat at most</span>
          <select value={String(value("wear_group") ?? "")} onChange={(e) => set("wear_group", e.target.value)}>
            {!value("wear_group") && <option value="">Choose…</option>}
            {Object.entries(config?.wear_groups ?? {}).map(([w, r]) => <option key={w} value={w}>{label(w)}: {times(r.weekly_limit)}</option>)}
          </select>
          <Mark k="wear_group" />
        </label>
        {SCALES.map(([k, text, [lo, hi]]) => (
          <div key={k} className="form-row">
            <span className="small muted">{text}</span>
            <div className="scale" role="group" aria-label={`${text}, 1 ${lo} to 5 ${hi}`}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} className={`scale-step ${value(k) === n ? "is-on" : ""}`} aria-pressed={value(k) === n} onClick={() => set(k, n)}>
                  {n}
                </button>
              ))}
            </div>
            <Mark k={k} />
          </div>
        ))}
        {LISTS.map((k) => (
          <div key={k} className="form-row form-row-wide">
            <div className="row-between">
              <span className="small muted">{label(k)}</span>
              <Mark k={k} />
            </div>
            <div className="pill-row">
              {listOptions[k].map((o) => {
                const on = ((value(k) as string[]) ?? []).includes(o.id);
                return (
                  <button key={o.id} className={`pill pill-sm ${on ? "is-on" : ""}`} aria-pressed={on} onClick={() => toggle(k, o.id)}>
                    {o.text}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </fieldset>

      <div className="sheet-cta stack-8 edit-cta">
        <div className="cta-pair">
          <button className="btn btn-primary btn-lg" onClick={() => void save()} disabled={busy}>
            {dirty ? "Save my changes" : g.reviewed ? "Done" : "Looks right"}
          </button>
          {g.reviewed && (
            <button className="btn btn-ghost-border btn-lg" onClick={() => void save(false)} disabled={busy} title="Tag it “Check me” again">
              Needs a check
            </button>
          )}
        </div>
        <button className="text-btn danger" onClick={() => setDeleting(true)} disabled={busy || locked}>Delete this piece</button>
      </div>
      {deleting && (
        <ConfirmDialog title="Delete this piece?" action="Delete" danger onAnswer={remove}>
          <p className="small">
            <strong>{g.name}</strong> and its photos will be deleted. This can't be undone.
          </p>
          {usedIn > 0 && (
            <p className="small muted">
              It's in {usedIn} {usedIn === 1 ? "look" : "looks"}. Looks with a recorded substitute that still works keep going with that; the others are removed. Looks you made yourself stay, without this piece.
            </p>
          )}
        </ConfirmDialog>
      )}
    </Sheet>
  );
}
