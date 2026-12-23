import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Analysis, AppConfig, Garment, Outfit } from "./types";
import { api, apiUrl, type EnhanceStopped, type Progress } from "../lib/api";

/** Planner state as the backend last saved it; `state` is null until anything was saved. */
export interface RemotePlanner {
  state: unknown | null;
  revision: number;
  updated_at: string | null;
}

interface WardrobeResponse {
  garments: Garment[];
  outfits: Outfit[];
  analysis: Analysis | null;
  config: AppConfig | null;
  planner: RemotePlanner;
  enhance_stopped?: EnhanceStopped | null;
  paused?: boolean;
  progress?: Progress | null;
}

export interface Wardrobe {
  garments: Garment[];
  outfits: Outfit[];
  analysis: Analysis | null;
  config: AppConfig | null;
  /** planner state from the backend, for the store to start from */
  planner: RemotePlanner | null;
  enhanceStopped: EnhanceStopped | null;
  /** every step is paused */
  paused: boolean;
  progress: Progress | null;
  garmentById: Map<string, Garment>;
  outfitById: Map<string, Outfit>;
}

interface State {
  data: Wardrobe | null;
  error: string | null;
}

interface Ctx extends State {
  /** fetch everything again (after adding, correcting or deleting pieces) */
  reload: () => Promise<void>;
  /** replace one garment in place with the backend's answer */
  updateGarment: (g: Garment) => void;
}

const Ctx = createContext<Ctx>({ data: null, error: null, reload: async () => {}, updateGarment: () => {} });

const BUSY = new Set(["processing", "labelling"]);
const ENHANCING = new Set(["queued", "running"]);
const POLL_MS = 2000;

function withGarments(w: Wardrobe, garments: Garment[]): Wardrobe {
  return { ...w, garments, garmentById: new Map(garments.map((x) => [x.id, x])) };
}

// Loads everything from the backend (GET /api/wardrobe), and keeps polling the garments while
// any of them is still being processed, labelled or enhanced.
export function WardrobeProvider({ children }: { children: (data: Wardrobe | null) => ReactNode }) {
  const [state, setState] = useState<State>({ data: null, error: null });

  const reload = useCallback(() => {
    return fetch(apiUrl("wardrobe"))
      .then((res) => {
        if (!res.ok) throw new Error(`backend answered ${res.status}`);
        return res.json() as Promise<WardrobeResponse>;
      })
      .then((w) => {
        const garments = w.garments ?? [];
        const outfits = w.outfits ?? [];
        setState({
          data: {
            garments,
            outfits,
            analysis: w.analysis ?? null,
            config: w.config ?? null,
            planner: w.planner ?? null,
            enhanceStopped: w.enhance_stopped ?? null,
            paused: w.paused ?? false,
            progress: w.progress ?? null,
            garmentById: new Map(garments.map((x) => [x.id, x])),
            outfitById: new Map(outfits.map((x) => [x.id, x])),
          },
          error: null,
        });
      })
      .catch((e) => setState((prev) => ({ data: prev.data, error: String(e) })));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const updateGarment = useCallback((g: Garment) => {
    setState((prev) => {
      if (!prev.data) return prev;
      const exists = prev.data.garmentById.has(g.id);
      const garments = exists ? prev.data.garments.map((x) => (x.id === g.id ? g : x)) : [...prev.data.garments, g];
      return { ...prev, data: withGarments(prev.data, garments) };
    });
  }, []);

  const busy = state.data?.garments.some((g) => BUSY.has(g.status ?? "") || ENHANCING.has(g.enhance_status ?? "")) ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => {
      api
        .garments()
        .then(({ garments, enhance_stopped, paused, progress }) =>
          setState((prev) => (prev.data ? { ...prev, data: { ...withGarments(prev.data, garments), enhanceStopped: enhance_stopped ?? null, paused: paused ?? false, progress: progress ?? null } } : prev)))
        .catch(() => {
          /* try again next tick */
        });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy]);

  return <Ctx.Provider value={{ ...state, reload, updateGarment }}>{children(state.data)}</Ctx.Provider>;
}

export function useWardrobe() {
  return useContext(Ctx);
}

/** Image URL for a garment, optionally the 480 px grid size. */
export function garmentImage(g: Garment, small = false): string | null {
  if (!g.image) return null;
  const path = small ? g.image.replace(/\.webp$/, ".480.webp") : g.image;
  return `${import.meta.env.BASE_URL}${path}`;
}
