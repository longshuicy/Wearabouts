import { useState } from "react";
import { useStore } from "../store/store";
import type { AppConfig } from "../data/types";
import { capitalize, shortDate, weekdayOf } from "../lib/dates";
import { occasionLabel, type PlannedDay } from "../planner/planner";
import { Sheet } from "./Sheet";

/** One day: skip it, or change its occasion for this date or for that weekday every week.
 * A special date has to be removed first. A day gone by only offers the weekly routine. */
export function DaySheet({ day, config, onClose }: { day: PlannedDay; config: AppConfig; onClose: () => void }) {
  const { state, dispatch, routine } = useStore();
  const [weekly, setWeekly] = useState(day.past);
  const { date } = day;
  const weekday = weekdayOf(date);
  const special = day.past ? undefined : state.special[date]; // set apart from the routine until it is removed
  const skipped = day.status === "skipped";
  const current = weekly ? routine[weekday] : skipped ? null : day.occasion;

  const choose = (id: string) => {
    if (weekly && id !== routine[weekday]) dispatch({ type: "setRoutine", routine: { ...routine, [weekday]: id } });
    // Choosing what the day already has leaves its look alone.
    if (!day.past && (skipped || id !== day.occasion))
      dispatch({ type: "special", date, occasion: weekly || id === routine[weekday] ? null : id });
    onClose();
  };

  return (
    <Sheet title={shortDate(date)} onClose={onClose}>
      {!day.past && (
        <button
          className="btn btn-outline btn-lg"
          onClick={() => {
            dispatch({ type: skipped ? "unskip" : "skip", date });
            onClose();
          }}
        >
          {skipped ? "Plan this day again" : "Skip this day · no outfit needed"}
        </button>
      )}
      {special ? (
        <div className="special-box">
          <span className="eyebrow">Special date</span>
          <span className="serif special-name">{occasionLabel(config, special)}</span>
          <p className="muted small">Your routine doesn’t change this day. Remove the special date to choose something else{state.setAside[date] ? "; the look you had chosen before comes back" : state.locks[date] || state.picks[date] ? ". That also takes off the look you chose" : ""}.</p>
          <button className="btn btn-outline" onClick={() => dispatch({ type: "special", date, occasion: null })}>Remove special date</button>
        </div>
      ) : (
        <>
          <span className="eyebrow">{day.past ? "Your routine" : skipped ? "Or plan it for" : "Or change the occasion"}</span>
          {!day.past && (
            <div className="view-switch day-scope" role="group" aria-label="Which days to change">
              <button aria-pressed={!weekly} onClick={() => setWeekly(false)}>Just this day</button>
              <button aria-pressed={weekly} onClick={() => setWeekly(true)}>Every {capitalize(weekday)}</button>
            </div>
          )}
          <div className="row gap-8 wrap">
            {config.occasions.map((o) => (
              <button key={o.id} className={`pill ${o.id === current ? "pill-dark" : ""}`} aria-pressed={o.id === current} onClick={() => choose(o.id)}>{o.label}</button>
            ))}
          </div>
          <p className="muted small">
            {day.past ? `This day has passed. A change here is for every ${capitalize(weekday)} from now on.`
              : day.status === "locked" ? (weekly ? "A new occasion unlocks this day’s look." : "A new occasion takes this look off. It comes back if you remove the special date.")
              : weekly ? "Changes your routine for this week and the ones after." : "Your routine stays as it is."}
          </p>
        </>
      )}
    </Sheet>
  );
}
