import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { api, type AISettings, type Task } from "../lib/api";
import { ConfirmDialog } from "./ConfirmDialog";

// Asks before anything that calls an AI provider: what will run, on which key, and what it
// should cost when the price is known. Jobs whose AI is off in Settings are left out, and
// nothing is asked when none are left.

export interface AiJob {
  task: Task;
  text: string; // e.g. "Enhance 2 images"
  automatic?: boolean; // happens by itself, so only listed when Settings has it on
  images?: number; // enhance only: how many paid images, for the estimate
}
interface Request {
  title: string;
  action: string;
  jobs: AiJob[];
  note?: string; // anything else to know before saying yes
  settings: AISettings | null; // null: Settings couldn't be read
}
type Ask = (title: string, action: string, jobs: AiJob[], note?: string) => Promise<boolean>;

const Ctx = createContext<Ask>(() => Promise.resolve(false));
export const useAiConfirm = () => useContext(Ctx);

function pickFor(s: AISettings, task: Task) {
  const pick = s.ai[task];
  if (!pick?.provider || !pick.model || (task === "enhance" && !s.ai.enhance.enabled)) return null;
  const provider = s.providers.find((p) => p.name === pick.provider);
  return provider?.ready ? { provider, model: pick.model } : null;
}

const dollars = (n: number) => (n < 0.01 ? "under $0.01" : `about $${n.toFixed(2)}`);

export function AiConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const asking = useRef(false);

  const ask = useCallback<Ask>(async (title, action, jobs, note) => {
    if (asking.current) return false; // a second click while the first is still being asked
    asking.current = true;
    try {
      const settings = await api.settings().catch(() => null);
      const on = settings ? jobs.filter((j) => pickFor(settings, j.task) && (!j.automatic || settings.ai.one_stop || (j.task === "enhance" && settings.ai.enhance.auto))) : jobs;
      if (!on.length) return true;
      return await new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setRequest({ title, action, jobs: on, note, settings });
      });
    } finally {
      asking.current = false;
    }
  }, []);

  const finish = (ok: boolean) => {
    setRequest(null);
    answer.current?.(ok);
    answer.current = null;
  };

  return (
    <Ctx.Provider value={ask}>
      {children}
      {request && <AiConfirmDialog request={request} onAnswer={finish} />}
    </Ctx.Provider>
  );
}

function AiConfirmDialog({ request, onAnswer }: { request: Request; onAnswer: (ok: boolean) => void }) {
  const { title, action, jobs, note, settings } = request;
  const rows = jobs.map((j) => {
    const pick = settings && pickFor(settings, j.task);
    const each = pick && j.images ? settings.image_prices[pick.model] : undefined;
    return { ...j, pick, cost: each && j.images ? each * j.images : null, free: !!pick?.provider.local };
  });
  const free = rows.every((r) => r.free);

  return (
    <ConfirmDialog title={title} action={action} onAnswer={onAnswer}>
      {note && <p className="small">{note}</p>}
      <p className="small">{free ? "This uses AI on your own computer. It is free, but may take a while." : "This uses AI and may cost money or credits."}</p>
      <ul className="confirm-jobs">
        {rows.map((r) => (
          <li key={r.text}>
            <div className="row-between">
              <strong className="small">{r.text}</strong>
              <span className="small confirm-cost">{r.free ? "Free" : r.cost !== null ? dollars(r.cost) : "Cost not known"}</span>
            </div>
            {r.pick && <span className="small muted">{r.pick.provider.label} · {r.pick.model}</span>}
          </li>
        ))}
      </ul>
      {!free && (
        <p className="small muted">
          {rows.some((r) => r.cost !== null) && "Costs are estimates from list prices. "}
          Your provider's account shows the exact charge.
        </p>
      )}
    </ConfirmDialog>
  );
}
