import { Fragment, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BuildBanner } from "../components/BuildBanner";
import { DaySheet } from "../components/DaySheet";
import { FlatLay } from "../components/FlatLay";
import { CloseIcon, LockIcon, ShuffleIcon, SwapIcon } from "../components/Icons";
import { LaundryReminder } from "../components/LaundryReminder";
import { LooksLink } from "../components/LooksLink";
import { Notices } from "../components/Notice";
import { Sheet } from "../components/Sheet";
import { SpecialDates } from "../components/SpecialDates";
import { WearLimits } from "../components/WearLimits";
import { DayWeatherText, ForecastPlace } from "../components/WeatherLine";
import { useWardrobe } from "../data/WardrobeProvider";
import type { AppConfig } from "../data/types";
import { addDays, capitalize, dayMonth, shortDay, todayKey, weekdayOf, type Weekday } from "../lib/dates";
import { occasionLabel, shortOccasion, type PlannedDay } from "../planner/planner";
import { usePlan, useThisMonday } from "../planner/usePlan";
import { useStore } from "../store/store";

const ROUTINE_ORDER: Weekday[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const WORKISH = new Set(["workday", "presentation", "conference", "wfh", "work-to-dinner"]);
const TAG: Record<PlannedDay["status"], string> = { locked: "Locked", picked: "Your pick", planned: "Planned", empty: "Open", skipped: "Skipped" };

// The Weekly Edit — one week from Monday, weekdays only unless the weekend is on, as a coordinated spread.
export default function Week() {
  const { data } = useWardrobe();
  const [params, setParams] = useSearchParams();
  const nextWeek = params.has("next");
  const plan = usePlan(nextWeek);
  const monday = addDays(useThisMonday(), nextWeek ? 7 : 0);
  const { state, dispatch, routine } = useStore();
  const [sheet, setSheet] = useState<"routine" | "special" | "limits" | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  if (!data?.config || !plan) return <p className="page loading">Planning the week…</p>;
  const config = data.config;
  const days = plan.days;
  const edited = days.find((d) => d.date === editing);
  const first = days[0].date;
  const last = days[days.length - 1].date;
  const left = days.filter((d) => !d.past);
  const ahead = left.filter((d) => d.status !== "skipped");
  const skipped = left.length - ahead.length;
  const planned = ahead.filter((d) => d.outfit).length;
  const summary = [ahead.length || !skipped ? `${planned} of ${ahead.length} ${ahead.length === 1 ? "day" : "days"} ${left.length < days.length ? "left " : ""}dressed` : null, ahead.length - planned ? `${ahead.length - planned} still open` : null, skipped ? `${skipped} skipped` : null]
    .filter(Boolean)
    .join(", ");

  // Shuffle: new looks for every day that isn't locked or skipped, from what is clean.
  const shuffle = () => dispatch({ type: "shuffle", week: monday, dates: ahead.filter((d) => d.status !== "locked").map((d) => d.date) });

  return (
    <div className="page week">
      <header className="page-head wrap-between">
        <div className="page-lead">
          <h1 className="serif page-title">
            {dayMonth(first)} – {dayMonth(last)}
          </h1>
          <div>
            <span className="muted small">{capitalize(summary)}.</span>
            <ForecastPlace />
          </div>
        </div>
        <div className="row gap-8 wrap desktop-only">
          <button className="pill" onClick={() => setSheet("routine")}>Edit routine</button>
          <button className="pill" onClick={() => setSheet("special")}>Add a special date</button>
          <button className="pill pill-dark" onClick={shuffle}><ShuffleIcon /> Shuffle looks</button>
        </div>
      </header>

      <BuildBanner page="week" />
      <LaundryReminder config={config} worn={plan.worn} />
      <Notices items={plan.warnings} />

      <section className="card routine mobile-only">
        <div className="row-between">
          <span className="eyebrow">Your routine</span>
          <div className="row">
            <button className="text-btn" onClick={() => setSheet("routine")}>Edit</button>
            <button className="text-btn" onClick={() => setSheet("special")}>Special date</button>
          </div>
        </div>
        <div className="routine-grid">
          {days.map((d) => {
            const skip = d.status === "skipped";
            const occasion = skip ? "Skipped" : occasionLabel(config, d.occasion);
            return (
              <button key={d.date} className="routine-cell" title={occasion} aria-label={`${shortDay(d.date)}: ${occasion}${state.special[d.date] && !skip ? ", special date" : ""}. Change or skip`} onClick={() => setEditing(d.date)}>
                <span className="routine-day">{shortDay(d.date)}</span>
                <span className={`routine-occ ${skip ? "is-skipped" : state.special[d.date] ? "is-special" : WORKISH.has(d.occasion) ? "is-work" : ""}`}>{skip ? "Skip" : shortOccasion(d.occasion)}</span>
              </button>
            );
          })}
        </div>
        <span className="muted small">Tap a day to change or skip it. Edit sets the whole week.{days.some((d) => state.special[d.date]) && " Highlighted days are special dates."}</span>
      </section>

      <div className="week-bar">
        <div className="view-switch" role="group" aria-label="Which week">
          <button aria-pressed={!nextWeek} onClick={() => setParams({}, { replace: true })}>This week</button>
          <button aria-pressed={nextWeek} onClick={() => setParams({ next: "" }, { replace: true })}>Next week</button>
        </div>
        <label className="check">
          <input type="checkbox" checked={state.weekend} onChange={(e) => dispatch({ type: "weekend", on: e.target.checked })} />
          Include weekend
        </label>
        <button className="text-btn desktop-only" onClick={() => setSheet("limits")}>How often to repeat</button>
      </div>

      <ol className="days">
        {days.map((d) => (
          <DayCard key={d.date} day={d} config={config} onEdit={() => setEditing(d.date)} />
        ))}
      </ol>

      <button className="btn btn-outline btn-lg mobile-only" onClick={shuffle}><ShuffleIcon /> Shuffle looks</button>
      <button className="text-btn mobile-only" onClick={() => setSheet("limits")}>How often to repeat</button>

      {edited && <DaySheet day={edited} config={config} onClose={() => setEditing(null)} />}
      {sheet === "routine" && (
        <RoutineSheet
          config={config}
          routine={routine}
          onSave={(r) => {
            dispatch({ type: "setRoutine", routine: r });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "limits" && <WearLimits config={config} onClose={() => setSheet(null)} />}
      {sheet === "special" && <SpecialDates config={config} start={monday > todayKey() ? monday : todayKey()} onClose={() => setSheet(null)} />}
    </div>
  );
}

function DayCard({ day, config, onEdit }: { day: PlannedDay; config: AppConfig; onEdit: () => void }) {
  const { data } = useWardrobe();
  const { state, dispatch } = useStore();
  const special = !!state.special[day.date];
  const o = day.outfit;
  const pieces = o ? o.garments.map((id) => data!.garmentById.get(id)).filter((g) => !!g) : [];
  const locked = day.status === "locked";
  const skipped = day.status === "skipped";
  const swap = () => {
    if (!day.ranked.length) return;
    const idx = o ? day.ranked.findIndex((x) => x.id === o.id) : -1;
    const next = day.ranked[(idx + 1) % day.ranked.length];
    if (next.id !== o?.id) dispatch({ type: "pick", date: day.date, outfit: next.id });
  };
  const canSwap = day.ranked.some((x) => x.id !== o?.id);

  return (
    <li className={`day day-${day.status} ${day.past ? "day-past" : ""}`} aria-current={day.date === todayKey() ? "date" : undefined}>
      <div className="day-head">
        <span className="day-date">{shortDay(day.date)}</span>
        <span className={`tag tag-${day.status}`}>{day.past && !skipped ? "Past" : day.date === todayKey() && day.status === "planned" ? "Today" : TAG[day.status]}</span>
      </div>
      <span className="muted small day-wx"><DayWeatherText w={day.weather} /></span>
      <Link className="day-lay" to={`/day/${day.date}`} aria-label={`Open ${shortDay(day.date)}${o ? `: ${o.name}` : ""}`}>
        {o ? <FlatLay garments={pieces} small label={o.name} /> : <div className="day-reason">{skipped ? "No outfit needed" : day.reason}</div>}
      </Link>
      <div className="day-text">
        {day.past ? <span className="serif occasion-small">{occasionLabel(config, day.occasion)}</span> : (
          <button className={`serif occasion-small occasion-btn ${special && !skipped ? "is-special" : ""}`} title={`${special && !skipped ? "Special date. " : ""}Change the occasion or skip this day`} onClick={onEdit}>
            <span>{skipped ? "Skipped" : occasionLabel(config, day.occasion)}</span>
          </button>
        )}
        {o && (
          <Link className="serif day-name" to={`/day/${day.date}`}>{o.name}</Link>
        )}
        {o && <span className="muted tiny">{pieces.map((g, i) => <Fragment key={g.id}>{i > 0 && " · "}<LooksLink g={g} className="piece-link">{g.name}</LooksLink></Fragment>)}</span>}
        {day.compromise && <span className="compromise tiny">{day.compromise}</span>}
      </div>
      {!day.past && skipped && (
        <div className="day-actions">
          <button className="pill pill-sm" onClick={() => dispatch({ type: "unskip", date: day.date })}>Plan this day</button>
        </div>
      )}
      {!day.past && (o || canSwap) && (
        <div className="day-actions">
          <button className="pill pill-sm" onClick={swap} disabled={locked || !canSwap} aria-label={o ? "Swap for another look" : undefined}
            data-tip={!o ? undefined : locked ? "Unlock to swap" : canSwap ? "Swap for another look" : "No other look fits"}>
            {o ? <SwapIcon /> : "Fill"}
          </button>
          {o && (
            <button
              className={`pill pill-sm ${locked ? "is-on" : ""}`}
              aria-label={locked ? "Unlock this look" : "Lock this look"}
              data-tip={locked ? "Unlock" : "Lock this look"}
              onClick={() => dispatch(locked ? { type: "unlock", date: day.date } : { type: "lock", date: day.date, outfit: o.id })}
            >
              <LockIcon open={!locked} />
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function RoutineSheet({
  config, routine, onSave, onClose,
}: {
  config: AppConfig;
  routine: Record<Weekday, string>;
  onSave: (r: Record<Weekday, string>) => void;
  onClose: () => void;
}) {
  const [r, setR] = useState(routine);
  const { state, dispatch } = useStore();
  // The days to come that don't follow the routine, under their weekday.
  const exceptions = (wd: Weekday) => [...new Set([...Object.keys(state.special), ...state.skipped])]
    .filter((d) => d >= todayKey() && weekdayOf(d) === wd).sort()
    .map((date) => {
      const skipped = state.skipped.includes(date);
      return {
        date,
        label: `${dayMonth(date)}: ${skipped ? "skipped" : occasionLabel(config, state.special[date])}`,
        remove: () => dispatch(skipped ? { type: "unskip", date } : { type: "special", date, occasion: null }),
      };
    });
  return (
    <Sheet title="Your routine" onClose={onClose}>
      <p className="muted small">What you usually do each week.{ROUTINE_ORDER.some((wd) => exceptions(wd).length) && " Dates after “Except” keep their own plan; tap one to remove it."}</p>
      <div className="form-rows">
        {ROUTINE_ORDER.map((wd) => (
          <div key={wd} className={`form-row${exceptions(wd).length ? " has-special" : ""}`}>
            <label htmlFor={`occ-${wd}`}>{capitalize(wd)}</label>
            <select id={`occ-${wd}`} value={r[wd]} onChange={(e) => setR({ ...r, [wd]: e.target.value })}>
              {config.occasions.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>
            {exceptions(wd).length > 0 && (
              <div className="special-note">
                <span>Except</span>
                {exceptions(wd).map((x) => (
                  <button key={x.date} type="button" title="Remove, back to the routine" aria-label={`Remove ${x.label}`} onClick={x.remove}>{x.label} <CloseIcon size={12} /></button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <button className="btn btn-primary btn-lg" onClick={() => onSave(r)}>Save routine</button>
    </Sheet>
  );
}
