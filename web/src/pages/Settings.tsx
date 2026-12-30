import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useAiConfirm } from "../components/AiConfirm";
import { PauseButton } from "../components/PauseButton";
import { LookOptions } from "../components/LookOptions";
import { EnhanceStopped } from "../components/EnhanceStopped";
import { useWardrobe } from "../data/WardrobeProvider";
import { api, type AISettings, type ModelPick, type Provider, type RulesFor, type Task } from "../lib/api";

// Settings, in three tabs: AI models (your keys, and which model does which job), Your style (what the
// AI is told about you) and Photos (optional AI enhancement, one-stop upload).
// Keys go to the backend once, are checked against the provider, and are stored encrypted;
// this page only ever sees their last four characters.

const TABS = { models: "AI models", style: "Your style", photos: "Photos" } as const;
type Tab = keyof typeof TABS;

const TASKS: { id: "labelling" | "looks"; title: string; text: string }[] = [
  { id: "labelling", title: "Labelling", text: "Reads each new photo and fills in its type, colors and other labels. The model must be able to see images." },
  { id: "looks", title: "Looks and analysis", text: "Puts your looks together and writes the wardrobe analysis." },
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
  const [params, setParams] = useSearchParams();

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

  const current = params.get("tab") ?? "";
  const tab: Tab = current in TABS ? (current as Tab) : "models";
  const readyFirst = [...s.providers].sort((a, b) => Number(b.ready) - Number(a.ready));

  return (
    <div className="page settings">
      <h1 className="serif page-title">Settings</h1>
      <div className="page-tabs" role="tablist" aria-label="Settings">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="settings-panel" onClick={() => setParams(t === "models" ? {} : { tab: t }, { replace: true })}>
            {TABS[t]}
          </button>
        ))}
      </div>
      {error && !errorAt && <p className="notice" role="alert">{error}</p>}

      <div id="settings-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="settings-panel">
        {tab === "models" && (
          <>
            <Block title="What each model does" text="Pick a provider and a model for each job, then save.">
              {ready.length === 0 && <p className="notice">Add a provider below first.</p>}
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
                />
              ))}
            </Block>
            <Block title="Your providers" text="Each key is checked with its provider, then stored encrypted on this computer. This page only ever shows its last four characters. Models on this computer need no key.">
              {readyFirst.map((p) => (
                <ProviderRow key={p.name} p={p} busy={busy} run={run} error={errorAt === `key-${p.name}` ? error : null} />
              ))}
            </Block>
          </>
        )}

        {tab === "style" && (
          <Block title="Tell the AI about your style" text="All optional. What you write is added to the built-in instructions and wins over their style advice. It counts from the next time that job runs.">
            <Instructions {...told} id="persona" title="Your stylist" text="Who puts your looks together. Also used as a hint of your taste in the analysis." example="e.g. You are a minimalist, elegant stylist with Scandinavian taste. You love long lines, soft neutrals and one good accessory." />
            <Instructions {...told} id="looks" title="Rules for looks" text="What to always or never do when combining your clothes." example="e.g. I like a trench over dresses. No sweatpants on work days. Never mix navy and black.">
              <p className="settings-text muted">A few pairings are always left out: leggings outside workouts, gym clothes with dressy shoes, puffer vests with dresses, and cardigans over wide sleeves.</p>
            </Instructions>
            <Instructions {...told} id="analysis" title="Rules for the wardrobe analysis" text="Your budget, favorite brands, or what not to suggest." example="e.g. I shop second-hand and mid-range. I like COS and Uniqlo. Don't suggest heels." />
            <Instructions {...told} id="labelling" title="Rules for labelling" text="How to name and sort new pieces." example="e.g. Call my fleece-lined leggings warm. Treat cropped cardigans as tops." />
            <Instructions {...told} id="enhance" title="Rules for enhanced pictures" text="How AI-enhanced pictures should look." example="e.g. Always lay both sleeves evenly at the sides. Keep raw hems frayed." />
          </Block>
        )}

        {tab === "photos" && (
          <>
            <EnhanceSection s={s} busy={busy} run={run} error={errorAt === "enhance" ? error : null} />
            <Block
              title="One-stop upload"
              on={s.ai.one_stop}
              text={`Add photos and get new looks, with nothing to press in between. Each piece is cut out, labelled${s.ai.enhance.enabled ? ", enhanced (paid)" : ""}, and then new looks are built. You see the steps and any known cost before each upload.`}
            >
              <div className="settings-row stack-8">
                <div className="row gap-12 wrap">
                  <button
                    className={`pill ${s.ai.one_stop ? "" : "pill-dark"}`}
                    disabled={busy !== null || (!s.ai.one_stop && !(s.ai.labelling && s.ai.looks))}
                    onClick={() => void run("one-stop", () => api.patchSettings({ one_stop: !s.ai.one_stop }))}
                  >
                    {s.ai.one_stop ? "Turn off" : "Turn on"}
                  </button>
                  {!s.ai.one_stop && !(s.ai.labelling && s.ai.looks) && <span className="settings-text muted">First choose a model for both jobs under AI models.</span>}
                </div>
                {errorAt === "one-stop" && error && <p className="notice" role="alert">{error}</p>}
              </div>
            </Block>
          </>
        )}
      </div>
    </div>
  );
}

/** One group of settings: a heading, a sentence about it, and a card with its rows. `on` shows whether it's switched on. */
function Block({ title, text, on, children }: { title: string; text: string; on?: boolean; children: ReactNode }) {
  return (
    <section className="stack-12">
      <div className="stack-6">
        <div className="row gap-12">
          <h2 className="serif section-title">{title}</h2>
          {on !== undefined && <span className={`status-chip ${on ? "is-on" : ""}`}>{on ? "On" : "Off"}</span>}
        </div>
        <p className="settings-text">{text}</p>
      </div>
      <div className="settings-card">{children}</div>
    </section>
  );
}

type Prompts = Awaited<ReturnType<typeof api.prompts>>;

/** What one AI step is told: the built-in instructions to read, and your own rules to add. */
function Instructions({ id, title, text: about, example, s, prompts, busy, run, errorAt, error, children }: {
  id: RulesFor;
  title: string;
  text: string;
  example: string;
  s: AISettings;
  prompts: Prompts | null;
  busy: boolean;
  run: Run;
  errorAt: string | null;
  error: string | null;
  children?: ReactNode;
}) {
  const saved = s.ai.rules[id] ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? saved;
  async function save() {
    if (await run(`rules-${id}`, () => api.patchSettings({ rules: { [id]: text } }))) setDraft(null);
  }
  return (
    <details className="settings-row instructions">
      <summary>
        <span className="stack-2 grow">
          <strong>{title}</strong>
          <span className="settings-text muted">{saved ? `“${saved.length > 90 ? `${saved.slice(0, 90).trim()}…` : saved}”` : about}</span>
        </span>
        <span className="pill pill-sm" aria-hidden="true">{saved ? "Edit" : "Add"}</span>
      </summary>
      <div className="stack-8 instructions-body">
      <textarea className="field rules-field" aria-label={title} rows={4} maxLength={2000} placeholder={example} value={text} disabled={busy} onChange={(e) => setDraft(e.target.value)} onBlur={() => text.trim() !== saved && void save()} />
      {text.trim() !== saved ? (
        <div className="row">
          <button className="pill pill-dark pill-sm" disabled={busy} onClick={() => void save()}>Save</button>
        </div>
      ) : saved && <span className="settings-text muted">Saved. The AI gets this every time.</span>}
      {errorAt === `rules-${id}` && error && <p className="notice" role="alert">{error}</p>}
      <Builtin title={id === "persona" ? "See the built-in stylist" : "See the built-in instructions"} text={prompts?.[id]} />
      {id === "labelling" && <Builtin title="See the instructions for turning photos upright" text={prompts?.upright} />}
      {children}
      </div>
    </details>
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
  const status = p.key_unreadable ? "The saved key can’t be read any more. Enter it again."
    : p.needs_url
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
          <strong>{p.label}</strong>
          <span className="settings-text muted">{status}</span>
        </div>
        <div className="row">
          {(p.ready || p.key_unreadable) && !open && (
            <button className="text-btn danger" disabled={busy !== null} onClick={() => run(`key-${p.name}`, () => api.removeProvider(p.name))}>
              Remove
            </button>
          )}
          {!open && (
            <button className="pill pill-sm" disabled={busy !== null} onClick={() => setOpen(true)}>
              {p.key_unreadable ? "Enter key" : p.ready ? "Change" : "Add"}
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
          {p.keys && (
            <p className="settings-text">
              <a href={p.keys} target="_blank" rel="noreferrer">Create a key on the provider's site</a>, copy it, and paste it here.{p.key_note ? ` ${p.key_note}` : ""}
            </p>
          )}
          {p.local && (
            <p className="settings-text">
              Free, and your photos stay on this computer. Install <a href="https://ollama.com/download" target="_blank" rel="noreferrer">Ollama</a>, then download a model in a terminal, e.g. <code>ollama pull {p.defaults.labelling}</code>. Every model you have installed can then be chosen above.
            </p>
          )}
          {p.needs_url && (
            <input className="field" aria-label={p.local ? "Ollama address" : "Base URL"} placeholder={p.local ? "http://localhost:11434" : "Base URL, e.g. http://localhost:1234/v1"} value={url} onChange={(e) => setUrl(e.target.value)} />
          )}
          {!p.local && (
            <input
              className="field"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={p.needs_url ? "API key (if it needs one)" : "Paste your API key"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          )}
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
  title, text, current, providers, task, disabled, onChange, error,
}: {
  title: string;
  text: string;
  current: ModelPick | null;
  providers: Provider[];
  task: Task;
  disabled: boolean;
  onChange: (pick: ModelPick | null) => void;
  error: string | null;
}) {
  const [provider, setProvider] = useState(current?.provider ?? "");
  const [model, setModel] = useState(current?.model ?? "");
  const models = useModels(provider || null, task);
  const dirty = provider !== (current?.provider ?? "") || model !== (current?.model ?? "");

  return (
    <div className="settings-row stack-8">
      <div className="stack-2">
        <strong>{title}</strong>
        <span className="settings-text muted">{text}</span>
      </div>
      <div className="settings-pick">
        <select
          aria-label={`${title}: provider`}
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
        <button className={`pill pill-sm ${dirty ? "pill-dark" : ""}`} disabled={!dirty || disabled || (!!provider && !model.trim())} onClick={() => onChange(provider ? { provider, model: model.trim() } : null)}>
          Save
        </button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {!current && <span className="settings-text muted">{task === "labelling" ? "Off: new pieces arrive unlabelled and you fill them in." : "Off: looks can't be refreshed."}</span>}
    </div>
  );
}

function EnhanceSection({ s, busy, run, error }: { s: AISettings; busy: string | null; run: Run; error: string | null }) {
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
    <Block
      title="AI-enhanced pictures"
      on={e.enabled}
      text="Every photo is cut out on this computer for free. Enhancement then asks an image model to tidy the picture: creases, lighting and shape. It costs one paid request per piece. The basic cut-out is always kept, and you can turn this off for a single piece."
    >
      {spent.requests > 0 && (
        <div className="settings-row stack-2" role="status">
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
        <p className="settings-row settings-text">Add an OpenAI or Gemini key under AI models to use it.</p>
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
              <span>{s.ai.one_stop ? "Enhance every new photo automatically (paid). Part of one-stop upload." : e.auto ? "Enhance every new photo automatically (paid)" : "Enhance every new photo automatically (paid). Off: pieces are only enhanced when you ask."}</span>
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
    </Block>
  );
}
