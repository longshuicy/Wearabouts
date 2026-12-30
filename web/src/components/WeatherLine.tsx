import { useState, type FormEvent } from "react";
import { deg, type Units } from "../lib/units";
import { useStore } from "../store/store";
import { forecastAge, useForecast } from "../weather/ForecastProvider";
import { describe, findPlaces, iconOf, type DayWeather, type Place } from "../weather/openMeteo";
import { PinIcon, SkyIcon } from "./Icons";

export function useUnits(): Units {
  return useStore().units;
}

/** °F / °C switch. */
export function UnitToggle() {
  const { units, dispatch } = useStore();
  return (
    <div className="unit-toggle" role="group" aria-label="Temperature units">
      {(["fahrenheit", "celsius"] as const).map((u) => (
        <button key={u} aria-pressed={units === u} onClick={() => dispatch({ type: "units", units: u })}>
          {u === "fahrenheit" ? "°F" : "°C"}
        </button>
      ))}
    </div>
  );
}

/** "48° / 39° · Overcast, rain after 4 pm" */
function weatherText(w: DayWeather, units: Units, short = false) {
  const t = short ? deg(w.tempMax, units) : `${deg(w.tempMax, units)} / ${deg(w.tempMin, units)}`;
  return `${t} · ${describe(w)}`;
}

export function DayWeatherText({ w }: { w: DayWeather | undefined }) {
  const units = useUnits();
  if (!w) return <>No forecast yet</>;
  return <><SkyIcon sky={iconOf(w)} size={22} /><span>{weatherText(w, units, true)}</span></>;
}

/** Today's header line, plus where the forecast is for and how fresh it is. */
export function WeatherLine({ w }: { w: DayWeather | undefined }) {
  const units = useUnits();
  const { status } = useForecast();
  return (
    <div className="weather">
      <div className="weather-main">
        {w ? <SkyIcon sky={iconOf(w)} /> : null}
        <span>
          {w
            ? weatherText(w, units)
            : status === "loading"
              ? "Checking the forecast…"
              : "Forecast unavailable — picks ignore the weather for now."}
        </span>
      </div>
      <ForecastPlace w={w} />
    </div>
  );
}

/** Where the forecast is for, and how to change it. */
export function ForecastPlace({ w }: { w?: DayWeather }) {
  const units = useUnits();
  const { forecast, status, locateMe, locating, locationError } = useForecast();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <div className="weather-meta">
        {forecast && (
          <span>
            Weather for {forecast.place.name}
            {!forecast.place.precise && !forecast.place.chosen ? " (default, not your location)" : ""}
            {status === "stale" ? ` · offline, forecast from ${forecastAge(forecast)}` : ""}
            {w ? ` · feels ${deg(w.feelsLow, units)}–${deg(w.feelsHigh, units)}` : ""}
          </span>
        )}
        {!forecast?.place.precise && (
          <button className="link-btn" onClick={locateMe} disabled={locating}>
            <PinIcon /> {locating ? "Locating…" : "Use my location"}
          </button>
        )}
        <button className="link-btn" onClick={() => setPicking((p) => !p)} aria-expanded={picking}>
          {picking ? "Cancel" : "Choose a city"}
        </button>
        {locationError && !forecast?.place.precise && !forecast?.place.chosen && <span role="status">{locationError}</span>}
      </div>
      {picking && <CityPicker onDone={() => setPicking(false)} />}
    </>
  );
}

function CityPicker({ onDone }: { onDone: () => void }) {
  const { choosePlace } = useForecast();
  const [name, setName] = useState("");
  const [found, setFound] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function search(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setFound(await findPlaces(name.trim()));
    } catch (err) {
      setFound(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  return (
    <form className="city-picker" onSubmit={(e) => void search(e)}>
      <input className="field" autoFocus aria-label="City" placeholder="City, e.g. Chicago" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="pill pill-sm" disabled={name.trim().length < 2}>Find</button>
      {found?.map((p) => (
        <button key={`${p.latitude},${p.longitude}`} type="button" className="pill pill-sm" onClick={() => { choosePlace(p); onDone(); }}>{p.name}</button>
      ))}
      {found?.length === 0 && <span className="small muted">No city with that name.</span>}
      {error && <span className="small" role="alert">{error}</span>}
    </form>
  );
}
