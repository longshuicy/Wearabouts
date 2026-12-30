import { useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { Swatches } from "../components/FlatLay";
import { BackIcon, CheckIcon } from "../components/Icons";
import { LookView } from "../components/LookView";
import { Sheet } from "../components/Sheet";
import { WeatherLine } from "../components/WeatherLine";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Outfit } from "../data/types";
import { addDays, isWeekend, nextDays, shortDate, shortDay, todayKey, weekdayOf } from "../lib/dates";
import { occasionLabel } from "../planner/planner";
import { usePlan, useThisMonday } from "../planner/usePlan";
import { useStore } from "../store/store";

const EFFORT = ["grab-and-go", "everyday", "dressed-up"];
const effortOf = (o: Outfit) => Math.max(-1, ...(o.facets.effort ?? []).map((e) => EFFORT.indexOf(e)));
const dressiness = (o: Outfit) => effortOf(o) * 2 + o.scores.style;

type Kicker = "The pick" | "Something else" | "More comfortable" | "Dressed up";

// One day of the week, shown large: the look, the weather, and ways to change it.
export default function Day() {
  const { date = todayKey() } = useParams();
  const { data } = useWardrobe();
  const monday = useThisMonday();
  const nextWeek = date >= addDays(monday, 7);
  const plan = usePlan(nextWeek);
  const { state, dispatch, routine } = useStore();
  const [kicker, setKicker] = useState<Kicker>("The pick");
  const [hint, setHint] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);

  if (!data?.config || !plan) return <p className="page loading">Laying things out…</p>;
  const config = data.config;
  const day = plan.days.find((d) => d.date === date);
  if (!day) return <Navigate to="/week" replace />;
  const dates = nextDays(monday, 14).filter((d) => state.weekend || !isWeekend(d));
  const prev = dates[dates.indexOf(date) - 1];
  const next = dates[dates.indexOf(date) + 1];
  const outfit = day.outfit;
  const locked = day.status === "locked";
  const isToday = date === todayKey();

  const choose = (o: Outfit | undefined, k: Kicker, none: string) => {
    if (!o) return setHint(none);
    setHint(null);
    setKicker(k);
    dispatch({ type: "pick", date, outfit: o.id });
  };
  const others = day.ranked.filter((o) => o.id !== outfit?.id);
  const somethingElse = () => {
    const idx = outfit ? day.ranked.findIndex((o) => o.id === outfit.id) : -1;
    const n = day.ranked.length > 1 ? day.ranked[(idx + 1) % day.ranked.length] : undefined;
    choose(n && n.id !== outfit?.id ? n : others[0], "Something else", "That’s the only look that fits this day without repeating the week. The Lookbook has the rest.");
  };
  const comfier = () =>
    choose(
      others.filter((o) => !outfit || o.scores.comfort > outfit.scores.comfort).sort((a, b) => b.scores.comfort - a.scores.comfort)[0],
      "More comfortable",
      "This is already the most comfortable look that works this day.",
    );
  const dressUp = () =>
    choose(
      others.filter((o) => !outfit || dressiness(o) > dressiness(outfit)).sort((a, b) => dressiness(b) - dressiness(a))[0],
      "Dressed up",
      "Nothing dressier fits this day. The Wardrobe Audit has ideas.",
    );

  const routineOcc = routine[weekdayOf(date)];
  const occasions = [...config.occasions].sort((a, b) => (a.id === routineOcc ? -1 : b.id === routineOcc ? 1 : 0));
  const pickOccasion = (id: string) => {
    dispatch({ type: "special", date, occasion: id === routineOcc ? null : id });
    setKicker("The pick");
    setHint(null);
    setSheet(false);
  };

  const status = day.past ? "This day has passed" : locked ? "Locked for this day" : (day.compromise ?? (day.status === "picked" ? "Your pick · the week plans around it" : "Fits the week"));

  return (
    <div className="page today">
      <div className="row-between day-nav">
        <Link className="back-link" to={nextWeek ? "/week?next" : "/week"}><BackIcon /> Week</Link>
        <div className="row gap-8">
          {prev ? <Link className="pill pill-sm" to={`/day/${prev}`} aria-label={`Previous day, ${shortDay(prev)}`}>‹ {shortDay(prev)}</Link> : null}
          {next ? <Link className="pill pill-sm" to={`/day/${next}`} aria-label={`Next day, ${shortDay(next)}`}>{shortDay(next)} ›</Link> : null}
        </div>
      </div>

      <header className="today-head">
        <div className="row-between">
          <span className="eyebrow">{isToday ? "Today" : "The Weekly Edit"}</span>
          <span className="eyebrow">{shortDate(date)}</span>
        </div>
        <div className="row-between wrap">
          <WeatherLine w={day.weather} />
          {!day.past && <button className="text-btn" onClick={() => setSheet(true)}>Change occasion</button>}
        </div>
        <h1 className="serif occasion-title">{occasionLabel(config, day.occasion)}</h1>
      </header>

      {outfit ? (
        <LookView
          outfit={outfit}
          kicker={kicker}
          heading="h2"
          to={`/outfit/${outfit.id}`}
          editTo={day.past ? undefined : `/outfit/${outfit.id}/edit?day=${date}&`}
          below={
            <>
              <div className="row gap-12">
                <Swatches colors={outfit.palette} />
                <span className="muted small">{status}</span>
              </div>
              {!locked && !day.past && (
                <div className="pill-row">
                  <button className="pill" onClick={somethingElse}>Something else</button>
                  <button className="pill" onClick={comfier}>More comfortable</button>
                  <button className="pill" onClick={dressUp}>Dress me up</button>
                </div>
              )}
              {hint && <p className="muted small" role="status">{hint}</p>}
            </>
          }
        >
          {!day.past && <div className="primary-dock">
            {locked ? (
              <button className="btn btn-outline btn-lg" onClick={() => dispatch({ type: "unlock", date })}>
                <CheckIcon /> Locked · Unlock
              </button>
            ) : (
              <button className="btn btn-primary btn-lg" onClick={() => dispatch({ type: "lock", date, outfit: outfit.id })}>
                Keep this look
              </button>
            )}
          </div>}
        </LookView>
      ) : (
        <div className="empty-state">
          <p className="serif empty-title">Nothing planned for this day</p>
          <p className="body">{day.reason}</p>
          <div className="row gap-8 wrap">
            <Link className="btn btn-outline" to="/lookbook">Browse the Lookbook</Link>
            {!day.past && <Link className="btn btn-outline" to={`/look/new?day=${date}`}>Build a look</Link>}
            {!day.past && <button className="btn btn-ghost" onClick={() => setSheet(true)}>Change occasion</button>}
          </div>
        </div>
      )}

      {sheet && (
        <Sheet title={`What’s ${isToday ? "today" : shortDay(date)}?`} onClose={() => setSheet(false)}>
          <div className="option-list">
            {occasions.map((o) => {
              const selected = o.id === day.occasion;
              return (
                <button key={o.id} className="option" onClick={() => pickOccasion(o.id)} aria-pressed={selected}>
                  <span className="stack-2">
                    <span className="serif option-name">{o.label}</span>
                    {o.id === routineOcc && <span className="muted small">From your weekly routine</span>}
                  </span>
                  {selected && <span className="option-mark">Selected</span>}
                </button>
              );
            })}
          </div>
          {state.special[date] && <p className="muted small">This day has a one-off occasion. Pick the routine one to go back.</p>}
        </Sheet>
      )}
    </div>
  );
}
