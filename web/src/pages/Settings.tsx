import { useEffect, useState, type ReactNode } from "react";
import { useAiConfirm } from "../components/AiConfirm";
import { PauseButton } from "../components/PauseButton";
import { LookOptions } from "../components/LookOptions";
import { EnhanceStopped } from "../components/EnhanceStopped";
import { useWardrobe } from "../data/WardrobeProvider";
import { api, type AISettings, type ModelPick, type Provider, type RulesFor, type Task } from "../lib/api";

// Settings: your own AI keys, which model does which job, and optional AI enhancement.
// Keys go to the backend once, are checked against the provider, and are stored encrypted;
// this page only ever sees their last four characters.

const TASKS: { id: "labelling" | "looks"; title: string; text: string }[] = [
  { id: "labelling", title: "Labelling", text: "Reads each new photo and fills in its labels. Needs a model that can see images." },
  { id: "looks", title: "Looks & analysis", text: "Composes looks and writes the wardrobe analysis." },
];

function useModels(provider: string | null | undefined, task?: Task) {
  const [loaded, setLoaded] = useState<{ provider: string; models: string[] } | null>(null);
  useEffect(() => {
    if (!provider) return;
    let live = true;
    const done = (models: string[]) => live && setLoaded({ provider, models });
    api.models(provider, task).then((r) => done(r.models), () => done([]));
    return () => {
      live = false;
    };
  }, [provider, task]);
  return loaded && loaded.provider === provider ? loaded.models : []; // never another provider's list
}

const OTHER = "__other__";

/** A menu of the provider's models, with "Other…" for typing one. Just a text box when there is no list. */
function ModelPicker({ models, value, disabled, onChange }: {
  models: string[];
  value: string;
  disabled: boolean;
  onChange: (model: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const menu = models.length > 0;
  return (
    <>
      {menu && (
        <select
          className="model-select"
          aria-label="Model"
          value={typing ? OTHER : value}
          disabled={disabled}
          onChange={(e) => {
            const other = e.target.value === OTHER;
            setTyping(other);
            if (!other) onChange(e.target.value);
          }}
        >
          {!value && <option value="">Choose a model</option>}
          {value && !models.includes(value) && <option value={value}>{value}</option>}
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
          <option value={OTHER}>Other…</option>
        </select>
      )}
      {(!menu || typing) && (
        <input className="field" aria-label="Model name" placeholder="Model" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}
    </>
  );
}

export default function Settings() {
  const [s, setS] = useState<AISettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorAt, setErrorAt] = useState<string | null>(null);
  const [prompts, setPrompts] = useState<Prompts | null>(null);

  useEffect(() => {
    api.settings().then(setS, (e) => setError(String(e.message ?? e)));
  }, []);
  const look = s?.ai.enhance.look.join();
  useEffect(() => {
    api.prompts().then(setPrompts, () => undefined); // the enhancement text follows the chosen look
  }, [look]);

  async function run(what: string, fn: () => Promise<AISettings>) {
    setBusy(what);
    setError(null);
    try {
      setS(await fn());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setErrorAt(what);
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!s) return <p className="page loading">{error ? `Can't open settings: ${error}` : "Opening settings…"}</p>;
  const ready = s.providers.filter((p) => p.ready);
  const told = { s, prompts, busy: busy !== null, run, errorAt, error };

  return (
    <div className="page settings stack-16">
      <header className="stack-6">
        <span className="eyebrow">Settings</span>
        <h1 className="serif page-title">AI &amp; keys</h1>
        <p className="muted small">
          Use your own keys and pick the model for each job. Keys are checked with the provider, then stored encrypted on
          this computer; they never come back to the page.
        </p>
      </header>
      {error && !errorAt && <p className="notice" role="alert">{error}</p>}

      <section className="stack-12">
        <h2 className="serif section-title">Your keys</h2>
        <div className="settings-list">
          {s.providers.map((p) => (
            <ProviderRow key={p.name} p={p} busy={busy} run={run} error={errorAt === `key-${p.name}` ? error : null} />
          ))}
        </div>
      </section>

      <section className="stack-12">
        <h2 className="serif section-title">Who does what</h2>
        <p className="small muted">
          Your rules are added to the built-in instructions and win over their style advice. They count from the next
          time that step runs; nothing is redone by itself. A few pairings are always left out: leggings outside workouts, gym
          clothes with dressy shoes, puffer vests with dresses, and cardigans over wide sleeves.
        </p>
        {ready.length === 0 && <p className="small muted">Add a key above first.</p>}
        <div className="settings-list">
          {TASKS.map((t) => (
            <TaskRow
              key={t.id}
              title={t.title}
              text={t.text}
              current={s.ai[t.id]}
              providers={ready.filter((p) => p.tasks.includes(t.id))}
              task={t.id}
              disabled={busy !== null}
              onChange={(pick) => run(t.id, () => api.patchSettings({ [t.id]: pick }))}
              error={errorAt === t.id ? error : null}
            >
              {t.id === "labelling" ? (
                <Instructions {...told} id="labelling" title="Your rules for labelling" example="e.g. Call my fleece-lined leggings warm. Treat cropped cardigans as tops." />
              ) : (
                <>
                  <Instructions {...told} id="persona" title="Your stylist" example="e.g. You are a minimalist, elegant stylist with Scandinavian taste. You love long lines, soft neutrals and one good accessory." />
                  <Instructions {...told} id="looks" title="Your rules for building looks" example="e.g. I like a trench over dresses. No sweatpants on work days. Never mix navy and black." />
                  <Instructions {...told} id="analysis" title="Your rules for the wardrobe analysis" example="e.g. Don't suggest heels. Only suggest what I really need." />
                </>
              )}
            </TaskRow>
          ))}
        </div>
      </section>

      <EnhanceSection s={s} busy={busy} run={run} error={errorAt === "enhance" ? error : null}>
        <Instructions {...told} id="enhance" title="Your rules for enhancement" example="e.g. Always lay both sleeves evenly at the sides. Keep raw hems frayed." />
      </EnhanceSection>

      <section className="stack-12">
        <div className="row-between">
          <h2 className="serif section-title">One-stop upload</h2>
          <span className={`small ${s.ai.one_stop ? "" : "muted"}`}>{s.ai.one_stop ? "On" : "Off"}</span>
        </div>
        <p className="small muted">
          Add photos and get new looks, with nothing to press in between: the background is removed, then each piece is
          labelled{s.ai.enhance.enabled ? ", enhanced (paid)" : ""} and, once all of them are done, new looks are built.
          You see the steps and any known cost before each upload.
          {!s.ai.enhance.enabled && " Enhancement is off above, so it's skipped."}
        </p>
        <div className="row">
          <button
            className={`pill pill-sm ${s.ai.one_stop ? "" : "pill-dark"}`}
            disabled={busy !== null || (!s.ai.one_stop && !(s.ai.labelling && s.ai.looks))}
            onClick={() => void run("one-stop", () => api.patchSettings({ one_stop: !s.ai.one_stop }))}
          >
            {s.ai.one_stop ? "Turn off" : "Turn on"}
          </button>
          {!s.ai.one_stop && !(s.ai.labelling && s.ai.looks) && <span className="small muted">Choose a model for labelling and for looks first.</span>}
        </div>
        {errorAt === "one-stop" && error && <p className="notice" role="alert">{error}</p>}
      </section>
    </div>
  );
}

type Prompts = Awaited<ReturnType<typeof api.prompts>>;

/** What one AI step is told: the built-in instructions to read, and your own rules to add. */
function Instructions({ id, title, example, s, prompts, busy, run, errorAt, error }: {
  id: RulesFor;
  title: string;
  example: string;
  s: AISettings;
  prompts: Prompts | null;
  busy: boolean;
  run: Run;
  errorAt: string | null;
  error: string | null;
}) {
  const saved = s.ai.rules[id] ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? saved;
  async function save() {
    if (await run(`rules-${id}`, () => api.patchSettings({ rules: { [id]: text } }))) setDraft(null);
  }
  return (
    <div className="stack-6 instructions">
      <label className="stack-6">
        <span className="small">{title}</span>
        <textarea className="field rules-field" rows={2} maxLength={2000} placeholder={example} value={text} disabled={busy} onChange={(e) => setDraft(e.target.value)} onBlur={() => text.trim() !== saved && void save()} />
      </label>
      {text.trim() !== saved ? (
        <div className="row">
          <button className="pill pill-dark pill-sm" disabled={busy} onClick={() => void save()}>{id === "persona" ? "Save stylist" : "Save rules"}</button>
        </div>
      ) : saved && <span className="small muted">Saved. The AI gets this every time.</span>}
      {errorAt === `rules-${id}` && error && <p className="notice" role="alert">{error}</p>}
      <Builtin title={id === "persona" ? "See the built-in stylist" : "See the built-in instructions"} text={prompts?.[id]} />
      {id === "labelling" && <Builtin title="See the instructions for turning photos upright" text={prompts?.upright} />}
    </div>
  );
}

function Builtin({ title, text }: { title: string; text: string | undefined }) {
  return (
    <details className="builtin">
      <summary className="small">{title}</summary>
      <pre tabIndex={0}>{text ?? "Couldn't load them. Refresh the page to try again."}</pre>
    </details>
  );
}

type Run = (what: string, fn: () => Promise<AISettings>) => Promise<boolean>;

function ProviderRow({ p, busy, run, error }: { p: Provider; busy: string | null; run: Run; error: string | null }) {
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(p.needs_url ? p.base_url ?? "" : "");
  const [open, setOpen] = useState(false);
  const mine = busy === `key-${p.name}`;
  const status = p.needs_url
    ? p.ready ? `${p.base_url}${p.has_key ? ` · key ••••${p.key_hint ?? ""}` : ""}` : "Not set up"
    : p.has_key ? `Key ••••${p.key_hint ?? ""}${p.tested_at ? " · checked" : ""}` : "No key";

  async function save() {
    const body: { api_key?: string; base_url?: string } = {};
    if (key.trim()) body.api_key = key;
    if (p.needs_url) body.base_url = url;
    if (await run(`key-${p.name}`, () => api.saveProvider(p.name, body))) {
      setKey("");
      setOpen(false);
    }
  }

  return (
    <div className="settings-row">
      <div className="row-between">
        <div className="stack-2">
          <strong className="small">{p.label}</strong>
          <span className={`small ${p.ready ? "" : "muted"}`}>{status}</span>
        </div>
        <div className="row">
          {p.ready && !open && (
            <button className="text-btn danger" disabled={busy !== null} onClick={() => run(`key-${p.name}`, () => api.removeProvider(p.name))}>
              Remove
            </button>
          )}
          {!open && (
            <button className="pill pill-sm" disabled={busy !== null} onClick={() => setOpen(true)}>
              {p.ready ? "Change" : "Add"}
            </button>
          )}
        </div>
      </div>
      {open && (
        <form
          className="stack-8 settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {p.needs_url && (
            <input className="field" placeholder="Base URL, e.g. http://localhost:11434/v1" value={url} onChange={(e) => setUrl(e.target.value)} />
          )}
          <input
            className="field"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={p.needs_url ? "API key (if it needs one)" : "Paste your API key"}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <div className="row">
            <button className="pill pill-dark pill-sm" type="submit" disabled={busy !== null || (!key.trim() && !(p.needs_url && url.trim()))}>
              {mine ? "Checking…" : "Check & save"}
            </button>
            <button className="text-btn" type="button" onClick={() => setOpen(false)} disabled={mine}>Cancel</button>
            {p.pricing && <a className="small muted" href={p.pricing} target="_blank" rel="noreferrer">Pricing</a>}
          </div>
        </form>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </div>
  );
}

function TaskRow({
  title, text, current, providers, task, disabled, onChange, error, children,
}: {
  title: string;
  text: string;
  current: ModelPick | null;
  providers: Provider[];
  task: Task;
  disabled: boolean;
  onChange: (pick: ModelPick | null) => void;
  error: string | null;
  children: ReactNode;
}) {
  const [provider, setProvider] = useState(current?.provider ?? "");
  const [model, setModel] = useState(current?.model ?? "");
  const models = useModels(provider || null);
  const dirty = provider !== (current?.provider ?? "") || model !== (current?.model ?? "");

  return (
    <div className="settings-row stack-8">
      <div className="stack-2">
        <strong className="small">{title}</strong>
        <span className="small muted">{text}</span>
      </div>
      <div className="settings-pick">
        <select
          value={provider}
          disabled={disabled}
          onChange={(e) => {
            const name = e.target.value;
            setProvider(name);
            setModel(providers.find((p) => p.name === name)?.defaults[task] ?? "");
          }}
        >
          <option value="">Off</option>
          {providers.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
        </select>
        <ModelPicker key={provider} models={models} value={model} disabled={!provider || disabled} onChange={setModel} />
        <button className="pill pill-sm" disabled={!dirty || disabled || (!!provider && !model.trim())} onClick={() => onChange(provider ? { provider, model: model.trim() } : null)}>
          Save
        </button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {!current && <span className="small muted">{task === "labelling" ? "Off: new pieces arrive unlabelled and you fill them in." : "Off: looks can't be refreshed."}</span>}
      {children}
    </div>
  );
}

function EnhanceSection({ s, busy, run, error, children }: { s: AISettings; busy: string | null; run: Run; error: string | null; children: ReactNode }) {
  const { reload } = useWardrobe();
  const e = s.ai.enhance;
  const spent = s.enhance_spending;
  const capable = s.providers.filter((p) => p.ready && p.tasks.includes("enhance"));
  const [picked, setProvider] = useState(e.provider);
  // Falls back to a provider with a key, also when the key was only just added above.
  const provider = (capable.find((p) => p.name === picked) ?? capable[0])?.name ?? "";
  const [typed, setModel] = useState<string | null>(null); // null: the saved model, or the provider's default
  const [quality, setQuality] = useState(e.quality);
  const [note, setNote] = useState<string | null>(null);
  const confirmAi = useAiConfirm();
  const models = useModels(provider || null, "enhance");
  const chosen = s.providers.find((p) => p.name === provider);
  const model = typed ?? ((provider === e.provider && e.model) || chosen?.defaults.enhance || "");
  const effectiveModel = model.trim();
  const dirty = provider !== (e.provider ?? "") || effectiveModel !== (e.model ?? "") || quality !== e.quality;

  const save = (enabled: boolean) =>
    run("enhance", () => api.patchSettings({ enhance: { enabled, provider: provider || null, model: effectiveModel || null, quality } })).then(
      (ok) => {
        if (ok) void reload();
      },
    );

  async function backfill() {
    setNote(null);
    try {
      const dry = await api.backfill(true);
      if (dry.count === 0) {
        setNote("Every piece already has an enhanced version.");
        return;
      }
      const n = `${dry.count} ${dry.count === 1 ? "piece" : "pieces"}`;
      const ok = await confirmAi(`Enhance ${n}?`, `Enhance ${n}`, [{ task: "enhance", text: `Enhance ${n}`, images: dry.count }]);
      if (!ok) return;
      const r = await api.backfill(false);
      setNote(`Enhancing ${r.queued} ${r.queued === 1 ? "piece" : "pieces"}. The Wardrobe shows each one as it's done.`);
      void reload();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="stack-12">
      <div className="row-between">
        <h2 className="serif section-title">AI enhancement</h2>
        <span className={`small ${e.enabled ? "" : "muted"}`}>{e.enabled ? "On" : "Off"}</span>
      </div>
      <p className="small muted">
        Every photo is cut out and cleaned on this computer. Enhancement then asks an image model to tidy the cut-out
        (creases, lighting, shape) and keeps the background removed. It costs one paid request per piece; the basic
        cut-out is always kept, and you can turn it off per piece.
      </p>
      {spent.requests > 0 && (
        <div className="stack-2" role="status">
          <span><strong>Spent so far: {spent.requests > spent.unpriced ? `about $${spent.cost.toFixed(2)}` : "not known"}</strong> <span className="small muted">on {spent.requests} {spent.requests === 1 ? "picture" : "pictures"}</span></span>
          <span className="small muted">
            Worked out from what each request used and the provider's list prices.
            {spent.estimated > 0 && ` ${spent.estimated} ${spent.estimated === 1 ? "is" : "are"} estimated at the price per picture.`}
            {spent.unpriced > 0 && ` ${spent.unpriced} ${spent.unpriced === 1 ? "isn't" : "aren't"} included, because the model's price isn't known here.`}
            {" "}Your provider's account shows the exact charge.
          </span>
        </div>
      )}
      {capable.length === 0 ? (
        <p className="small muted">Add an OpenAI or Gemini key above to use it.</p>
      ) : (
        <div className="settings-row stack-8">
          <div className="settings-pick">
            <select value={provider} disabled={busy !== null} onChange={(ev) => { setProvider(ev.target.value); setModel(null); }}>
              {capable.map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
            </select>
            <ModelPicker key={provider} models={models} value={model} disabled={busy !== null} onChange={setModel} />
            {provider === "openai" && (
              <select value={quality} disabled={busy !== null} onChange={(ev) => setQuality(ev.target.value as typeof quality)} aria-label="Quality">
                {s.qualities.map((q) => <option key={q} value={q}>{q[0].toUpperCase() + q.slice(1)} quality</option>)}
              </select>
            )}
          </div>
          <div className="row">
            {e.enabled ? (
              <>
                {dirty && <button className="pill pill-sm" disabled={busy !== null || !effectiveModel} onClick={() => save(true)}>Save</button>}
                <button className="pill pill-sm" disabled={busy !== null} onClick={() => save(false)}>Turn off</button>
                <button className="pill pill-dark pill-sm" disabled={busy !== null} onClick={backfill}>Enhance existing pieces…</button>
              </>
            ) : (
              <button className="pill pill-dark pill-sm" disabled={busy !== null || !provider || !effectiveModel} onClick={() => save(true)}>Turn on</button>
            )}
          </div>
          {e.enabled && (
            <label className="row small">
              <input type="checkbox" checked={e.auto || s.ai.one_stop} disabled={busy !== null || s.ai.one_stop} onChange={(ev) => void run("enhance", () => api.patchSettings({ enhance: { auto: ev.target.checked } }))} />
              <span>{s.ai.one_stop ? "Enhance every new photo automatically (paid). Part of one-stop upload below." : e.auto ? "Enhance every new photo automatically (paid)" : "Enhance every new photo automatically (paid). Off: pieces are only enhanced when you ask."}</span>
            </label>
          )}
          {error && <p className="notice" role="alert">{error}</p>}
          {note && <p className="notice">{note}</p>}
          <PauseButton />
          <EnhanceStopped />
          {e.enabled && (
            <div className="stack-6">
              <span className="small">Look</span>
              <LookOptions value={e.look} disabled={busy !== null} onChange={(look) => void run("enhance", () => api.patchSettings({ enhance: { look } }))} />
              <span className="small muted">Used from the next enhancement on. You can choose differently for one piece when you open it.</span>
            </div>
          )}
        </div>
      )}
      {children}
    </section>
  );
}
