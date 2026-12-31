import { useState } from "react";
import type { AppConfig, Garment, Outfit } from "../data/types";
import { capitalize } from "../lib/dates";
import { LAUNDRY_DEFAULTS, LOAD_KEY, LOADS, laundryByWeather } from "../lib/laundry";
import { bandRange } from "../lib/units";
import { useUnits } from "./WeatherLine";
import { useStore } from "../store/store";
import { writeJson } from "../lib/storage";

const LONGEST = { 7: "1 week", 10: "10 days", 14: "2 weeks", 21: "3 weeks", 28: "4 weeks" };
const KEEP = { 0: "Nothing, wear it all", 25: "A quarter", 33: "A third", 50: "Half" };
const WEARS = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30];

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** How often to do the laundry, and how long it could wait, in each kind of weather. Needs no AI. */
export function LaundryPaceTable({ outfits, garments, config }: { outfits: Outfit[]; garments: Map<string, Garment>; config: AppConfig }) {
  const { state, dispatch } = useStore();
  const [editing, setEditing] = useState(false);
  const units = useUnits();
  const defaults = config; // before the user's own rules
  const { rules, rows, firsts, config: current } = laundryByWeather(outfits, garments, defaults, state.laundry);
  config = current;
  const { load, longest: wait, keep } = rules;
  const washed = Object.entries(config.wear_groups).filter(([, g]) => g.wears_before_wash);
  const changed = load !== LAUNDRY_DEFAULTS.load || wait !== LAUNDRY_DEFAULTS.longest || keep !== LAUNDRY_DEFAULTS.keep
    || washed.some(([id, g]) => g.wears_before_wash !== defaults.wear_groups[id].wears_before_wash);
  const reset = () => {
    writeJson(LOAD_KEY, null);
    dispatch({ type: "laundry", rules: null });
  };
  const ideals = rows.flatMap((r) => r.ideal ?? []);
  const [soonest, latest] = [Math.min(...ideals), Math.max(...ideals)];
  const most = Math.max(...rows.map((r) => r.stretch), 1);

  return (
    <section className="stack-12 pace-panel" aria-labelledby="pace-title">
      <div className="row-between wrap">
        <div className="stack-2">
          <h2 id="pace-title" className="card-title">How long your clothes last</h2>
          <p className="small-body muted" aria-live="polite">
            {ideals.length
              ? <>Best washed every {soonest === latest ? days(latest) : `${soonest} to ${latest} days`}.{firsts.length > 0 && ` ${capitalize(firsts.join(" or "))} run out first.`}</>
              : <>Too few looks to say how often to wash. Build more looks{changed && ", or loosen your laundry rules"}.</>}
          </p>
        </div>
        <button className="pill pill-sm" aria-expanded={editing} aria-controls="laundry-rules" onClick={() => setEditing((e) => !e)}>
          {editing ? "Done" : "Change laundry rules"}
        </button>
      </div>
      <div className={editing ? "laundry-layout" : undefined}>
      {editing && (
        <section id="laundry-rules" className="card" aria-label="Laundry rules">
          <div className="row-between">
            <h2 className="card-title">Laundry rules</h2>
            <button className="text-btn" disabled={!changed} onClick={reset}>Reset</button>
          </div>
          <p className="small muted">The numbers change as you do. Saved by itself.</p>
          <div className="form-rows">
            {washed.map(([id, g]) => (
              <RuleSelect key={id} label={capitalize(id)} value={g.wears_before_wash!}
                options={[...new Set([...WEARS, defaults.wear_groups[id].wears_before_wash!, g.wears_before_wash!])].sort((a, b) => a - b).map((n) => [n, `Wash after ${n} ${n === 1 ? "wear" : "wears"}`])}
                onChange={(n) => dispatch({ type: "laundry", rules: { wears: { ...state.laundry.wears, [id]: n } } })} />
            ))}
            <RuleSelect label="Washer load" value={load} options={entries(LOADS)} onChange={(n) => dispatch({ type: "laundry", rules: { load: n } })} />
            <RuleSelect label="Longest wait" value={wait} options={entries(LONGEST)} onChange={(n) => dispatch({ type: "laundry", rules: { longest: n } })} />
            <RuleSelect label="Keep clean" value={keep} options={entries(KEEP)} onChange={(n) => dispatch({ type: "laundry", rules: { keep: n } })} />
          </div>
        </section>
      )}
      <ul className="pace-strip">
        {rows.map((r) => (
          <li key={r.band}>
            <span><strong>{capitalize(r.band)}</strong> <span className="muted">{bandRange(r.temps, units)}</span></span>
            {r.ideal === null
              ? <span className="muted">Too few looks ({r.looks})</span>
              : <>
                  <span className="load-bar" aria-hidden="true"><span style={{ width: `${(r.stretch / most) * 100}%` }} /></span>
                  <span>Lasts <strong>{days(r.stretch)}</strong></span>
                  <span className="muted">Wash every {days(r.ideal)}</span>
                </>}
          </li>
        ))}
      </ul>
      </div>
      <details className="builtin small">
        <summary>How this is worked out</summary>
        <div className="stack-8 analysis-text muted">
          <p className="analysis-text"><strong>Lasts</strong> is about how many days in a row you could wear a clean look you already have, one look a day. New looks can make it longer.</p>
          <p className="analysis-text"><strong>Wash every</strong> is when a load of {load} pieces is full, but never later than {days(wait)}{keep > 0 && `, and with about ${KEEP[keep as keyof typeof KEEP]?.toLowerCase() ?? `${keep}%`} of that time left`}.</p>
          <p className="analysis-text">Washed after: {washed.map(([name, g]) => `${name} ${g.wears_before_wash} ${g.wears_before_wash === 1 ? "wear" : "wears"}`).join(", ")}. Shoes and accessories don’t count.</p>
          <p className="analysis-text">The same wears per wash decide what goes in the hamper. None of this changes the weekly plan, which follows the wear limits on the Week page.</p>
          <p className="analysis-text">Underwear, socks, pajamas and towels aren’t in the app. If those run out sooner, they set the pace.</p>
        </div>
      </details>
    </section>
  );
}

const entries = (o: Record<number, string>) => Object.entries(o).map(([n, text]): [number, string] => [Number(n), text]);

function RuleSelect({ label, value, options, onChange }: { label: string; value: number; options: [number, string][]; onChange: (n: number) => void }) {
  return (
    <label className="form-row">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map(([n, text]) => <option key={n} value={n}>{text}</option>)}
      </select>
    </label>
  );
}
