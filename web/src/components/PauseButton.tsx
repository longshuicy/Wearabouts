import { useState } from "react";
import { useAiConfirm, type AiJob } from "./AiConfirm";
import { useWardrobe } from "../data/WardrobeProvider";
import { api } from "../lib/api";

const DOING = { process: "Cutting out", label: "Labelling", enhance: "Enhancing" };
const STEP = { process: "cut-out", label: "labels", enhance: "enhancement" };
const pieces = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;

/** One button for the whole line: background removal, labelling and enhancement. */
export function PauseButton() {
  const { data, reload } = useWardrobe();
  const confirmAi = useAiConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data) return null;
  const { garments, paused, progress } = data;
  const count = (test: (g: (typeof garments)[number]) => boolean) => garments.filter(test).length;
  const photos = count((g) => g.status === "processing");
  const labels = count((g) => g.status === "labelling");
  const enhancing = count((g) => g.enhance_status === "queued" || g.enhance_status === "running");
  const photosHeld = count((g) => g.status === "paused");
  const enhanceHeld = count((g) => g.enhance_status === "paused");
  const active = photos + labels + enhancing;
  if (!paused && active < 2 && (progress?.total ?? 0) < 2) return null; // nothing waiting behind the current piece

  const shown = progress && progress.total > 1 ? progress : null;
  const name = (id: string) => data.garmentById.get(id)?.name ?? "a piece";
  const parts = [
    photos && `${photos} to cut out`,
    labels && `${labels} to label`,
    photosHeld && `${photosHeld} to process`,
    enhancing + enhanceHeld && `${enhancing + enhanceHeld} to enhance`,
  ].filter(Boolean).join(", ");
  const now = progress?.now.map((s) => `${DOING[s.kind]} ${name(s.id)}`).join(" · ");
  const next = progress?.next && `${name(progress.next.id)} (${STEP[progress.next.kind]})`;

  async function toggle() {
    setError(null);
    if (paused) {
      const jobs: AiJob[] = [
        ...(photosHeld ? [
          { task: "labelling", text: `Label ${pieces(photosHeld)}` },
          { task: "enhance", text: `Enhance ${pieces(photosHeld)} after labelling`, images: photosHeld, automatic: true },
          { task: "looks", text: "Build new looks from all your new pieces, then update the analysis (several requests)", automatic: true },
        ] satisfies AiJob[] : []),
        ...(enhanceHeld ? [{ task: "enhance", text: `Enhance ${pieces(enhanceHeld)}`, images: enhanceHeld } satisfies AiJob] : []),
      ];
      if (jobs.length && !(await confirmAi("Continue?", "Continue", jobs))) return;
    }
    setBusy(true);
    try {
      await (paused ? api.resumeJobs() : api.pauseJobs());
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-6">
      <div className="progress-box stack-8">
        <div className="row-between">
          <strong className="small" role="status">
            {paused ? "Paused" : "Working"}{shown && `: ${shown.done} of ${shown.total} pieces done`}
          </strong>
          <button className={`pill pill-sm ${paused ? "pill-dark" : ""}`} disabled={busy} onClick={() => void toggle()}>{paused ? "Continue" : "Pause"}</button>
        </div>
        {shown && <progress className="progress-bar" value={shown.done} max={shown.total} aria-label="Pieces done" />}
        <span className="small muted">
          {now && `${paused ? "Finishing: " : ""}${now}. `}
          {next && (paused ? `Stopped before ${next}. ` : `Next: ${next}. `)}
          {parts && `Left: ${parts}.`}
          {paused && !parts && !now && "New photos will wait until you continue."}
        </span>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
    </div>
  );
}
