import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { BackIcon, HeartIcon } from "../components/Icons";
import { LookView } from "../components/LookView";
import { useUnits } from "../components/WeatherLine";
import { useWardrobe } from "../data/WardrobeProvider";
import { capitalize, nextDays, parseKey, todayKey } from "../lib/dates";
import { deg } from "../lib/units";
import { occasionLabel } from "../planner/planner";
import { useStore } from "../store/store";

// Outfit detail: composition, garments, note, substitutions, and what to do with it.
export default function OutfitDetail() {
  const { id } = useParams();
  const { data } = useWardrobe();
  const units = useUnits();
  const { state, dispatch } = useStore();
  const navigate = useNavigate();
  const [picker, setPicker] = useState(false);
  const [added, setAdded] = useState<string | null>(null);

  if (!data?.config) return <p className="page loading">Finding that look…</p>;
  const o = id ? data.outfitById.get(id) : undefined;
  if (!o)
    return (
      <div className="page">
        <p className="empty-box">That look isn’t in your lookbook any more. <Link to="/lookbook">Back to the Lookbook</Link></p>
      </div>
    );

  const fav = state.favourites.includes(o.id);
  const kicker = [
    o.facets.occasion?.[0] && occasionLabel(data.config, o.facets.occasion[0]),
    `${deg(o.temp_c[0], units)}–${deg(o.temp_c[1], units)}`,
    o.facets.effort?.[0] && capitalize(o.facets.effort[0].replace(/-/g, " ")),
  ].filter(Boolean).join(" · ");

  const similar = new URLSearchParams();
  (o.facets.occasion ?? []).slice(0, 1).forEach((v) => similar.append("f", `occasion:${v}`));
  (o.facets.temperature ?? []).forEach((v) => similar.append("f", `temperature:${v}`));

  const wearToday = () => {
    dispatch({ type: "pick", date: todayKey(), outfit: o.id });
    navigate(`/day/${todayKey()}`);
  };
  const addTo = (date: string) => {
    dispatch({ type: "lock", date, outfit: o.id });
    setPicker(false);
    setAdded(date);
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

      <LookView outfit={o} kicker={kicker}>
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
        </div>
      </LookView>
    </div>
  );
}
