// Backend API. Paths are relative to the page, so it works behind Vite's proxy in dev and when
// the backend serves the built app itself.
import type { Garment, ImageSettings, Look, Outfit } from "../data/types";

export function apiUrl(path: string): string {
  return `${import.meta.env.BASE_URL}api/${path.replace(/^\//, "")}`;
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), init);
  } catch {
    throw new Error("Can't reach the backend. Is it running?");
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* not JSON */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Labels the user can correct; null hands a field back to the AI. */
export type LabelPatch = Partial<Record<keyof Garment, unknown>>;

export const api = {
  uploadPhotos(files: File[]) {
    const form = new FormData();
    files.forEach((f) => form.append("photos", f, f.name));
    return send<{ garments: Garment[] }>("garments", { method: "POST", body: form });
  },
  correct(id: string, body: { fields?: LabelPatch; image_settings?: ImageSettings; reviewed?: boolean }) {
    return send<Garment>(`garments/${encodeURIComponent(id)}`, json("PATCH", body));
  },
  replacePhoto(id: string, file: File) {
    const form = new FormData();
    form.append("photo", file, file.name);
    return send<Garment>(`garments/${encodeURIComponent(id)}/photo`, { method: "PUT", body: form });
  },
  pauseJobs() {
    return send<{ paused: number }>("jobs/pause", { method: "POST" });
  },
  resumeJobs() {
    return send<{ resumed: number }>("jobs/resume", { method: "POST" });
  },
  reprocess(id: string, stage: "image" | "label" | "enhance") {
    return send<Garment>(`garments/${encodeURIComponent(id)}/reprocess?stage=${stage}`, { method: "POST" });
  },
  remove(id: string) {
    return send<{ deleted: string; outfits_removed: string[] }>(`garments/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  garments() {
    return send<{ garments: Garment[]; enhance_stopped: EnhanceStopped | null; paused: boolean; progress: Progress | null }>("garments", { method: "GET" });
  },
  settings() {
    return send<AISettings>("settings", { method: "GET" });
  },
  /** the built-in instructions of each AI step */
  prompts() {
    return send<Record<RulesFor | "upright", string>>("prompts", { method: "GET" });
  },
  patchSettings(patch: Partial<AIChoices>) {
    return send<AISettings>("settings", json("PATCH", patch));
  },
  saveProvider(name: string, body: { api_key?: string; base_url?: string }) {
    return send<AISettings>(`providers/${name}`, json("PUT", body));
  },
  removeProvider(name: string) {
    return send<AISettings>(`providers/${name}`, { method: "DELETE" });
  },
  models(name: string, task?: string) {
    return send<{ models: string[] }>(`providers/${name}/models${task ? `?task=${task}` : ""}`, { method: "GET" });
  },
  /** what is odd about these pieces and which others go with them; saves nothing */
  checkLook(body: { garments: string[]; occasions: string[]; replace: string | null }) {
    return send<LookCheck>("outfits/check", json("POST", body));
  },
  createLook(body: HandmadeLook) {
    return send<Outfit>("outfits", json("POST", body));
  },
  changeLook(id: string, body: HandmadeLook) {
    return send<Outfit>(`outfits/${encodeURIComponent(id)}`, json("PUT", body));
  },
  removeLook(id: string) {
    return send<{ deleted: string }>(`outfits/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  looksPending() {
    return send<LooksPending>("looks/pending", { method: "GET" });
  },
  /** new: around new pieces · all: around every piece · replace: every piece, in place of the old looks */
  refreshLooks(mode: "new" | "all" | "replace" = "new") {
    return send<LooksPending>(`outfits/generate${{ new: "", all: "?full=true", replace: "?replace=true" }[mode]}`, { method: "POST" });
  },
  /** the running build; a request already sent still finishes */
  controlLooks(action: "pause" | "resume" | "stop") {
    return send<LooksPending>(`looks/${action}`, { method: "POST" });
  },
  refreshAnalysis() {
    return send<LooksPending>("analysis/refresh", { method: "POST" });
  },
  dismissEnhanceStopped() {
    return send<{ dismissed: boolean }>("enhancement/notice", { method: "DELETE" });
  },
  backfill(dryRun: boolean) {
    return send<Backfill>(`enhancement/backfill?dry_run=${dryRun}`, { method: "POST" });
  },
};

export interface HandmadeLook {
  name: string;
  garments: string[];
  occasions: string[];
  note: string;
  based_on: string | null;
  /** delete the look it was edited from */
  replace_original?: boolean;
}

export interface LookCheck {
  problems: string[];
  complete: boolean;
  temp_c: [number, number] | null;
  /** occasions the pieces suggest */
  occasions: string[];
  /** every other piece, best first, with what would be odd about it */
  matches: { id: string; problems: string[] }[];
}

type Step = { id: string; kind: "process" | "label" | "enhance" };
/** how far the current batch is, in pieces */
export interface Progress {
  total: number;
  done: number;
  now: Step[];
  next: Step | null;
}

/** enhancement gave up (out of credit, a limit, a rejected key) */
export interface EnhanceStopped {
  reason: string;
  /** pieces without an enhanced picture */
  left: number;
}

export interface LooksPending {
  new: string[];
  changed: string[];
  affected_looks: number;
  /** looks in the lookbook, and how many starting over would replace */
  looks: number;
  replaceable: number;
  not_ready: number;
  /** one-stop is on: a build starts by itself once the new photos are done */
  due: boolean;
  unlabelled: number;
  model: boolean;
  analysis_stale: boolean;
  refreshed_at: string | null;
  job: {
    id: number;
    kind: "looks" | "analysis";
    status: "queued" | "running" | "held" | "done" | "failed" | "stopped";
    error: string | null;
    /** "steps done/all steps", then "analysis" */
    progress: string | null;
    /** the piece ids each step builds around; the analysis comes after them */
    plan: string[][] | null;
    /** starting over: the old looks are replaced */
    replace: boolean;
    finished_at: string | null;
  } | null;
}

export type RulesFor = "persona" | "labelling" | "looks" | "analysis" | "enhance";
export type Task = "labelling" | "looks" | "enhance";
export interface ModelPick {
  provider: string;
  model: string;
}
export interface EnhanceChoice {
  enabled: boolean;
  /** enhance new photos without being asked; off by default */
  auto: boolean;
  provider: string | null;
  model: string | null;
  quality: "low" | "medium" | "high";
  look: Look[];
}
export interface AIChoices {
  labelling: ModelPick | null;
  looks: ModelPick | null;
  enhance: Partial<EnhanceChoice>;
  /** new photos go all the way to new looks */
  one_stop: boolean;
  /** your own rules, added to what each AI step is told */
  rules: Partial<Record<RulesFor, string>>;
}
export interface Provider {
  name: string;
  label: string;
  tasks: Task[];
  defaults: Partial<Record<Task, string>>;
  needs_url: boolean;
  /** runs on this computer: free, and needs no key */
  local: boolean;
  pricing: string | null;
  /** where to get a key, and what to know about it */
  keys?: string | null;
  key_note?: string | null;
  base_url: string | null;
  has_key: boolean;
  key_hint: string | null;
  /** saved, but it can't be decrypted any more: it has to be entered again */
  key_unreadable: boolean;
  ready: boolean;
  tested_at: string | null;
}
export interface AISettings {
  providers: Provider[];
  ai: { labelling: ModelPick | null; looks: ModelPick | null; enhance: EnhanceChoice; one_stop: boolean; rules: Record<RulesFor, string> };
  qualities: string[];
  /** USD per enhanced image, by model; models without a known price are missing */
  image_prices: Record<string, number>;
  /** paid enhancement requests so far; estimated: priced per picture instead of by tokens used */
  enhance_spending: { requests: number; cost: number; estimated: number; unpriced: number };
}
export interface Backfill {
  count: number;
  queued: number;
  provider: string;
  model: string;
  quality: string;
  pricing: string | null;
}
