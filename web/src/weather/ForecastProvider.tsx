import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AppConfig } from "../data/types";
import { readJson, writeJson } from "../lib/storage";
import { fetchForecast, type DayWeather, type Forecast, type Place } from "./openMeteo";

const CACHE_KEY = "wearabouts:forecast";
const PLACE_KEY = "wearabouts:place";
const FRESH_MS = 60 * 60 * 1000;

export type ForecastStatus = "loading" | "live" | "stale" | "unavailable";

interface ForecastState {
  forecast: Forecast | null;
  status: ForecastStatus;
  /** look up one day's weather by date key */
  day: (date: string) => DayWeather | undefined;
  /** ask the browser for the user's position (shows the permission prompt) */
  locateMe: () => void;
  /** use a city picked by name */
  choosePlace: (p: Place) => void;
  locating: boolean;
  locationError: string | null;
}

const Ctx = createContext<ForecastState | null>(null);

function fallbackPlace(config: AppConfig | null): Place {
  const f = config?.preferences.fallback_location ?? { name: "New York", latitude: 40.71, longitude: -74.01 };
  return { ...f, precise: false };
}

const samePlace = (a: Place, b: Place) =>
  Math.abs(a.latitude - b.latitude) < 0.05 && Math.abs(a.longitude - b.longitude) < 0.05;

function locate(): Promise<Place> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("This browser can’t share a location."));
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({ name: "your location", latitude: pos.coords.latitude, longitude: pos.coords.longitude, precise: true }),
      (err) => reject(new Error(err.code === err.PERMISSION_DENIED ? "Location permission was declined." : "Couldn’t find your location.")),
      { maximumAge: 30 * 60 * 1000, timeout: 10000 },
    );
  });
}

export function ForecastProvider({ config, children }: { config: AppConfig | null; children: ReactNode }) {
  const [place, setPlace] = useState<Place>(() => readJson<Place>(PLACE_KEY) ?? fallbackPlace(config));
  const [forecast, setForecast] = useState<Forecast | null>(() => readJson<Forecast>(CACHE_KEY));
  const [status, setStatus] = useState<ForecastStatus>("loading");
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  // Once config arrives, swap an un-located default for the configured fallback.
  useEffect(() => {
    if (config && !place.precise && !readJson<Place>(PLACE_KEY)) setPlace(fallbackPlace(config));
  }, [config, place.precise]);

  const adoptPlace = useCallback((p: Place) => {
    writeJson(PLACE_KEY, p);
    setPlace((prev) => (samePlace(prev, p) && prev.precise === p.precise && prev.name === p.name ? prev : p));
  }, []);

  useEffect(() => {
    if (!config) return;
    const cached = readJson<Forecast>(CACHE_KEY);
    if (cached && cached.days.length > 14 && samePlace(cached.place, place) && cached.place.name === place.name && Date.now() - cached.fetchedAt < FRESH_MS) {
      setForecast(cached);
      setStatus("live");
      return;
    }
    const ctrl = new AbortController();
    fetchForecast(place, config, ctrl.signal)
      .then((f) => {
        writeJson(CACHE_KEY, f);
        setForecast(f);
        setStatus("live");
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        console.warn("Forecast unavailable:", e);
        setStatus(cached ? "stale" : "unavailable");
        if (cached) setForecast(cached);
      });
    return () => ctrl.abort();
  }, [config, place]);

  const locateMe = useCallback(() => {
    setLocating(true);
    setLocationError(null);
    locate()
      .then(adoptPlace)
      .catch((e: Error) => setLocationError(e.message))
      .finally(() => setLocating(false));
  }, [adoptPlace]);

  // Weather follows the browser's location; the browser asks for permission the first time. A city
  // the user picked by name stays.
  useEffect(() => {
    if (!place.chosen) locateMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<ForecastState>(() => {
    const byDate = new Map(forecast?.days.map((d) => [d.date, d]));
    return { forecast, status, day: (date) => byDate.get(date), locateMe, choosePlace: adoptPlace, locating, locationError };
  }, [forecast, status, locateMe, adoptPlace, locating, locationError]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useForecast(): ForecastState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useForecast outside ForecastProvider");
  return v;
}

/** "Updated 3 h ago" for an offline/stale forecast. */
export function forecastAge(f: Forecast): string {
  const mins = Math.round((Date.now() - f.fetchedAt) / 60000);
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
