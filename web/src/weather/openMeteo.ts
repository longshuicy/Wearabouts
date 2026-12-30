// Open-Meteo forecast (no API key), reduced to one summary per day.
import type { AppConfig } from "../data/types";

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  /** true when the coordinates came from the browser, not the config fallback */
  precise: boolean;
  /** picked by name; browser location doesn't replace it by itself */
  chosen?: boolean;
}

export interface DayWeather {
  date: string; // YYYY-MM-DD, in the forecast location's time zone
  /** apparent temperature over the hours that matter, °C */
  feelsLow: number;
  feelsHigh: number;
  /** plain air temperature for the whole day, °C */
  tempMin: number;
  tempMax: number;
  precipMax: number; // %
  windMax: number; // km/h
  code: number; // dominant WMO weather code during the day
  /** first hour (0–23) in the day window where precipitation ≥ threshold, or null */
  wetFrom: number | null;
  wetHours: number;
  /** temperature bands the day touches, e.g. ["cold", "chilly"] */
  bands: string[];
  /** weather facets: rainy, snowy, windy, temperature-swing — or dry */
  conditions: string[];
}

export interface Forecast {
  place: Place;
  fetchedAt: number;
  days: DayWeather[];
}

interface OpenMeteoResponse {
  hourly: {
    time: string[];
    apparent_temperature: number[];
    precipitation_probability: (number | null)[];
    wind_speed_10m: number[];
    weather_code: number[];
  };
  daily: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
  };
}

/** Cities by name, best match first. */
export async function findPlaces(name: string): Promise<Place[]> {
  const params = new URLSearchParams({ name, count: "5", language: "en", format: "json" });
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`);
  if (!res.ok) throw new Error("Couldn’t look up that city. Try again.");
  const json = (await res.json()) as { results?: { name: string; admin1?: string; country_code?: string; latitude: number; longitude: number }[] };
  return (json.results ?? []).map((r) => ({
    name: [r.name, r.admin1, r.country_code].filter(Boolean).join(", "),
    latitude: r.latitude, longitude: r.longitude, precise: false, chosen: true,
  }));
}

const ENDPOINT = "https://api.open-meteo.com/v1/forecast";

export async function fetchForecast(place: Place, config: AppConfig, signal?: AbortSignal): Promise<Forecast> {
  const params = new URLSearchParams({
    latitude: place.latitude.toFixed(2),
    longitude: place.longitude.toFixed(2),
    hourly: "apparent_temperature,precipitation_probability,wind_speed_10m,weather_code",
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: "auto",
    forecast_days: "14", // to the end of next week
    past_days: "6", // back to Monday
    wind_speed_unit: "kmh",
    temperature_unit: "celsius",
  });
  const res = await fetch(`${ENDPOINT}?${params}`, { signal });
  if (!res.ok) throw new Error(`Open-Meteo returned ${res.status}`);
  const json = (await res.json()) as OpenMeteoResponse;
  return { place, fetchedAt: Date.now(), days: reduce(json, config) };
}

function reduce(r: OpenMeteoResponse, config: AppConfig): DayWeather[] {
  const t = config.weather_thresholds;
  const [fromHour, toHour] = t.day_hours;
  return r.daily.time.map((date, i) => {
    const idx: number[] = [];
    r.hourly.time.forEach((ts, k) => {
      if (!ts.startsWith(date)) return;
      const hour = Number(ts.slice(11, 13));
      if (hour >= fromHour && hour <= toHour) idx.push(k);
    });
    const feels = idx.map((k) => r.hourly.apparent_temperature[k]);
    const precip = idx.map((k) => r.hourly.precipitation_probability[k] ?? 0);
    const wind = idx.map((k) => r.hourly.wind_speed_10m[k]);
    const codes = idx.map((k) => r.hourly.weather_code[k]);
    const feelsLow = Math.min(...feels);
    const feelsHigh = Math.max(...feels);
    const precipMax = Math.max(0, ...precip);
    const windMax = Math.max(0, ...wind);
    const wetIdx = precip.findIndex((p) => p >= t.precipitation_probability);
    const wetFrom = wetIdx >= 0 ? Number(r.hourly.time[idx[wetIdx]].slice(11, 13)) : null;
    const code = dominantCode(codes);

    const conditions: string[] = [];
    if (precipMax >= t.precipitation_probability) conditions.push(isSnow(code) ? "snowy" : "rainy");
    if (windMax >= t.wind_kmh) conditions.push("windy");
    if (feelsHigh - feelsLow >= t.swing_c) conditions.push("temperature-swing");
    if (!conditions.some((c) => c === "rainy" || c === "snowy")) conditions.unshift("dry");

    return {
      date,
      feelsLow,
      feelsHigh,
      tempMin: r.daily.temperature_2m_min[i],
      tempMax: r.daily.temperature_2m_max[i],
      precipMax,
      windMax,
      code,
      wetFrom,
      wetHours: precip.filter((p) => p >= t.precipitation_probability).length,
      bands: bandsFor(feelsLow, feelsHigh, config.temperature_bands_c),
      conditions,
    };
  }).filter((d) => Number.isFinite(d.feelsLow));
}

function bandsFor(low: number, high: number, bands: AppConfig["temperature_bands_c"]): string[] {
  return Object.entries(bands)
    .filter(([, [lo, hi]]) => high >= lo && low < hi)
    .map(([name]) => name);
}

// The most significant weather during the day: precipitation beats cloud beats clear.
function dominantCode(codes: number[]): number {
  const rank = (c: number) => (c >= 95 ? 9 : c >= 71 && c <= 86 ? 8 : c >= 51 ? 7 : c >= 45 ? 4 : c);
  return codes.reduce((best, c) => (rank(c) > rank(best) ? c : best), codes[0] ?? 0);
}

const isSnow = (c: number) => (c >= 71 && c <= 77) || c === 85 || c === 86;

export type Sky = "clear" | "partly" | "cloudy" | "fog" | "rain" | "snow" | "storm";

export function skyOf(code: number): Sky {
  if (code <= 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (isSnow(code)) return "snow";
  if (code >= 95) return "storm";
  return "rain";
}

/** The icon for a day: as the sky, but rain or snow that `describe` mentions always shows. */
export function iconOf(d: DayWeather): Sky {
  const sky = skyOf(d.code);
  if (d.wetFrom === null || sky === "rain" || sky === "snow" || sky === "storm") return sky;
  return d.conditions.includes("snowy") ? "snow" : "rain";
}

const SKY_WORDS: Record<Sky, string> = {
  clear: "Clear",
  partly: "Partly cloudy",
  cloudy: "Overcast",
  fog: "Foggy",
  rain: "Rain",
  snow: "Snow",
  storm: "Thunderstorms",
};

const hourLabel = (h: number) => (h === 0 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} am` : `${h - 12} pm`);

/** "Overcast, rain after 4 pm" — plain language, one line. */
export function describe(d: DayWeather): string {
  const sky = skyOf(d.code);
  const wetWord = d.conditions.includes("snowy") ? "snow" : "rain";
  let text: string;
  if (d.wetFrom === null) {
    text = sky === "rain" || sky === "snow" || sky === "storm" ? `${SKY_WORDS[sky]} possible` : SKY_WORDS[sky];
  } else if (d.wetHours >= 8) {
    text = `${capital(wetWord)} most of the day`;
  } else if (d.wetFrom <= 9) {
    text = `${capital(wetWord)} in the morning`;
  } else {
    const base = sky === "rain" || sky === "snow" || sky === "storm" ? "Cloudy" : SKY_WORDS[sky];
    text = `${base}, ${wetWord} after ${hourLabel(d.wetFrom)}`;
  }
  if (d.conditions.includes("windy")) text += ", windy";
  return text;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
