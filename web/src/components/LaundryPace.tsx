import { useState } from "react";
import type { AppConfig, Garment, Outfit } from "../data/types";
import { capitalize } from "../lib/dates";
import { laundryPace } from "../lib/laundry";
import { deg, type Units } from "../lib/units";
import { useUnits } from "./WeatherLine";
import { readJson, writeJson } from "../lib/storage";

const LOAD_KEY = "wearabouts:laundry-load";
const LOADS = { 10: "Small, about 10 pieces", 15: "Medium, about 15 pieces", 20: "Large, about 20 pieces" };

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const range = ([lo, hi]: [number, number], units: Units) =>
  lo <= -50 ? `below ${deg(hi, units)}` : hi >= 50 ? `above ${deg(lo, units)}` : `${deg(lo, units)}–${deg(hi, units)}`;

/** How often to do the laundry, and how long it could wait, in each kind of weather. Needs no AI. */
export function LaundryPaceTable({ outfits, garments, config }: { outfits: Outfit[]; garments: Map<string, Garment>; config: AppConfig }) {
  const [load, setLoad] = useState(() => {
    const saved = readJson<number>(LOAD_KEY);
    return saved && saved in LOADS ? saved : 15;
  });
  const units = useUnits();
  const looks = outfits.filter((o) => o.complete !== false);
  const rows = Object.entries(config.temperature_bands_c).map(([band, temps]) => ({
    band, temps, ...laundryPace(looks.filter((o) => o.facets.temperature?.includes(band)), garments, config, load),
  }));
  const known = rows.filter((r) => r.ideal !== null);
  if (!known.length) return <p className="analysis-text muted">Build more looks to see how often you need to do laundry.</p>;
  const ideals = known.map((r) => r.ideal!);
  const [soonest, latest] = [Math.min(...ideals), Math.max(...ideals)];
  const firsts = [...new Set(known.map((r) => r.first?.toLowerCase()).filter(Boolean))];
  const longest = known.reduce((a, b) => (b.stretch > a.stretch ? b : a));
  const shortest = known.reduce((a, b) => (b.stretch < a.stretch ? b : a));

  return (
    <div className="stack-16">
      <dl className="facts laundry-facts">
        <div><dd className="serif">{soonest === latest ? days(latest) : `${soonest}–${latest} days`}</dd><dt>ideal time between washes</dt></div>
        <div><dd className="serif">{days(longest.stretch)}</dd><dt>longest stretch, in {longest.band} weather</dt></div>
        {shortest !== longest && <div><dd className="serif">{days(shortest.stretch)}</dd><dt>shortest stretch, in {shortest.band} weather</dt></div>}
      </dl>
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
      {firsts.length > 0 && <p className="analysis-text">What runs out first: {firsts.join(" or ")}.</p>}
      <label className="row gap-8 small wrap">
        <span className="muted">Your washer load</span>
        <select value={load} onChange={(e) => {
          setLoad(Number(e.target.value));
          writeJson(LOAD_KEY, Number(e.target.value));
        }}>
          {Object.entries(LOADS).map(([n, text]) => <option key={n} value={n}>{text}</option>)}
        </select>
      </label>
      <details className="builtin small">
        <summary>How this is worked out</summary>
        <div className="stack-8 analysis-text muted">
          <p className="analysis-text"><strong>Stretch</strong> is about how many days in a row you could wear a clean look you already have, one look a day. New looks can make it longer.</p>
          <p className="analysis-text"><strong>Ideal</strong> is when a load is full, but never later than two weeks, and always with about a third of the stretch left.</p>
          <p className="analysis-text">Washed after: {Object.entries(config.wear_groups).filter(([, g]) => g.wears_before_wash).map(([name, g]) => `${name} ${g.wears_before_wash} ${g.wears_before_wash === 1 ? "wear" : "wears"}`).join(", ")}. Shoes and accessories don’t count.</p>
          <p className="analysis-text">Underwear, socks, pajamas and towels aren’t in the app. If those run out sooner, they set the pace.</p>
        </div>
      </details>
    </div>
  );
}
