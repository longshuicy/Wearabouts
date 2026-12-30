import { Link } from "react-router-dom";
import { useBuild } from "../data/BuildProvider";

/** On the pages that show looks: a build is running, and what it will change here. */
export function BuildBanner({ page }: { page: "week" | "lookbook" }) {
  const { pending, held, locked, step } = useBuild();
  const job = pending?.job;
  if (job?.kind !== "looks" || !(locked || held)) return null;
  const batches = step ? step.of - 1 : 0; // the last step is the analysis
  const at = !step ? "" : step.now > batches ? ", writing your analysis" : `, batch ${step.now} of ${batches}`;
  const after = job.replace
    ? "When it finishes, your looks are replaced, except favourites, the ones you made and the ones on days you locked or picked."
    : "New looks are added when it finishes.";
  return (
    <section className="looks-panel build-banner row-between" role="status">
      <span className="row gap-12">
        {locked && <span className="spinner is-small" aria-hidden="true" />}
        <span className="stack-2">
          <strong className="small">{held ? `Building new looks is paused${at}` : `Building new looks${at}`}</strong>
          <span className="small muted">
            {after} {page === "week" ? "Days that aren't locked or picked may then change, so lock a look to keep it." : "Until then you can use these as usual."}
          </span>
        </span>
      </span>
      <Link className="text-btn nowrap" to="/wardrobe">See progress</Link>
    </section>
  );
}
