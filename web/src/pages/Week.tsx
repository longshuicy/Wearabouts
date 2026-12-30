import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BuildBanner } from "../components/BuildBanner";
import { FlatLay } from "../components/FlatLay";
import { ShuffleIcon } from "../components/Icons";
import { Notices } from "../components/Notice";
import { Sheet } from "../components/Sheet";
import { WearLimits } from "../components/WearLimits";
import { DayWeatherText, ForecastPlace } from "../components/WeatherLine";
import { useWardrobe } from "../data/WardrobeProvider";
import type { AppConfig } from "../data/types";
import { addDays, capitalize, dayMonth, nextDays, shortDay, todayKey, weekdayOf, type Weekday } from "../lib/dates";
import { occasionLabel, type PlannedDay } from "../planner/planner";
import { usePlan, useThisMonday } from "../planner/usePlan";
import { useStore } from "../store/store";

const ROUTINE_ORDER: Weekday[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const WORKISH = new Set(["workday", "presentation", "conference", "wfh", "work-to-dinner"]);
const SHORT: Record<string, string> = {
  workday: "Work", presentation: "Present", conference: "Conf", wfh: "WFH", "work-to-dinner": "Work+",
  active: "Active", travel: "Travel", friends: "Friends", "date-night": "Date", neighborhood: "Local",
  errands: "Errands", home: "Home", lounge: "Lounge", "low-energy": "Rest",
};

const TAG: Record<PlannedDay["status"], string> = { locked: "Locked", picked: "Your pick", planned: "Planned", empty: "Open" };

// The Weekly Edit — one week from Monday, weekdays only unless the weekend is on, as a coordinated spread.
export default function Week() {
  const { data } = useWardrobe();
  const [params, setParams] = useSearchParams();
  const nextWeek = params.has("next");
  const plan = usePlan(nextWeek);
  const monday = addDays(useThisMonday(), nextWeek ? 7 : 0);
  const { state, dispatch, routine } = useStore();
  const [sheet, setSheet] = useState<"routine" | "special" | "limits" | null>(null);

  if (!data?.config || !plan) return <p className="page loading">Planning the week…</p>;
  const config = data.config;
  const days = plan.days;
  const first = days[0].date;
  const last = days[days.length - 1].date;
  const ahead = days.filter((d) => !d.past);
  const planned = ahead.filter((d) => d.outfit).length;
  const summary = [`${planned} of ${ahead.length} ${ahead.length === 1 ? "day" : "days"} ${ahead.length < days.length ? "left " : ""}dressed`, ahead.length - planned ? `${ahead.length - planned} still open` : null]
    .filter(Boolean)
    .join(", ");

  // Shuffle: new looks for every day that isn't locked. No piece repeats past its weekly limit.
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
          {ROUTINE_ORDER.slice(0, state.weekend ? 7 : 5).map((wd) => (
            <div key={wd} className="routine-cell">
              <span className="routine-day">{capitalize(wd).slice(0, 1)}</span>
              <span className={`routine-occ ${WORKISH.has(routine[wd]) ? "is-work" : ""}`} title={occasionLabel(config, routine[wd])}>
                {SHORT[routine[wd]] ?? routine[wd]}
              </span>
            </div>
          ))}
        </div>
      </section>

      <div className="row-between wrap">
        <div className="chips" role="group" aria-label="Which week">
          <button className={`pill pill-sm ${nextWeek ? "" : "pill-dark"}`} aria-pressed={!nextWeek} onClick={() => setParams({}, { replace: true })}>This week</button>
          <button className={`pill pill-sm ${nextWeek ? "pill-dark" : ""}`} aria-pressed={nextWeek} onClick={() => setParams({ next: "" }, { replace: true })}>Next week</button>
        </div>
        <div className="legend">
          <span><i className="key key-locked" />Locked</span>
          <span><i className="key key-planned" />Planned</span>
        </div>
        <button className="text-btn" onClick={() => setSheet("limits")}>Wear limits</button>
        <label className="check">
          <input type="checkbox" checked={state.weekend} onChange={(e) => dispatch({ type: "weekend", on: e.target.checked })} />
          Include weekend
        </label>
      </div>

      <ol className="days">
        {days.map((d) => (
          <DayCard key={d.date} day={d} config={config} />
        ))}
      </ol>

      <button className="btn btn-outline btn-lg mobile-only" onClick={shuffle}><ShuffleIcon /> Shuffle looks</button>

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
      {sheet === "special" && (
        <Sheet title="A special date" onClose={() => setSheet(null)}>
          <p className="muted small">Give one day its own occasion. The plan updates straight away.</p>
          <div className="form-rows">
            {nextDays(monday, 7).filter((date) => date >= todayKey()).map((date) => (
              <label key={date} className="form-row">
                <span>{shortDay(date)}</span>
                <select
                  value={state.special[date] ?? ""}
                  onChange={(e) => dispatch({ type: "special", date, occasion: e.target.value || null })}
                >
                  <option value="">Routine · {occasionLabel(config, routine[weekdayOf(date)])}</option>
                  {config.occasions.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function DayCard({ day, config }: { day: PlannedDay; config: AppConfig }) {
  const { data } = useWardrobe();
  const { dispatch, routine } = useStore();
  const usual = routine[weekdayOf(day.date)];
  const o = day.outfit;
  const pieces = o ? o.garments.map((id) => data!.garmentById.get(id)).filter((g) => !!g) : [];
  const locked = day.status === "locked";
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
        <span className={`tag tag-${day.status}`}>{day.past ? "Past" : day.date === todayKey() && day.status === "planned" ? "Today" : TAG[day.status]}</span>
      </div>
      <span className="muted small day-wx"><DayWeatherText w={day.weather} /></span>
      <Link className="day-lay" to={`/day/${day.date}`} aria-label={`Open ${shortDay(day.date)}${o ? `: ${o.name}` : ""}`}>
        {o ? <FlatLay garments={pieces} small label={o.name} /> : <div className="day-reason">{day.reason}</div>}
      </Link>
      <div className="day-text">
        {day.past ? <span className="serif occasion-small">{occasionLabel(config, day.occasion)}</span> : (
          <select
            className="serif occasion-small occasion-select"
            aria-label={`Occasion for ${shortDay(day.date)}`}
            title={`Change the occasion for this day only${locked ? ". This also unlocks it" : ""}`}
            value={day.occasion}
            onChange={(e) => dispatch({ type: "special", date: day.date, occasion: e.target.value === usual ? null : e.target.value })}
          >
            {config.occasions.map((x) => <option key={x.id} value={x.id}>{x.label}{x.id === usual ? " (routine)" : ""}</option>)}
          </select>
        )}
        {o && (
          <Link className="serif day-name" to={`/day/${day.date}`}>{o.name}</Link>
        )}
        {o && <span className="muted tiny">{pieces.map((g) => g.name).join(" · ")}</span>}
        {day.compromise && <span className="compromise tiny">{day.compromise}</span>}
      </div>
      {!day.past && (o || canSwap) && (
        <div className="day-actions">
          <button className="pill pill-sm" onClick={swap} disabled={locked || !canSwap}>
            {o ? "Swap" : "Fill"}
          </button>
          {o && (
            <button
              className="pill pill-sm"
              onClick={() => dispatch(locked ? { type: "unlock", date: day.date } : { type: "lock", date: day.date, outfit: o.id })}
            >
              {locked ? "Unlock" : "Lock"}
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
  return (
    <Sheet title="Your routine" onClose={onClose}>
      <div className="form-rows">
        {ROUTINE_ORDER.map((wd) => (
          <div key={wd} className="form-row">
            <label htmlFor={`occ-${wd}`}>{capitalize(wd)}</label>
            <select id={`occ-${wd}`} value={r[wd]} onChange={(e) => setR({ ...r, [wd]: e.target.value })}>
              {config.occasions.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <button className="btn btn-primary btn-lg" onClick={() => onSave(r)}>Save routine</button>
    </Sheet>
  );
}
