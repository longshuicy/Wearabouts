import { useState } from "react";
import { Link } from "react-router-dom";
import { useWardrobe } from "../data/WardrobeProvider";
import { api } from "../lib/api";

/** One message when enhancement had to stop (such as out of credit), instead of one failure per piece. */
export function EnhanceStopped({ link = false }: { link?: boolean }) {
  const { data, reload } = useWardrobe();
  const [failed, setFailed] = useState(false);
  const stopped = data?.enhanceStopped;
  if (!stopped) return null;
  const n = stopped.left;
  async function dismiss() {
    setFailed(false);
    try {
      await api.dismissEnhanceStopped();
      await reload();
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="notice stack-8" role="alert">
      <span>
        <strong>Enhancement stopped: {stopped.reason}.</strong>
        {n > 0 && ` ${n} ${n === 1 ? "piece has" : "pieces have"} no enhanced picture yet and ${n === 1 ? "keeps its" : "keep their"} basic cut-out.`}
        {" "}Once that's sorted out, press “Enhance existing pieces…”{link ? " in Settings" : ""} to continue where it stopped.
      </span>
      <div className="row">
        {link && <Link className="pill pill-sm" to="/settings">Open Settings</Link>}
        <button className="pill pill-sm" onClick={() => void dismiss()}>Dismiss</button>
      </div>
      {failed && <span className="small">Couldn't dismiss it. Try again.</span>}
    </div>
  );
}
