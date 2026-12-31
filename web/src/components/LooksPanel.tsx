import { useState } from "react";
import { Link } from "react-router-dom";
import { useAiConfirm, type AiJob } from "./AiConfirm";
import { useBuild } from "../data/BuildProvider";
import { isExtra } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import { api, type LooksPending } from "../lib/api";

// "Build new looks": by hand here, or by itself after an upload when one-stop is on in Settings. Shows what it would build, runs it in
// the background, and reloads the wardrobe when it's done.

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Matches the backend: one request per 8 pieces, 4 to 8 looks each (looks.py).
const maxNewLooks = (pieces: number) => Math.ceil(pieces / 8) * Math.max(4, Math.min(8, 2 * pieces));

/** `slim`: one line while there is nothing to follow. */
export function LooksPanel({ slim = false }: { slim?: boolean }) {
  const { data } = useWardrobe();
  const { pending: p, setPending: setP, error: loadError, active, held, locked, step: at } = useBuild();
  const [failed, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const confirmAi = useAiConfirm();
  const error = failed ?? loadError;
  const busy = active || held;

  async function start(title: string, action: string, job: AiJob, fn: () => Promise<LooksPending>, note?: string) {
    if (await confirmAi(title, action, [job], note)) await send(fn);
  }

  async function send(fn: () => Promise<LooksPending>) {
    setStarting(true);
    setError(null);
    try {
      setP(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  // Counted again on the click: favourites and planned days may have changed since.
  async function startOver(pieces: number) {
    let now: LooksPending;
    try {
      now = await api.looksPending();
    } catch (e) {
      return setError(e instanceof Error ? e.message : String(e));
    }
    const kept = now.looks - now.replaceable;
    await start(
      "Start over with new looks?",
      "Start over",
      { task: "looks", text: `Build up to ${maxNewLooks(pieces)} looks from all ${pieces} pieces (${Math.ceil(pieces / 8)} requests), then update your wardrobe analysis` },
      () => api.refreshLooks("replace"),
      `${plural(now.replaceable, "look")} will be replaced once the new ones are ready. ${
        kept ? `${plural(kept, "favourite, planned or handmade look")} ${kept === 1 ? "stays" : "stay"}. ` : ""
      }This can't be undone, but if the build fails, your looks stay as they are.`,
    );
  }

  if (!p) return error ? <p className="notice" role="alert">{error}</p> : null;

  // Looks are built around new or corrected pieces; accessories, bags and jewelry only join looks built for others.
  const accessories = new Set(data?.garments.filter((g) => isExtra(g)).map((g) => g.id));
  const fresh = p.new.filter((id) => !accessories.has(id)).length;
  const corrected = p.changed.filter((id) => !accessories.has(id)).length;
  const count = fresh + corrected;
  const todo = count > 0;
  const pieces = [fresh && plural(fresh, "new piece"), corrected && plural(corrected, "corrected piece")].filter(Boolean).join(" and ");
  const most = maxNewLooks(count);
  const all = data?.garments.filter((g) => g.status === "ready" && g.category && !isExtra(g)).length ?? 0;
  const last = at && at.now === at.of; // the analysis, after every batch
  const batches = at ? at.of - 1 : 0;
  const step = at && !last ? ` (batch ${at.now} of ${batches})` : "";
  const working =
    p.job?.kind === "analysis" || p.job?.progress === "analysis" || last ? `Updating your wardrobe analysis${step}…` : `Building new looks${step}…`;

  return (
    <section className={`looks-panel stack-8 ${slim ? "is-slim" : ""}`} aria-live="polite">
      <div className="row-between">
        <div className="stack-2">
          <strong className="small">New looks</strong>
          <span className="small muted">
            {held
              ? `Paused${step}. Your current looks stay as they are. A request already sent still finishes.`
              : active
              ? working
              : p.due
                ? "New looks will be built by themselves once your photos are done."
              : todo
                ? `Ready to build looks from ${pieces}. Your current looks stay unless they no longer work.`
                : `Every piece has been used to build looks.${p.analysis_stale ? " The notes in your wardrobe analysis are from before your latest changes." : ""}`}
          </span>
        </div>
        <div className="chips">
          {active && <button className="pill pill-sm" disabled={starting} onClick={() => void send(() => api.controlLooks("pause"))}>Pause</button>}
          {held && (
            <button className="pill pill-sm pill-dark" disabled={!p.model || starting} onClick={() =>
                start(
                  "Continue building?",
                  "Continue",
                  { task: "looks", text: at && !last ? `The remaining ${plural(at.of - at.now, "batch", "batches")}, then your wardrobe analysis` : "Finish the wardrobe analysis" },
                  () => api.controlLooks("resume"),
                  "Finished requests are reused, unless you changed pieces, favourites or planned days meanwhile.",
                )
              }>
              Continue
            </button>
          )}
          {busy && <button className="pill pill-sm" disabled={starting} onClick={() => void send(() => api.controlLooks("stop"))}>Stop</button>}
          {!busy && !todo && p.analysis_stale && (
            <button className="pill pill-sm" disabled={!p.model || starting} onClick={() =>
                start("Update your wardrobe analysis?", "Update analysis", { task: "looks", text: "Rewrite the wardrobe analysis (several requests)" }, api.refreshAnalysis)
              }>
              Update analysis
            </button>
          )}
          {!busy && !todo && all > 0 && (
            <button className="pill pill-sm" disabled={!p.model || starting} onClick={() =>
                start(
                  "Build looks from everything?",
                  "Build looks",
                  { task: "looks", text: `Build up to ${maxNewLooks(all)} more looks from all ${all} pieces (${Math.ceil(all / 8)} requests), then update your wardrobe analysis. Looks you have stay, unless they no longer work` },
                  () => api.refreshLooks("all"),
                )
              }>
              Build from everything
            </button>
          )}
          {!busy && all > 0 && p.looks > 0 && (
            <button className="pill pill-sm" disabled={!p.model || starting} onClick={() => void startOver(all)}>Start over…</button>
          )}
          {!busy && todo && <button
            className="pill pill-sm pill-dark"
            disabled={!p.model || starting}
            onClick={() =>
              start(
                "Build new looks?",
                "Build new looks",
                { task: "looks", text: `Build up to ${most} looks from ${pieces}, then update your wardrobe analysis (several requests)` },
                () => api.refreshLooks(),
              )
            }
          >
            Build new looks
          </button>}
        </div>
      </div>
      {busy && at && (
        <>
          <p className="small">
            {last ? "Every look is made. Now your wardrobe analysis is being updated." : <>This batch features: <span className="muted">{at.steps[at.now - 1]}</span></>}
          </p>
          <details className="build-steps">
            <summary className="small">{plural(batches, "batch", "batches")}, then the analysis</summary>
            <p className="small muted">Each batch makes up to 8 separate looks that feature these pieces, combined with anything else you own. The number of batches depends on how many pieces there are, 8 to a batch.</p>
            <ol className="small">
              {at.steps.map((text, i) => (
                <li key={i} className={i + 1 < at.now ? "is-done" : i + 1 === at.now ? "is-now" : ""} aria-current={i + 1 === at.now ? "step" : undefined}>
                  {text}{i + 1 < at.now && " ✓"}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
      {locked && <p className="small muted">Your pieces can't be edited or deleted until it finishes. Pause or stop it to change one.</p>}
      {!p.model && (
        <p className="small muted">
          Choose a looks model in <Link to="/settings">Settings</Link> to build new looks.
        </p>
      )}
      {!busy && !p.due && p.not_ready > 0 && todo && (
        <p className="small muted">{plural(p.not_ready, "piece")} still being processed. Wait for them to include them in this build.</p>
      )}
      {!busy && p.unlabelled > 0 && (
        <p className="small muted">{plural(p.unlabelled, "piece")} without a category can't be in looks yet.</p>
      )}
      {p.job?.status === "stopped" && <p className="small muted">The last build was stopped, so your looks didn't change.</p>}
      {p.job?.status === "failed" && (
        <details className="build-steps small">
          <summary>{/network error/i.test(p.job.error ?? "") ? "The last run couldn’t reach the AI service. Try again later." : "The last run didn’t work."} Details</summary>
          <p className="muted">{p.job.error}</p>
        </details>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
  );
}
