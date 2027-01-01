import type { AppConfig } from "../data/types";
import { capitalize } from "../lib/dates";
import { Sheet } from "./Sheet";

export const times = (n: number) => (n === 1 ? "once a week" : n === 2 ? "twice a week" : n >= 7 ? "every day" : `${n} times a week`);

/** How often a piece may repeat in a week (config/wear_rules.yaml), and how that differs from laundry. */
export function WearLimits({ config, onClose }: { config: AppConfig; onClose: () => void }) {
  return (
    <Sheet title="How often to repeat" onClose={onClose}>
      <p className="small-body">Each piece is planned only so many times a week, so you don’t wear the same thing every day.</p>
      <dl className="limits">
        {Object.entries(config.wear_groups).map(([id, g]) => (
          <div key={id} className="row-between">
            <dt>{capitalize(id)}</dt>
            <dd className="muted">{capitalize(times(g.weekly_limit))}</dd>
          </div>
        ))}
      </dl>
      <ul className="small-body limits-notes">
        <li>The count is for each piece, and starts again every Monday.</li>
        <li>The weekly plan, Swap and Shuffle never go over these.</li>
        <li>You can. If a look you add yourself goes over, you're asked first, and the week shows a warning.</li>
        <li>Laundry is separate: a piece that needs a wash isn’t planned at all until you tap “I did laundry” in the Wardrobe.</li>
        <li>To move one piece to another group, open it in the Wardrobe and change how often it repeats.</li>
      </ul>
    </Sheet>
  );
}
