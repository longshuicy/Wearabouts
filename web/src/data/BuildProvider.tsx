import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, type LooksPending } from "../lib/api";
import { useWardrobe } from "./WardrobeProvider";

// The looks build, followed in one place: the Wardrobe page runs it, Week and Lookbook show how far
// it is, and pieces are locked meanwhile. Reloads the wardrobe when a build ends.

const POLL_MS = 2000;

export interface BuildStep {
  /** the step being worked on, from 1 */
  now: number;
  of: number;
  /** what each step does: the names of the pieces it builds around; the last one is the analysis */
  steps: string[];
}

interface Ctx {
  pending: LooksPending | null;
  setPending: (p: LooksPending) => void;
  error: string | null;
  /** waiting or running */
  active: boolean;
  held: boolean;
  /** pieces can't be changed: looks are being built from them */
  locked: boolean;
  /** null when the number of steps isn't known (yet) */
  step: BuildStep | null;
}

const BuildCtx = createContext<Ctx | null>(null);

export function BuildProvider({ children }: { children: ReactNode }) {
  const { data, reload } = useWardrobe();
  const [pending, setPending] = useState<LooksPending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastJob = useRef<string | null>(null);

  const load = useCallback(() => {
    api.looksPending().then((p) => {
      setPending(p);
      setError(null);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Re-read whenever the wardrobe changes (uploads, corrections, deletes), and on coming back to
  // the tab, since a build may have been started elsewhere.
  useEffect(load, [load, data]);
  useEffect(() => {
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  const job = pending?.job ?? null;
  const active = job?.status === "queued" || job?.status === "running";
  const held = job?.status === "held";
  const polling = active || !!pending?.due;
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [polling, load]);

  // A build just finished: bring in the new looks and analysis.
  useEffect(() => {
    const key = job ? `${job.id}:${job.status}` : null;
    if (lastJob.current && key !== lastJob.current && job && !active && !held) void reload();
    lastJob.current = key;
  }, [job, active, held, reload]);

  let step: BuildStep | null = null;
  if (job?.kind === "looks" && job.plan) {
    const steps = [...job.plan.map((ids) => ids.map((id) => data?.garmentById.get(id)?.name ?? id).join(", ")), "Update your wardrobe analysis"];
    const done = job.progress === "analysis" ? steps.length - 1 : Number((job.progress ?? "0").split("/")[0]) || 0;
    step = { now: Math.min(done + 1, steps.length), of: steps.length, steps };
  }

  return (
    <BuildCtx.Provider value={{ pending, setPending, error, active, held, locked: active && job?.kind === "looks", step }}>
      {children}
    </BuildCtx.Provider>
  );
}

export function useBuild(): Ctx {
  const v = useContext(BuildCtx);
  if (!v) throw new Error("useBuild outside BuildProvider");
  return v;
}
