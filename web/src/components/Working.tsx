import type { Garment } from "../data/types";

// Loading state drawn over a piece's picture while something is being done to it.

export function workingLabel(g: Garment): string | null {
  if (g.status === "processing") return g.image ? "Updating picture…" : "Removing background…";
  if (g.status === "labelling") return "Labelling…";
  if (g.enhance_status === "running") return "Enhancing…";
  if (g.enhance_status === "queued") return "Waiting to enhance…";
  return null;
}

export function Working({ label }: { label: string | null }) {
  if (!label) return null;
  return (
    <span className="working" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="working-label">{label}</span>
    </span>
  );
}
