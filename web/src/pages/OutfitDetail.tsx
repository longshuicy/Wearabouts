import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { BackIcon, HeartIcon } from "../components/Icons";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { LookView } from "../components/LookView";
import { times } from "../components/WearLimits";
import { useUnits } from "../components/WeatherLine";
import { useWardrobe } from "../data/WardrobeProvider";
import { capitalize, nextDays, parseKey, todayKey } from "../lib/dates";
import { deg } from "../lib/units";
import { listDays, occasionLabel, type WearConflict } from "../planner/planner";
import type { Garment } from "../data/types";
import { api } from "../lib/api";
import { useNeedsWash, useWearConflicts } from "../planner/usePlan";
import { useStore } from "../store/store";

// Outfit detail: composition, garments, note, substitutions, and what to do with it.
export default function OutfitDetail() {
  const { id } = useParams();
  const { data, reload } = useWardrobe();
  const units = useUnits();
  const { state, dispatch } = useStore();
  const navigate = useNavigate();
  const [picker, setPicker] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conflictsOn = useWearConflicts();
  const needsWash = useNeedsWash();
  // Waiting for a yes, because a piece needs a wash or would go over its weekly limit.
  const [asking, setAsking] = useState<{ conflicts: WearConflict[]; dirty: Garment[]; date: string; go: () => void } | null>(null);

  if (!data?.config) return <p className="page loading">Finding that look…</p>;
  const o = id ? data.outfitById.get(id) : undefined;
  if (!o)
    return (
      <div className="page">
        <p className="empty-box">That look isn’t in your lookbook any more. <Link to="/lookbook">Back to the Lookbook</Link></p>
      </div>
    );

  const fav = state.favourites.includes(o.id);
  const original = o.based_on ? data.outfitById.get(o.based_on) : undefined;
  const kicker = [
    o.handmade && "Made by you",
    o.facets.occasion?.[0] && occasionLabel(data.config, o.facets.occasion[0]),
    `${deg(o.temp_c[0], units)}–${deg(o.temp_c[1], units)}`,
    o.facets.effort?.[0] && capitalize(o.facets.effort[0].replace(/-/g, " ")),
  ].filter(Boolean).join(" · ");

  const similar = new URLSearchParams();
  (o.facets.occasion ?? []).slice(0, 1).forEach((v) => similar.append("f", `occasion:${v}`));
  (o.facets.temperature ?? []).forEach((v) => similar.append("f", `temperature:${v}`));

  const checked = (date: string, go: () => void) => {
    const conflicts = conflictsOn(date, o);
    const dirty = needsWash(date, o);
    if (conflicts.length || dirty.length) setAsking({ conflicts, dirty, date, go });
    else go();
  };
  const wearToday = () =>
    checked(todayKey(), () => {
      dispatch({ type: "pick", date: todayKey(), outfit: o.id });
      navigate(`/day/${todayKey()}`);
    });
  const addTo = (date: string) =>
    checked(date, () => {
      dispatch({ type: "lock", date, outfit: o.id });
      setPicker(false);
      setAdded(date);
    });

  const remove = async (ok: boolean) => {
    setDeleting(false);
    if (!ok) return;
    try {
      await api.removeLook(o.id);
    } catch (e) {
      return setError(e instanceof Error ? e.message : String(e));
    }
    dispatch({ type: "forget", outfit: o.id });
    navigate("/lookbook", { replace: true });
    await reload();
  };

  return (
    <div className="page outfit">
      <div className="row-between">
        <button className="back-link" onClick={() => (history.length > 1 ? navigate(-1) : navigate("/lookbook"))}>
          <BackIcon /> Back
        </button>
        <button className="icon-btn" aria-pressed={fav} aria-label={fav ? "Remove from favourites" : "Add to favourites"} onClick={() => dispatch({ type: "favourite", outfit: o.id })}>
          <HeartIcon filled={fav} />
        </button>
      </div>

      <LookView
        outfit={o}
        kicker={kicker}
        editTo={`/outfit/${o.id}/edit?`}
        below={original && <p className="small muted">Your version of <Link to={`/outfit/${original.id}`}>{original.name}</Link></p>}
      >
        <div className="stack-8">
          <button className="btn btn-primary btn-lg" onClick={wearToday}>Wear today</button>
          <div className="two-up">
            <button className="btn btn-outline" onClick={() => setPicker((p) => !p)} aria-expanded={picker}>
              {added ? `Added to ${parseKey(added).toLocaleDateString(undefined, { weekday: "long" })}` : "Add to a day"}
            </button>
            <Link className="btn btn-ghost-border" to={`/lookbook?${similar}`}>See similar</Link>
          </div>
          {picker && (
            <div className="day-picker" role="group" aria-label="Pick a day">
              {nextDays(todayKey(), 7).slice(1).map((d) => (
                <button key={d} className="day-pick" onClick={() => addTo(d)}>
                  <span className="tiny muted upper">{parseKey(d).toLocaleDateString(undefined, { weekday: "short" })}</span>
                  <span className="day-num">{parseKey(d).getDate()}</span>
                </button>
              ))}
            </div>
          )}
          {error && <p className="notice" role="alert">{error}</p>}
          <div className="row-between">
            {o.handmade && <Link className="text-link" to={`/outfit/${o.id}/edit`}>Edit name and occasions</Link>}
            <button className="text-btn danger" onClick={() => {
              setError(null);
              setDeleting(true);
            }}>Delete this look</button>
          </div>
        </div>
      </LookView>
      {deleting && (
        <ConfirmDialog title="Delete this look?" action="Delete" danger onAnswer={(ok) => void remove(ok)}>
          <p className="small"><strong>{o.name}</strong> will be deleted, and taken off any day it’s on. Your pieces stay. This can't be undone.{!o.handmade && " A later build may suggest something similar."}</p>
        </ConfirmDialog>
      )}
      {asking && (
        <ConfirmDialog
          title={asking.dirty.length ? "Not clean for that day" : "More often than usual"}
          action="Add it anyway"
          onAnswer={(ok) => {
            setAsking(null);
            if (ok) asking.go();
          }}
        >
          {asking.dirty.map((g) => <p key={g.id} className="small"><strong>{g.name}</strong> needs a wash first.</p>)}
          {asking.conflicts.map((c) => (
            <p key={c.garment.id} className="small">
              <strong>{c.garment.name}</strong> is already on {listDays(c.dates.filter((d) => d !== asking.date))} that week. You repeat it at most {times(c.limit)}.
            </p>
          ))}
        </ConfirmDialog>
      )}
    </div>
  );
}
