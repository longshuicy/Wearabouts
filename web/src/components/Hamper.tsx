import { useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { garmentImage, useWardrobe } from "../data/WardrobeProvider";
import type { AppConfig, Garment, WashLog } from "../data/types";
import { shortDay, todayKey } from "../lib/dates";
import { addToHamper, hamper, laundryRules, notWorn, pileOf, takeOut, washPieces, wearsPerWash, withWears, type Pile } from "../lib/laundry";
import { useDrag } from "../lib/useDrag";
import { usePlan } from "../planner/usePlan";
import { useStore, type BeforeHamper } from "../store/store";
import { GarmentArt, silhouette } from "./FlatLay";
import { LooksLink } from "./LooksLink";
import { canGoInHamper, HamperPicker, ToHamperDialog, type HamperAnswer } from "./ToHamper";

const PILES: [Pile, string][] = [["darks", "Darks"], ["lights", "Lights"], ["colours", "Colours"]];
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** What needs washing now, as a basket and as loads. Planned looks count as worn, and any piece can be added.
 * Pieces can be dragged between the basket and the worn ones; each drag has a button that does the same. Needs no AI. */
export function Hamper({ config: defaults }: { config: AppConfig }) {
  const { data } = useWardrobe();
  const { state, dispatch } = useStore();
  const days = usePlan()?.worn ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ before: BeforeHamper; text: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState<string[] | null>(null); // waiting for the user's yes
  const drag = useDrag((id, place) => {
    if (place === "basket" && !isDirty(id)) setAdding([id]);
    if (place === "rack" && isDirty(id)) putBack(id);
  });
  if (!data) return null;

  const garments = data.garmentById;
  const { load } = laundryRules(state.laundry);
  const config = withWears(defaults, state.laundry);
  const { dirty, again, wears } = hamper(days, garments, config, state.wash);
  const isDirty = (id: string) => dirty.includes(id);
  const pieces = dirty.map((id) => garments.get(id)!);
  const n = pieces.length;
  const sorted = !!state.wash.sort;
  // Sorted piles fill slowly, so half a load is worth a wash.
  const full = sorted ? Math.ceil(load / 2) : load;
  const loads = sorted
    ? PILES.map(([id, name]) => ({ name, pieces: pieces.filter((g) => pileOf(g) === id) }))
    : [{ name: "Everything together", pieces }];
  const biggest = loads.reduce((a, b) => (b.pieces.length > a.pieces.length ? b : a));
  const most = biggest.pieces.length;

  function remember(text: string) {
    const { wash, locks, picks, setAside } = state;
    setUndo({ before: { wash, locks, picks, setAside }, text });
    setPicked(null);
  }
  function save(wash: WashLog, text: string) {
    remember(text);
    dispatch({ type: "wash", wash });
  }
  function add(ids: string[], { from, keep }: HamperAnswer) {
    remember(`${ids.length === 1 ? garments.get(ids[0])!.name : plural(ids.length, "piece")} put in the hamper.`);
    const outfits = data!.outfits.filter((o) => o.garments.some((g) => ids.includes(g))).map((o) => o.id);
    dispatch({ type: "toHamper", wash: addToHamper(state.wash, ids, from), from, outfits, keep });
  }
  function putBack(id: string) {
    const g = garments.get(id)!;
    const worn = wears.get(id) ?? [];
    const limit = wearsPerWash(g, config);
    save(takeOut(state.wash, id, worn, limit), Math.min(worn.length, limit - 1) > 0 ? `${g.name} taken out, good to wear again.` : `${g.name} taken out, back in the closet.`);
  }
  const washed = (gs: Garment[]) => save(washPieces(state.wash, gs.map((g) => g.id), todayKey()), `${plural(gs.length, "piece")} clean again.`);

  const title = !n ? "The hamper is empty"
    : most >= full ? (sorted ? `${biggest.name} are ready to wash` : "Time for a wash")
    : most >= full * 0.7 && !sorted ? "Nearly a full load"
    : `${plural(n, "piece")} in the hamper`;
  const text = !n ? "Pieces land here the day after you wear them."
    : sorted ? `Biggest pile: ${biggest.name.toLowerCase()}, with ${plural(most, "piece")}.`
    : n >= load ? `${plural(n, "piece")}. That fills the washer.`
    : `${n} of ${load} pieces. Room for ${load - n} more before the washer is full.`;

  return (
    <>
      <section className="hamper" aria-label="Hamper">
        <div data-drop="basket" className={`drop-zone ${drag.dragging && !isDirty(drag.dragging) ? "is-open" : ""} ${drag.over === "basket" ? "is-over" : ""}`}>
          <Basket pieces={pieces} dragging={drag.dragging} onGrab={drag.start} />
        </div>
        <div className="stack-16">
          <div className="stack-6">
            <h2 className="page-title serif">{title}</h2>
            <p className="analysis-text muted">{text}</p>
          </div>
          <div className="row wrap gap-12">
            <button className="pill pill-dark" disabled={!n} onClick={() => washed(pieces)}>I did laundry</button>
            <button className="pill" onClick={() => setPicking(true)}>Add clothes</button>
            <span role="status" className="small-body">
              {undo && <>{undo.text} <button className="link-btn" onClick={() => { dispatch({ type: "restore", before: undo.before }); setUndo(null); }}>Undo</button></>}
            </span>
          </div>
          {(again.length > 0 || n > 0) && (
            <div data-drop="rack" className={`stack-6 drop-zone ${drag.dragging && isDirty(drag.dragging) ? "is-open" : ""} ${drag.over === "rack" ? "is-over" : ""}`}>
              <h3 className="card-title">Worn, still good to wear</h3>
              <p className="small muted">
                {again.length > 0 && "Each dot is a wear left before the wash. Drag a piece to the basket to wash it sooner. "}
                {n > 0 && "Drag one here from the basket if it can wait."}
              </p>
              <ul className="wear-rack">
                {[...again].sort((a, b) => a.left - b.left).map(({ id, left, of }) => (
                  <li key={id} title={garments.get(id)!.name} className={`can-drag ${drag.dragging === id ? "is-dragged" : ""}`} onPointerDown={drag.start(id)}>
                    <LooksLink g={garments.get(id)!}><span className="hamper-tile"><GarmentArt g={garments.get(id)!} small /></span></LooksLink>
                    <span className="sr-only">{garments.get(id)!.name}, {plural(left, "wear")} left</span>
                    <span className="wear-dots" aria-hidden="true">{of > 5 ? <small>{left} left</small> : "●".repeat(left) + "○".repeat(of - left)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      {n > 0 && (
        <section className="stack-12" aria-label="Loads">
          <div className="row-between wrap">
            <div className="stack-2">
              <h2 className="section-title serif">Loads</h2>
              <p className="small muted">Tap a piece to take it out, or drag it back to the worn ones.</p>
            </div>
            <label className="check">
              <input type="checkbox" checked={sorted} onChange={(e) => { setUndo(null); dispatch({ type: "wash", wash: { ...state.wash, sort: e.target.checked } }); }} />
              Sort by colour
            </label>
          </div>
          <div className={sorted ? "loads is-sorted" : "loads"}>
            {loads.map(({ name, pieces: gs }) => {
              const open = gs.find((g) => g.id === picked);
              const last = open && wears.get(open.id)?.slice(-1)[0];
              const byHand = open && !!state.wash.added?.[open.id];
              return (
                <div key={name} className="card stack-8">
                  <div className="row-between">
                    <h3 className="load-name serif">{name}</h3>
                    <span className="small muted">{gs.length} of {full}</span>
                  </div>
                  <span className="load-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (gs.length / full) * 100)}%` }} /></span>
                  <p className="small muted">{!gs.length ? "Nothing to wash" : gs.length >= full ? "Ready to wash" : gs.length >= full * 0.7 ? "Nearly a load" : "Can wait"}</p>
                  <div className="load-pieces">
                    {gs.map((g) => (
                      <button key={g.id} className={`hamper-tile can-drag ${g === open ? "is-on" : ""} ${drag.dragging === g.id ? "is-dragged" : ""}`} onPointerDown={drag.start(g.id)} aria-pressed={g === open} aria-label={g.name} title={g.name}
                        onClick={() => setPicked(g === open ? null : g.id)}>
                        <GarmentArt g={g} small />
                      </button>
                    ))}
                  </div>
                  {open && (
                    <div className="row-between wrap load-picked">
                      <span className="small-body">{open.name} <span className="muted">· {byHand ? "added by you" : last && shortDay(last)}</span> <LooksLink g={open} className="looks-link" /></span>
                      {byHand || !last
                        ? <button className="text-btn" onClick={() => putBack(open.id)}>Take out</button>
                        : <button className="text-btn" onClick={() => save(notWorn(state.wash, open.id, last), `${open.name} taken out.`)}>Didn’t wear it</button>}
                    </div>
                  )}
                  {sorted && gs.length > 0 && <button className="pill pill-sm load-done" onClick={() => washed(gs)}>Washed {name.toLowerCase()}</button>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {picking && (
        <HamperPicker garments={data.garments.filter((g) => canGoInHamper(g) && !isDirty(g.id))} onClose={() => setPicking(false)}
          onPick={(ids) => { setPicking(false); setAdding(ids); }} />
      )}
      {adding && <ToHamperDialog ids={adding} onAnswer={(answer) => { setAdding(null); if (answer) add(adding, answer); }} />}
      {drag.dragging && garments.has(drag.dragging) && createPortal(
        <div ref={drag.ghost} className="drag-ghost" aria-hidden="true"><GarmentArt g={garments.get(drag.dragging)!} small /></div>, document.body)}
    </>
  );
}

// ---------------------------------------------------------------- the basket

const TOP = 170, BOTTOM = 470;
/** The basket's left and right side at this height: it narrows towards the bottom. */
const left = (y: number) => 96 + (y - TOP) * 0.17;
const right = (y: number) => 560 - left(y);
const across = (y: number, t: number) => left(y) + (right(y) - left(y)) * t;
const RIBS = Array.from({ length: 13 }, (_, i) => (i + 1) / 14);
const RINGS = [212, 255, 298, 341, 384, 427];
const PER_ROW = 3;
const PILE_HEIGHT = 220;

/** Always the same number from 0 to 1 for the same place in the pile. */
const jitter = (i: number, k: number) => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5;
  return x - Math.floor(x);
};

function Basket({ pieces, dragging, onGrab }: { pieces: Garment[]; dragging: string | null; onGrab: (id: string) => (e: PointerEvent) => void }) {
  const rows = Math.ceil(pieces.length / PER_ROW);
  const step = Math.min(55, PILE_HEIGHT / Math.max(1, rows - 1)); // a big pile is packed tighter, so it stays in the picture
  return (
    <svg className="basket" viewBox={pieces.length > 12 ? "0 50 560 450" : "0 120 560 380"} role="img" aria-label={pieces.length ? `A laundry basket with ${plural(pieces.length, "piece")}` : "An empty laundry basket"}>
      <defs>
        <clipPath id="basket-inside">
          <path d={`M-40 -200H600V${TOP}H${right(TOP) - 3}L${right(BOTTOM) - 4} 474Q280 486 ${left(BOTTOM) + 4} 474L${left(TOP) + 3} ${TOP}H-40Z`} />
        </clipPath>
      </defs>
      <ellipse cx="280" cy="480" rx="172" ry="13" className="basket-shadow" />
      <path d={`M${left(TOP)} ${TOP}L${left(BOTTOM)} 472Q280 486 ${right(BOTTOM)} 472L${right(TOP)} ${TOP}Z`} className="basket-lining" />
      <ellipse cx="280" cy={TOP} rx="184" ry="15" className="basket-back" />
      <g clipPath="url(#basket-inside)">
        {pieces.map((g, i) => {
          const row = Math.floor(i / PER_ROW), col = i % PER_ROW;
          const long = g.category === "bottom" || g.category === "dress";
          const size = long ? 205 : 168;
          const x = 280 + (col - 1) * (92 + Math.min(row, 6) * 5) + (row % 2 ? 18 : -14) + (jitter(i, 1) - 0.5) * 22;
          const y = 398 - row * step - jitter(i, 2) * 16;
          const turn = long ? [68, -78, -64][col] + jitter(i, 3) * 20 : (jitter(i, 3) - 0.5) * 64;
          const src = garmentImage(g, true);
          const art = silhouette(g);
          return (
            <g key={g.id} transform={`translate(${x} ${y}) rotate(${turn})`} className={`can-drag ${dragging === g.id ? "is-dragged" : ""}`} onPointerDown={onGrab(g.id)}>
              <g className="hamper-drop" style={{ animationDelay: `${Math.min(i * 35, 500)}ms` }}>
                {src
                  ? <image href={src} x={-size / 2} y={-size / 2} width={size} height={size} />
                  : <path d={art.path} fill={art.color} transform={`scale(${size / 100}) translate(-50 -50)`} />}
              </g>
            </g>
          );
        })}
      </g>
      <g className="basket-wire">
        <g strokeWidth="1.6" opacity="0.85">
          {RIBS.map((t) => <path key={t} d={`M${across(TOP, t)} 176L${across(BOTTOM, t)} 470`} />)}
          {RINGS.map((y) => <path key={y} strokeWidth="2.4" d={`M${left(y)} ${y}Q280 ${y + 12} ${right(y)} ${y}`} />)}
        </g>
        <path strokeWidth="5" d={`M${left(TOP)} ${TOP}L${left(BOTTOM)} ${BOTTOM}Q280 486 ${right(BOTTOM)} ${BOTTOM}L${right(TOP)} ${TOP}`} />
        <path strokeWidth="11" d={`M96 ${TOP}Q280 200 464 ${TOP}`} />
        <path strokeWidth="7" d="M99 192C44 180 50 262 109 254" />
        <path strokeWidth="7" d="M461 192C516 180 510 262 451 254" />
      </g>
    </svg>
  );
}
