import { useState } from "react";
import { CATEGORIES } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Category, Garment } from "../data/types";
import { addDays, shortDate, todayKey } from "../lib/dates";
import { matcher } from "../lib/search";
import { usePlan } from "../planner/usePlan";
import { useStore } from "../store/store";
import { ConfirmDialog } from "./ConfirmDialog";
import { GarmentArt } from "./FlatLay";
import { CategoryIcon } from "./Icons";
import { Sheet } from "./Sheet";

const NOT_CLOTHES: Category[] = ["jewelry", "bag", "umbrella"];
/** Anything that could go in the washer, also what the wear rules never send there, like shoes. */
export const canGoInHamper = (g: Garment) => !!g.category && !NOT_CLOTHES.includes(g.category) && (g.status ?? "ready") === "ready";

/** Choose clothes to put in the hamper, worn or not. */
export function HamperPicker({ garments, onPick, onClose }: { garments: Garment[]; onPick: (ids: string[]) => void; onClose: () => void }) {
  const [category, setCategory] = useState<Category | null>(null);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const matching = matcher(search);
  const shown = garments.filter((g) => (!category || g.category === category) && matching(g));

  return (
    <Sheet title="Add to the hamper" onClose={onClose} large>
      <input className="field search" type="search" aria-label="Search your clothes" placeholder="Search, e.g. black wool or summer dress" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="pill-row" role="group" aria-label="Category">
        <button className={`pill pill-sm ${category ? "" : "is-on"}`} aria-pressed={!category} onClick={() => setCategory(null)}>All</button>
        {CATEGORIES.filter((c) => garments.some((g) => g.category === c.id)).map((c) => (
          <button key={c.id} className={`pill pill-sm ${category === c.id ? "is-on" : ""}`} aria-pressed={category === c.id} aria-label={c.many} data-tip={category === c.id ? undefined : c.many} onClick={() => setCategory(c.id)}><CategoryIcon category={c.id} />{category === c.id && c.many}</button>
        ))}
      </div>
      {shown.length ? (
        <div className="garment-grid picker-grid">
          {shown.map((g) => {
            const on = chosen.includes(g.id);
            return (
              <button key={g.id} className={`garment-tile ${on ? "is-chosen" : ""}`} aria-pressed={on} onClick={() => setChosen((c) => (c.includes(g.id) ? c.filter((x) => x !== g.id) : [...c, g.id]))}>
                <div className="garment-tile-art"><GarmentArt g={g} small /></div>
                <span className="small">{g.name}</span>
              </button>
            );
          })}
        </div>
      ) : <div className="empty-box">Nothing here matches.</div>}
      <div className="sheet-cta edit-cta hamper-cta">
        <button className="btn btn-primary btn-lg" disabled={!chosen.length} onClick={() => onPick(chosen)}>
          {chosen.length ? `Add ${chosen.length} ${chosen.length === 1 ? "piece" : "pieces"}` : "Choose what to add"}
        </button>
      </div>
    </Sheet>
  );
}

export interface HamperAnswer {
  /** the first day without the pieces */
  from: string;
  /** today's look, when it is already being worn and wasn't locked: it has to be held on to */
  keep?: { date: string; outfit: string };
}

/** Asks before pieces go in the hamper, and says which planned looks that changes. onAnswer: null for cancel. */
export function ToHamperDialog({ ids, onAnswer }: { ids: string[]; onAnswer: (answer: HamperAnswer | null) => void }) {
  const { data } = useWardrobe();
  const { state } = useStore();
  const plans = [usePlan(), usePlan(true)];
  const [wearing, setWearing] = useState(false);
  const today = todayKey();

  // This week and the next as planned, and whatever is chosen for later.
  const looks = new Map<string, string>();
  for (const [d, o] of Object.entries({ ...state.picks, ...state.locks })) if (!state.skipped.includes(d)) looks.set(d, o);
  for (const p of plans) for (const d of p?.days ?? []) if (d.outfit) looks.set(d.date, d.outfit.id);
  const hit = [...looks].sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, id]) => {
    const look = data?.outfitById.get(id);
    return date >= today && look?.garments.some((g) => ids.includes(g)) ? [{ date, look, locked: state.locks[date] === id }] : [];
  });
  const todays = hit.find((h) => h.date === today);
  const wornToday = !!todays;
  const from = wornToday && wearing ? addDays(today, 1) : today;
  const changed = hit.filter((h) => h.date >= from);
  const names = ids.map((id) => data?.garmentById.get(id)?.name).filter(Boolean);
  const many = ids.length > 1;
  const answer: HamperAnswer = { from, ...(todays && wearing && !todays.locked && { keep: { date: today, outfit: todays.look.id } }) };

  return (
    <ConfirmDialog title={many ? `Put ${ids.length} pieces in the hamper?` : `Put ${names[0]} in the hamper?`} action="Put in hamper" onAnswer={(ok) => onAnswer(ok ? answer : null)}>
      {many && <p className="small muted">{names.join(", ")}</p>}
      <p className="small">Kept out of your upcoming looks until washed.</p>
      {changed.length > 0 && (
        <div className="stack-6">
          <p className="small">{changed.length === 1 ? "This day gets" : "These days get"} another look:</p>
          <ul className="plain-list small hamper-days">
            {changed.map(({ date, look, locked }) => (
              <li key={date}><strong>{date === today ? "Today" : shortDate(date)}</strong> {look.name}{locked && <span className="muted"> · will be unlocked</span>}</li>
            ))}
          </ul>
        </div>
      )}
      {wornToday && (
        <label className="check">
          <input type="checkbox" checked={wearing} onChange={(e) => setWearing(e.target.checked)} />
          Already wearing {many ? "these" : "this"} today, so keep today’s look
        </label>
      )}
    </ConfirmDialog>
  );
}
