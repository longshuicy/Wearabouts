import { useEffect, useRef, useState } from "react";
import type { AppConfig } from "../data/types";
import { addDays, dayMonth, mondayOf, nextDays, parseKey, shortDate, todayKey, weekdayOf } from "../lib/dates";
import { occasionLabel, shortOccasion } from "../planner/planner";
import { useStore } from "../store/store";
import { Sheet } from "./Sheet";

const monthOf = (key: string) => `${key.slice(0, 7)}-01`;

/** A calendar to give any day to come its own occasion, or skip it. Stays open, to mark several. */
export function SpecialDates({ config, start, onClose }: { config: AppConfig; start: string; onClose: () => void }) {
  const { state, dispatch, routine } = useStore();
  const today = todayKey();
  const [month, setMonth] = useState(monthOf(start));
  const [date, setDate] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (date) panel.current?.scrollIntoView({ block: "nearest" });
  }, [date]);

  const next = monthOf(addDays(month, 31));
  const show = (m: string) => {
    setMonth(m);
    setDate(null);
  };
  const cells = nextDays(mondayOf(month), 42).filter((d) => mondayOf(d) < next);
  const mark = (d: string) => (state.skipped.includes(d) ? "Skip" : state.special[d] ? shortOccasion(state.special[d]) : null);
  const describe = (d: string) => (state.skipped.includes(d) ? "skipped" : occasionLabel(config, state.special[d] ?? routine[weekdayOf(d)]));

  const usual = date ? routine[weekdayOf(date)] : "";
  const skipped = !!date && state.skipped.includes(date);
  const marked = !!date && (skipped || !!state.special[date]);
  const current = date && !skipped ? (state.special[date] ?? usual) : null;
  const choose = (id: string) => {
    if (date && id !== current) dispatch({ type: "special", date, occasion: id === usual ? null : id });
  };

  return (
    <Sheet title="Special dates" onClose={onClose}>
      <div className="row-between">
        <button className="pill pill-sm" aria-label="Previous month" disabled={month <= monthOf(today)} onClick={() => show(monthOf(addDays(month, -1)))}>‹</button>
        <span className="serif cal-month" aria-live="polite">{parseKey(month).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
        <button className="pill pill-sm" aria-label="Next month" onClick={() => show(next)}>›</button>
      </div>
      <div className="cal">
        {cells.slice(0, 7).map((d) => (
          <span key={d} className="cal-head" aria-hidden="true">{parseKey(d).toLocaleDateString(undefined, { weekday: "short" })}</span>
        ))}
        {cells.map((d) => monthOf(d) !== month ? <span key={d} /> : (
          <button
            key={d}
            className={`cal-day ${mark(d) ? "is-special" : ""} ${d === today ? "is-today" : ""}`}
            disabled={d < today}
            aria-pressed={d === date}
            aria-label={`${shortDate(d)}: ${describe(d)}`}
            onClick={() => setDate(d)}
          >
            <span>{parseKey(d).getDate()}</span>
            {mark(d) && <span className="cal-mark">{mark(d)}</span>}
          </button>
        ))}
      </div>
      <div ref={panel} className="stack-8">
        {!date ? <p className="muted small">Pick a day to give it its own occasion, or skip it. The rest follow your routine.</p> : (
          <>
            <div className="row-between">
              <span className="eyebrow">{shortDate(date)}</span>
              {marked && (
                <button className="text-btn" onClick={() => dispatch(state.special[date] ? { type: "special", date, occasion: null } : { type: "unskip", date })}>
                  {state.special[date] ? "Remove special date" : "Remove skip"}
                </button>
              )}
            </div>
            <div className="row gap-8 wrap">
              <button className={`pill ${skipped ? "pill-dark" : ""}`} aria-pressed={skipped} onClick={() => dispatch({ type: skipped ? "unskip" : "skip", date })}>Skip</button>
              {config.occasions.map((o) => (
                <button key={o.id} className={`pill ${o.id === current ? "pill-dark" : ""}`} aria-pressed={o.id === current} onClick={() => choose(o.id)}>
                  {o.label}{o.id === usual ? " (routine)" : ""}
                </button>
              ))}
            </div>
            {(state.locks[date] || state.picks[date]) && !skipped && <p className="muted small">You chose a look for {dayMonth(date)}. {state.special[date] ? "A new occasion takes it off that day." : "A new occasion takes it off, and removing the special date brings it back."}</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
