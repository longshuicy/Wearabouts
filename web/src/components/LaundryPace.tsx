import { useState } from "react";
import type { AppConfig, Garment, Outfit } from "../data/types";
import { capitalize } from "../lib/dates";
import { LAUNDRY_DEFAULTS, laundryPace, withWears } from "../lib/laundry";
import { deg, type Units } from "../lib/units";
import { useUnits } from "./WeatherLine";
import { useStore } from "../store/store";
import { readJson, writeJson } from "../lib/storage";

const LOAD_KEY = "wearabouts:laundry-load"; // where the load was kept before it was saved with the plan
const LOADS = { 10: "Small, 10 pieces", 15: "Medium, 15 pieces", 20: "Large, 20 pieces" };
const LONGEST = { 7: "1 week", 10: "10 days", 14: "2 weeks", 21: "3 weeks", 28: "4 weeks" };
const KEEP = { 0: "Nothing, wear it all", 25: "A quarter", 33: "A third", 50: "Half" };
const WEARS = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30];

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const range = ([lo, hi]: [number, number], units: Units) =>
  lo <= -50 ? `below ${deg(hi, units)}` : hi >= 50 ? `above ${deg(lo, units)}` : `${deg(lo, units)}–${deg(hi, units)}`;

/** How often to do the laundry, and how long it could wait, in each kind of weather. Needs no AI. */
export function LaundryPaceTable({ outfits, garments, config }: { outfits: Outfit[]; garments: Map<string, Garment>; config: AppConfig }) {
  const { state, dispatch } = useStore();
  const [editing, setEditing] = useState(false);
  const units = useUnits();
  const defaults = config; // before the user's own rules
  config = withWears(config, state.laundry);
  const savedLoad = readJson<number>(LOAD_KEY);
  const rules = { ...LAUNDRY_DEFAULTS, ...(savedLoad && savedLoad in LOADS && { load: savedLoad }), ...state.laundry };
  const { load, longest: wait, keep } = rules;
  const washed = Object.entries(config.wear_groups).filter(([, g]) => g.wears_before_wash);
  const changed = load !== LAUNDRY_DEFAULTS.load || wait !== LAUNDRY_DEFAULTS.longest || keep !== LAUNDRY_DEFAULTS.keep
    || washed.some(([id, g]) => g.wears_before_wash !== defaults.wear_groups[id].wears_before_wash);
  const reset = () => {
    writeJson(LOAD_KEY, null);
    dispatch({ type: "laundry", rules: null });
  };
  const looks = outfits.filter((o) => o.complete !== false);
  const rows = Object.entries(config.temperature_bands_c).map(([band, temps]) => ({
    band, temps, ...laundryPace(looks.filter((o) => o.facets.temperature?.includes(band)), garments, config, rules),
  }));
  const known = rows.filter((r) => r.ideal !== null);
  const ideals = known.map((r) => r.ideal!);
  const [soonest, latest] = [Math.min(...ideals), Math.max(...ideals)];
  const firsts = [...new Set(known.map((r) => r.first?.toLowerCase()).filter(Boolean))];
  const longest = known.length ? known.reduce((a, b) => (b.stretch > a.stretch ? b : a)) : null;
  const shortest = known.length ? known.reduce((a, b) => (b.stretch < a.stretch ? b : a)) : null;

  return (
    <div className="stack-16">
      <div className="row-between wrap">
      {longest && shortest ? <dl className="facts" aria-live="polite">
        <div><dd className="serif">{soonest === latest ? days(latest) : `${soonest}–${latest} days`}</dd><dt>ideal time between washes</dt></div>
        <div><dd className="serif">{days(longest.stretch)}</dd><dt>longest stretch, in {longest.band} weather</dt></div>
        {shortest !== longest && <div><dd className="serif">{days(shortest.stretch)}</dd><dt>shortest stretch, in {shortest.band} weather</dt></div>}
      </dl> : <p className="analysis-text muted">Too few looks to say how often to wash. Build more looks{changed && ", or loosen your laundry rules"}.</p>}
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
      <div className="table-scroll">
        <table className="pace">
          <thead><tr><th scope="col">Weather</th><th scope="col">Ideal</th><th scope="col">Stretch</th><th scope="col">Each wash</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.band}>
                <th scope="row">{capitalize(r.band)} <span className="muted small">{range(r.temps, units)}</span></th>
                {r.ideal === null
                  ? <td colSpan={3} className="muted">Too few looks to say ({r.looks})</td>
                  : <><td><strong>Every {days(r.ideal)}</strong></td><td>Up to {days(r.stretch)}</td><td>{r.load} pieces</td></>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </div>
      {firsts.length > 0 && <p className="analysis-text">What runs out first: {firsts.join(" or ")}.</p>}
      <details className="builtin small">
        <summary>How this is worked out</summary>
        <div className="stack-8 analysis-text muted">
          <p className="analysis-text"><strong>Stretch</strong> is about how many days in a row you could wear a clean look you already have, one look a day. New looks can make it longer.</p>
          <p className="analysis-text"><strong>Ideal</strong> is when a load of {load} pieces is full, but never later than {days(wait)}{keep > 0 && `, and with about ${KEEP[keep as keyof typeof KEEP]?.toLowerCase() ?? `${keep}%`} of the stretch left`}.</p>
          <p className="analysis-text">Washed after: {washed.map(([name, g]) => `${name} ${g.wears_before_wash} ${g.wears_before_wash === 1 ? "wear" : "wears"}`).join(", ")}. Shoes and accessories don’t count.</p>
          <p className="analysis-text">These rules don’t change the weekly plan. That follows the wear limits on the Week page.</p>
          <p className="analysis-text">Underwear, socks, pajamas and towels aren’t in the app. If those run out sooner, they set the pace.</p>
        </div>
      </details>
    </div>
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
