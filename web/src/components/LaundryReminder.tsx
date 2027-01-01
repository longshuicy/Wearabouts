import { Link } from "react-router-dom";
import { useWardrobe } from "../data/WardrobeProvider";
import type { AppConfig } from "../data/types";
import { todayKey } from "../lib/dates";
import { hamper, laundryOverdue, laundryRules, withWears } from "../lib/laundry";
import { useStore } from "../store/store";

/** The plan only uses clean clothes, so a wash that was never noted keeps them out. Asks after the longest wait,
 * and never takes a wash for granted. */
export function LaundryReminder({ config, worn }: { config: AppConfig; worn: [string, string[]][] }) {
  const { data } = useWardrobe();
  const { state, dispatch } = useStore();
  if (!data) return null;
  const { longest } = laundryRules(state.laundry);
  const now = hamper(worn, data.garmentById, withWears(config, state.laundry), state.wash);
  if (!laundryOverdue(now, state.wash, longest, todayKey())) return null;
  return (
    <div className="notice row-between wrap" role="status">
      <span className="small">Some clothes have been in the hamper for {longest} days or more. Did you wash them? Until you say so, they stay out of your plan.</span>
      <span className="row gap-12">
        <Link className="text-link" to="/wardrobe?tab=laundry">Open laundry</Link>
        <button className="text-btn" onClick={() => dispatch({ type: "wash", wash: { ...state.wash, asked: todayKey() } })}>Not yet</button>
      </span>
    </div>
  );
}
