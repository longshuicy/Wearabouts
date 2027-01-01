import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FlatLay, GarmentArt } from "../components/FlatLay";
import { BackIcon, CategoryIcon, MinusIcon, SwapIcon } from "../components/Icons";
import { PiecePicker, type PickFor } from "../components/PiecePicker";
import { times } from "../components/WearLimits";
import { useUnits } from "../components/WeatherLine";
import { canBeInLook, CATEGORIES, MAX_PIECES, sameClothes } from "../data/categories";
import { useBuild } from "../data/BuildProvider";
import { useWardrobe, type Wardrobe } from "../data/WardrobeProvider";
import type { AppConfig, Category, Garment, Outfit } from "../data/types";
import { api, type LookCheck } from "../lib/api";
import { capitalize, longWeekday, todayKey, weekdayOf } from "../lib/dates";
import { deg } from "../lib/units";
import { listDays } from "../planner/planner";
import { replaceShown, useNeedsWash, useWearConflicts } from "../planner/usePlan";
import { useStore } from "../store/store";

const NAME_LENGTH = 80;

// Build a look by hand (/look/new), or change one (/outfit/:id/edit): swap, add and remove pieces.
// ?day= puts the result on that day, ?swap= and ?add= open the picker for that piece or category,
// ?remove= starts without that piece, ?with= starts a new look with those pieces (ids, comma-separated). An AI look is never
// changed itself: the edit is saved as the user's own version, next to it or in its place. Rules only warn here.
export default function LookEditor() {
  const { id } = useParams();
  const { data } = useWardrobe();
  if (!data?.config) return <p className="page loading">Opening your wardrobe…</p>;
  const base = id ? data.outfitById.get(id) : undefined;
  if (id && !base)
    return (
      <div className="page">
        <p className="empty-box">That look isn’t in your lookbook any more. <Link to="/lookbook">Back to the Lookbook</Link></p>
      </div>
    );
  return <Editor key={id ?? "new"} data={data} config={data.config} base={base} />;
}

/** What the backend says about the pieces: what is odd, and what goes with them. Keeps the last
 * answer while the next one is on its way. */
function useCheck(garments: string[], occasions: string[], replace: string | null) {
  const [answer, setAnswer] = useState<{ key: string; check: LookCheck } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify({ garments, occasions, replace });
  useEffect(() => {
    let current = true;
    api.checkLook(JSON.parse(key)).then(
      (check) => {
        if (!current) return;
        setAnswer({ key, check });
        setError(null);
      },
      (e) => current && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return { check: answer?.check ?? null, fresh: answer?.key === key, error };
}

function Editor({ data, config, base }: { data: Wardrobe; config: AppConfig; base?: Outfit }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const units = useUnits();
  const { reload } = useWardrobe();
  const { state, dispatch, routine } = useStore();
  const conflictsOn = useWearConflicts();
  const needsWash = useNeedsWash();
  const asked = params.get("day");
  const day = asked && /^\d{4}-\d\d-\d\d$/.test(asked) && asked >= todayKey() ? asked : null;
  const mine = !!base?.handmade;

  const [ids, setIds] = useState<string[]>(() => base
    ? base.garments.filter((x) => x !== params.get("remove"))
    : [...new Set((params.get("with") ?? "").split(","))].filter((x) => canBeInLook(data.garmentById.get(x))).slice(0, MAX_PIECES));
  const { locked } = useBuild(); // a running build would bring a replaced look back
  const [wantsReplace, setReplace] = useState(false);
  const replace = !!base && !mine && wantsReplace && !locked;
  const [typed, setName] = useState<string | null>(null); // null: not changed yet
  const name = typed ?? (!base ? "" : mine || replace ? base.name : `${base.name}, my way`.slice(0, NAME_LENGTH));
  const [note, setNote] = useState(mine ? base!.note : "");
  // null: not chosen yet, so whatever the pieces suggest
  const [chosen, setChosen] = useState<string[] | null>(
    base ? (base.facets.occasion ?? []) : day ? [state.special[day] ?? routine[weekdayOf(day)]].filter(Boolean) : null);
  const [picking, setPicking] = useState<PickFor | null>(() => {
    const swap = data.garmentById.get(params.get("swap") ?? "");
    if (swap && base?.garments.includes(swap.id)) return { swap };
    const add = CATEGORIES.find((c) => c.id === params.get("add"));
    return add && (base?.garments.length ?? 0) < MAX_PIECES ? { category: add.id } : null;
  });
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pieces = useMemo(() => ids.map((x) => data.garmentById.get(x)).filter((g): g is Garment => !!g), [ids, data.garmentById]);
  const present = pieces.map((g) => g.id);
  const { check, fresh, error: checkError } = useCheck(present, chosen ?? [], picking?.swap?.id ?? null);
  const occasions = chosen ?? check?.occasions ?? [];

  // The days this look is, or will be, on: a change counts towards the wear limit there.
  const days = [...new Set([
    ...(day ? [day] : []),
    ...(mine || replace ? Object.entries({ ...state.picks, ...state.locks }).filter(([d, o]) => o === base!.id && d >= todayKey() && !state.skipped.includes(d)).map(([d]) => d) : []),
  ])].sort();
  const candidate = { ...(base ?? { name, facets: {}, temp_c: [0, 0], palette: [], scores: { comfort: 0, style: 0, versatility: 0 }, note }), id: mine || replace ? base!.id : "new", garments: present } as Outfit;
  const over = [...new Map(days.flatMap((d) => conflictsOn(d, candidate).map((c) => [c.garment.id, c] as const))).values()];
  const dirty = [...new Map(days.flatMap((d) => needsWash(d, candidate).map((g) => [g.id, g] as const))).values()];
  const usedUp = (g: Garment) => {
    for (const d of days) {
      if (needsWash(d, { ...candidate, garments: [g.id] }).length) return "needs a wash first";
      const c = conflictsOn(d, { ...candidate, garments: [g.id] })[0];
      if (c) return `already on ${listDays(c.dates.filter((x) => x !== d))} that week`;
    }
    return null;
  };

  const problems = present.length ? (check?.problems ?? []) : [];
  const full = present.length >= MAX_PIECES;
  const changed = !base || present.join() !== base.garments.join() || (mine && (name !== base.name || note !== base.note || (chosen ?? []).join() !== (base.facets.occasion ?? []).join()));
  // The look being changed or replaced is no duplicate of itself; one kept next to this version is.
  // Not while saving: the new look is then in the lookbook just before this page closes.
  const twins = changed && !saving ? sameClothes(present, data.outfits, data.garmentById).filter((o) => !((mine || replace) && o.id === base!.id)) : [];
  const warned = problems.length > 0 || over.length > 0 || dirty.length > 0 || twins.length > 0;

  const pick = (g: Garment) => {
    const swap = picking?.swap?.id;
    setIds(swap ? present.map((x) => (x === swap ? g.id : x)) : [...present, g.id]);
    setPicking(null);
  };
  const toggle = (o: string) => setChosen(occasions.includes(o) ? occasions.filter((x) => x !== o) : [...occasions, o]);

  async function save() {
    setSaving(true);
    setError(null);
    const body = { name: name.trim() || nameFrom(pieces), garments: present, occasions, note: note.trim(), based_on: base?.id ?? null, ...(replace && { replace_original: true }) };
    try {
      const saved = mine ? await api.changeLook(base!.id, body) : await api.createLook(body);
      if (replace) {
        replaceShown(base!.id, saved.id);
        dispatch({ type: "replaceLook", outfit: base!.id, by: saved.id });
      }
      await reload();
      if (day) {
        dispatch({ type: state.locks[day] ? "lock" : "pick", date: day, outfit: saved.id });
        navigate(`/day/${day}`, { replace: true });
      } else navigate(`/outfit/${saved.id}`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  const warnings = (
    <ul className="plain-list small">
      {problems.map((p) => <li key={p}>{capitalize(p)}</li>)}
      {twins.map((o) => (
        <li key={o.id}>Same clothes as <a href={`#/outfit/${o.id}`} target="_blank" rel="noreferrer"><strong>{o.name}</strong></a></li>
      ))}
      {dirty.map((g) => <li key={`wash-${g.id}`}><strong>{g.name}</strong> needs a wash first.</li>)}
      {over.map((c) => (
        <li key={c.garment.id}><strong>{c.garment.name}</strong> would be worn {listDays(c.dates)}. You repeat it at most {times(c.limit)}.</li>
      ))}
    </ul>
  );

  return (
    <div className="page outfit">
      <div className="row-between">
        <button className="back-link" onClick={() => (history.length > 1 ? navigate(-1) : navigate("/lookbook"))}><BackIcon /> Cancel</button>
      </div>

      <div className="outfit-layout">
        <figure className="hero-lay tall">
          {pieces.length ? (
            <FlatLay garments={pieces} label={`Preview: ${pieces.map((g) => g.name.toLowerCase()).join(", ")}`} />
          ) : (
            <div className="preview-empty muted small">Your look appears here as you add pieces.</div>
          )}
        </figure>

        <div className="stack-16">
          <section className="stack-8">
            <span className="eyebrow accent">{day ? `For ${longWeekday(day)}` : mine ? "Made by you" : base ? "Your version" : "By hand"}</span>
            <h1 className="serif section-title">{base ? `Change ${base.name}` : "Build a look"}</h1>
            <p className="small muted">
              {!base ? "Start with a top and a bottom, or a dress. Then add shoes and anything else."
                : mine ? "Your changes show wherever this look is planned."
                : replace ? "Your version takes the original’s place."
                : "Saved as your own look. The original stays in your lookbook."}
            </p>
          </section>

          <section>
            <h2 className="eyebrow list-head">Pieces</h2>
            {pieces.map((g) => (
              <div key={g.id} className="garment-row">
                <div className="garment-thumb"><GarmentArt g={g} small /></div>
                <span className="garment-name grow">{g.name}</span>
                <button className="pill pill-round" data-tip="Swap" onClick={() => setPicking({ swap: g })} aria-label={`Swap ${g.name}`}><SwapIcon /></button>
                <button className="pill pill-round" data-tip="Remove" onClick={() => setIds(present.filter((x) => x !== g.id))} aria-label={`Remove ${g.name}`}><MinusIcon /></button>
              </div>
            ))}
            <div className="pill-row add-pieces" role="group" aria-label="Add a piece">
              <span className="small muted">Add</span>
              {CATEGORIES.filter((c) => data.garments.some((g) => g.category === c.id)).map((c) => (
                <button key={c.id} className="pill pill-round" data-tip={c.one} aria-label={`Add: ${c.one}`} disabled={full} onClick={() => setPicking({ category: c.id })}><CategoryIcon category={c.id} /></button>
              ))}
            </div>
            {full && <p className="small muted">A look can have up to {MAX_PIECES} pieces.</p>}
          </section>

          {warned && (
            <section className="notice stack-4" role="status">
              <strong className="small">Worth a second look</strong>
              {warnings}
            </section>
          )}
          {checkError && <p className="notice" role="alert">Can’t check this look: {checkError}</p>}

          <section className="stack-12">
            <label className="stack-4">
              <span className="eyebrow">Name</span>
              <input className="field" value={name} maxLength={NAME_LENGTH} placeholder={nameFrom(pieces) || "Name your look"} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="stack-6" role="group" aria-label="Occasions">
              <span className="eyebrow">Good for</span>
              <div className="pill-row">
                {config.occasions.map((o) => (
                  <button key={o.id} className={`pill pill-sm ${occasions.includes(o.id) ? "is-on" : ""}`} aria-pressed={occasions.includes(o.id)} onClick={() => toggle(o.id)}>{o.label}</button>
                ))}
              </div>
              <span className="small muted">
                {check?.temp_c && present.length > 0 && `Suits about ${deg(check.temp_c[0], units)}–${deg(check.temp_c[1], units)}. `}
                {occasions.length === 0 ? "Without an occasion, the week won’t suggest it by itself." : check && !check.complete && present.length > 0 ? "The week won’t suggest it by itself until it’s complete." : ""}
              </span>
            </div>
            <label className="stack-4">
              <span className="eyebrow">Note (optional)</span>
              <input className="field" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </label>
          </section>

          {base && !mine && (
            <div className="stack-4">
              <label className="check">
                <input type="checkbox" checked={replace} disabled={locked} onChange={(e) => setReplace(e.target.checked)} />
                Replace the original look
              </label>
              <span className="small muted">
                {locked ? "Not while new looks are being built. Pause or stop the build first."
                  : replace ? `“${base.name}” will be deleted, which can’t be undone. Your version takes over its days and favourite mark.`
                  : "Off: you keep both."}
              </span>
            </div>
          )}

          {error && <p className="notice" role="alert">{error}</p>}
          <div className="primary-dock">
            <button className="btn btn-primary btn-lg" disabled={!present.length || !changed || saving || (!fresh && !checkError)} onClick={() => (warned ? setAsking(true) : void save())}>
              {saving ? "Saving…" : day ? `${replace ? "Replace" : "Save"} and wear ${day === todayKey() ? "today" : `on ${longWeekday(day)}`}` : mine ? "Save changes" : replace ? "Replace look" : base ? "Save as my look" : "Save look"}
            </button>
          </div>
        </div>
      </div>

      {picking && (
        <PiecePicker
          key={picking.swap?.id ?? picking.category}
          pick={picking}
          matches={fresh ? check!.matches : null}
          error={checkError}
          garments={data.garmentById}
          usedUp={usedUp}
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
      {asking && (
        <ConfirmDialog
          title="Save it like this?"
          action="Save anyway"
          onAnswer={(ok) => {
            setAsking(false);
            if (ok) void save();
          }}
        >
          {warnings}
        </ConfirmDialog>
      )}
    </div>
  );
}

const MAIN: Category[] = ["dress", "top", "bottom", "outerwear", "shoes", "bag", "accessory", "jewelry", "umbrella"];

/** "Striped tee with black jeans", for a look left without a name. */
function nameFrom(pieces: Garment[]): string {
  const [a, b] = [...pieces].sort((x, y) => MAIN.indexOf(x.category) - MAIN.indexOf(y.category));
  return (b ? `${a.name} with ${b.name.toLowerCase()}` : (a?.name ?? "")).slice(0, NAME_LENGTH).trim();
}
