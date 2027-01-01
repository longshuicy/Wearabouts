// What the user decides. Saved to the backend (PUT /api/planner) so every device sees the same
// plan, and kept in this browser's localStorage under "wearabouts:state" as an offline copy.
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import type { RemotePlanner } from "../data/WardrobeProvider";
import type { AppConfig, LaundryRules, WashLog } from "../data/types";
import { apiUrl } from "../lib/api";
import { readJson, writeJson } from "../lib/storage";
import { isWeekend, type Weekday } from "../lib/dates";
import type { Units } from "../lib/units";

const KEY = "wearabouts:state";

export interface UserState {
  version: 2;
  /** date → outfit the user locked; the planner won't move it */
  locks: Record<string, string>;
  /** date → outfit the user picked (swap, day view, "add to day") but didn't lock */
  picks: Record<string, string>;
  /** dates that need no outfit. What was locked or picked there is kept, for when the day is planned again */
  skipped: string[];
  /** special date → the look chosen there before it was special, which comes back when the date is removed */
  setAside: Record<string, { outfit: string; locked: boolean }>;
  /** weekday → occasion id; null = use config default */
  routine: Partial<Record<Weekday, string>> | null;
  /** one-off occasion for a date */
  special: Record<string, string>;
  favourites: string[];
  /** varies the plan of weeks that were never shuffled */
  seed: number;
  /** Monday → a number that Shuffle bumps, so shuffling one week leaves the other alone */
  seeds: Record<string, number>;
  /** null = config preference */
  units: Units | null;
  /** plan Saturday and Sunday too; off = weekdays only */
  weekend: boolean;
  /** the laundry rules the user changed; the rest are the defaults */
  laundry: LaundryRules;
  /** washes, and planned pieces that weren't worn */
  wash: WashLog;
}

const EMPTY: UserState = { version: 2, locks: {}, picks: {}, skipped: [], setAside: {}, routine: null, special: {}, favourites: [], seed: 0, seeds: {}, units: null, weekend: false, laundry: {}, wash: { washed: {}, unworn: {} } };

/** What putting a piece in the hamper can change, kept to undo it. */
export type BeforeHamper = Pick<UserState, "wash" | "locks" | "picks" | "setAside">;

type Action =
  | { type: "pick"; date: string; outfit: string }
  | { type: "lock"; date: string; outfit: string }
  | { type: "unlock"; date: string }
  | { type: "skip"; date: string }
  | { type: "unskip"; date: string }
  | { type: "shuffle"; week: string; dates: string[] }
  | { type: "setRoutine"; routine: Partial<Record<Weekday, string>> }
  | { type: "special"; date: string; occasion: string | null }
  | { type: "favourite"; outfit: string }
  | { type: "replaceLook"; outfit: string; by: string }
  | { type: "forget"; outfit: string }
  | { type: "units"; units: Units }
  | { type: "weekend"; on: boolean }
  | { type: "laundry"; rules: LaundryRules | null }
  | { type: "wash"; wash: WashLog }
  | { type: "toHamper"; wash: WashLog; from: string; outfits: string[]; keep?: { date: string; outfit: string } }
  | { type: "restore"; before: BeforeHamper }
  | { type: "hydrate"; state: UserState };

const without = <T,>(rec: Record<string, T>, key: string) => {
  const next = { ...rec };
  delete next[key];
  return next;
};

/** Choosing something for a skipped day plans it again. */
const unskip = (s: UserState, date: string) => s.skipped.filter((d) => d !== date);

/** Choosing something for a Saturday or Sunday brings the weekend into the plan, so it isn't hidden. */
const withDay = (s: UserState, date: string) => s.weekend || isWeekend(date);

function reducer(s: UserState, a: Action): UserState {
  switch (a.type) {
    case "pick":
      return { ...s, picks: { ...s.picks, [a.date]: a.outfit }, locks: without(s.locks, a.date), skipped: unskip(s, a.date), weekend: withDay(s, a.date) };
    case "lock":
      return { ...s, locks: { ...s.locks, [a.date]: a.outfit }, picks: without(s.picks, a.date), skipped: unskip(s, a.date), weekend: withDay(s, a.date) };
    case "unlock":
      return { ...s, locks: without(s.locks, a.date) };
    case "skip":
      return { ...s, skipped: [...unskip(s, a.date), a.date] };
    case "unskip":
      return { ...s, skipped: unskip(s, a.date) };
    case "shuffle": {
      const picks = { ...s.picks };
      a.dates.forEach((d) => delete picks[d]);
      return { ...s, picks, seeds: { ...s.seeds, [a.week]: (s.seeds[a.week] ?? s.seed) + 1 } };
    }
    case "setRoutine":
      return { ...s, routine: a.routine };
    case "special": {
      // A new occasion invalidates whatever was chosen for the old one. What was chosen before the day
      // became special is set aside, and comes back when it no longer is.
      const special = a.occasion ? { ...s.special, [a.date]: a.occasion } : without(s.special, a.date);
      const chosen = s.locks[a.date] ?? s.picks[a.date];
      const back = a.occasion ? undefined : s.setAside[a.date];
      const picks = without(s.picks, a.date);
      const locks = without(s.locks, a.date);
      if (back) (back.locked ? locks : picks)[a.date] = back.outfit;
      return {
        ...s, special, picks, locks,
        setAside: !a.occasion ? without(s.setAside, a.date)
          : chosen && !s.special[a.date] ? { ...s.setAside, [a.date]: { outfit: chosen, locked: !!s.locks[a.date] } } : s.setAside, skipped: unskip(s, a.date),
        weekend: a.occasion ? withDay(s, a.date) : s.weekend,
      };
    }
    case "favourite":
      return {
        ...s,
        favourites: s.favourites.includes(a.outfit) ? s.favourites.filter((f) => f !== a.outfit) : [...s.favourites, a.outfit],
      };
    case "replaceLook": { // the new look takes over the old one's days and favourite mark
      const swap = (o: string) => (o === a.outfit ? a.by : o);
      const all = (rec: Record<string, string>) => Object.fromEntries(Object.entries(rec).map(([d, o]) => [d, swap(o)]));
      const setAside = Object.fromEntries(Object.entries(s.setAside).map(([d, x]) => [d, { ...x, outfit: swap(x.outfit) }]));
      return { ...s, locks: all(s.locks), picks: all(s.picks), setAside, favourites: s.favourites.map(swap) };
    }
    case "forget": { // the look was deleted
      const rest = (rec: Record<string, string>) => Object.fromEntries(Object.entries(rec).filter(([, o]) => o !== a.outfit));
      const setAside = Object.fromEntries(Object.entries(s.setAside).filter(([, x]) => x.outfit !== a.outfit));
      return { ...s, locks: rest(s.locks), picks: rest(s.picks), setAside, favourites: s.favourites.filter((f) => f !== a.outfit) };
    }
    case "units":
      return { ...s, units: a.units };
    case "weekend":
      return { ...s, weekend: a.on };
    case "laundry": // null: back to the defaults
      return { ...s, laundry: a.rules ? { ...s.laundry, ...a.rules } : {} };
    case "wash":
      return { ...s, wash: a.wash };
    case "toHamper": { // looks with these pieces can't be worn: the days they were locked or picked for are planned again
      const gone = (d: string, o: string) => d >= a.from && a.outfits.includes(o);
      const rest = (rec: Record<string, string>) => Object.fromEntries(Object.entries(rec).filter(([d, o]) => !gone(d, o)));
      const setAside = Object.fromEntries(Object.entries(s.setAside).filter(([d, x]) => !gone(d, x.outfit)));
      const picks = rest(s.picks);
      if (a.keep) picks[a.keep.date] = a.keep.outfit; // today's look, already worn: not planned again
      return { ...s, wash: a.wash, locks: rest(s.locks), picks, setAside };
    }
    case "restore":
      return { ...s, ...a.before };
    case "hydrate":
      return a.state;
  }
}

/** A saved state from storage or the backend, or null if it isn't one we understand. */
function normalize(saved: unknown): UserState | null {
  const s = saved as Partial<UserState> | null;
  return s && typeof s === "object" && s.version === 2 ? { ...EMPTY, ...s } : null;
}

function load(): UserState {
  return normalize(readJson<UserState>(KEY)) ?? EMPTY;
}

const SAVE_DELAY_MS = 500;

/**
 * Keeps the backend's copy in step with `state`.
 * - Once the backend's state arrives it wins; if the backend has none yet, this browser's
 *   state is uploaded (the one-time move from localStorage).
 * - Changes are saved after a short pause, with the revision they were based on. If another
 *   device saved in between (409), that newer state is adopted.
 * - If the backend can't be reached, the app keeps working from localStorage and saves again
 *   on the next change.
 */
function usePlannerSync(state: UserState, dispatch: (a: Action) => void, remote: RemotePlanner | null | undefined) {
  const revision = useRef(0);
  const synced = useRef<string | null>(null); // JSON of the state the backend has
  const ready = useRef(false);

  useEffect(() => {
    if (!remote || ready.current) return;
    ready.current = true;
    revision.current = remote.revision;
    const server = normalize(remote.state);
    if (server) {
      synced.current = JSON.stringify(server);
      dispatch({ type: "hydrate", state: server });
    }
  }, [remote, dispatch]);

  useEffect(() => {
    if (!ready.current) return;
    const body = JSON.stringify(state);
    if (body === synced.current) return;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(apiUrl("planner"), {
          method: "PUT",
          headers: { "Content-Type": "application/json", "If-Match": String(revision.current) },
          body,
        });
        if (res.status !== 200 && res.status !== 409) return;
        const saved = (await res.json()) as RemotePlanner;
        revision.current = saved.revision;
        if (res.status === 200) {
          synced.current = body;
        } else {
          const server = normalize(saved.state) ?? EMPTY;
          synced.current = JSON.stringify(server);
          dispatch({ type: "hydrate", state: server });
        }
      } catch {
        /* offline: localStorage has it; the next change tries again */
      }
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [state, dispatch, remote]);
}

interface Store {
  state: UserState;
  dispatch: (a: Action) => void;
  routine: Record<Weekday, string>;
  units: Units;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({
  config,
  remote,
  children,
}: {
  config: AppConfig | null;
  /** planner state from the backend; null/undefined until the wardrobe has loaded */
  remote?: RemotePlanner | null;
  children: ReactNode;
}) {
  const [state, dispatch] = useReducer(reducer, undefined, load);
  useEffect(() => {
    writeJson(KEY, state);
  }, [state]);
  usePlannerSync(state, dispatch, remote);

  const value = useMemo<Store>(() => {
    const base = (config?.preferences.routine ?? {}) as Record<Weekday, string>;
    return {
      state,
      dispatch,
      routine: { ...base, ...(state.routine ?? {}) },
      units: state.units ?? config?.preferences.units ?? "celsius",
    };
  }, [state, config]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore outside StoreProvider");
  return v;
}
