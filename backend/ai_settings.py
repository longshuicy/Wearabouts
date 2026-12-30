"""AI providers (keys) and which model does which task.

Tasks:
  labelling   a vision model that fills in a piece's labels from its photo
  looks       a text model that composes looks and writes the wardrobe analysis
  enhance     an image model that retouches cut-outs (optional, off by default)

Keys are stored encrypted (see crypto.py) and never sent to the browser; it only sees the last
four characters. On first start, keys and model choices from .env are copied in once.
"""

from __future__ import annotations

import os
from typing import Any

from sqlmodel import Session, select

from pipeline import llm, retouch

from . import crypto
from .models import AiUsage, AppSetting, ProviderKey, utcnow
from .settings import Settings

# name -> what it is, which tasks it can do, and sensible default models.
CATALOG: dict[str, dict[str, Any]] = {
    "claude": {
        "label": "Anthropic (Claude)",
        "tasks": ["labelling", "looks"],
        "defaults": {"labelling": "claude-opus-5-5", "looks": "claude-opus-5-5"},
        "pricing": "https://www.anthropic.com/pricing#api",
        "keys": "https://platform.claude.com/settings/keys",
        "key_note": "The account needs API credit. Claude Max, Ultra and Team plans include some each month; with other plans it is bought separately.",
    },
    "openai": {
        "label": "OpenAI",
        "tasks": ["labelling", "looks", "enhance"],
        "defaults": {"enhance": "gpt-image-2.6-sunburst"},
        "pricing": "https://openai.com/api/pricing/",
        "keys": "https://platform.openai.com/api-keys",
    },
    "gemini": {
        "label": "Google Gemini",
        "tasks": ["labelling", "looks", "enhance"],
        "defaults": {"enhance": "gemini-3.1-flash-lite-image"},
        "pricing": "https://ai.google.dev/gemini-api/docs/pricing",
        "keys": "https://aistudio.google.com/apikey",
    },
    "lumen": {
        "label": "NCSA Lumen",
        "tasks": ["labelling", "looks"],
        "defaults": {"labelling": "qwen3.8-27b", "looks": "gemma-4-31b-it"},
        "base_url": "https://lumen.ncsa.illinois.edu/v1",
        "pricing": None,
    },
    "local": {
        "label": "On this computer (Ollama)",
        "tasks": ["labelling", "looks"],
        "defaults": {"labelling": "qwen3-vl:8b"},
        "needs_url": True,
        "local": True,  # free, no key, nothing leaves the computer
        # Inside Docker, "localhost" is the container itself.
        "base_url": "http://host.docker.internal:11434" if os.path.exists("/.dockerenv") else "http://localhost:11434",
        "pricing": None,
    },
    "custom": {
        "label": "Other (OpenAI-compatible URL)",
        "tasks": ["labelling", "looks"],
        "defaults": {},
        "needs_url": True,
        "pricing": None,
    },
}
TASKS = ("labelling", "looks", "enhance")
MAX_RULES = 2000  # characters, per prompt
QUALITIES = ("low", "medium", "high")
DEFAULT_AI: dict[str, Any] = {
    "labelling": None,  # {"provider", "model"}
    "looks": None,
    # one_stop: new photos go all the way to new looks (labels, enhancement if it's on, looks)
    "one_stop": False,
    # the user's own rules, added to the end of each system prompt; persona joins the looks prompt
    "rules": {"persona": "", "labelling": "", "looks": "", "analysis": "", "enhance": ""},
    # auto: enhance new photos without being asked (each one is a paid request)
    "enhance": {"enabled": False, "auto": False, "provider": None, "model": None, "quality": "medium",
                # retouch.LOOKS to ask for; a piece can have its own
                "look": ["ironed", "neat", "crisp"]},
}


class SettingsError(ValueError):
    pass


# --------------------------------------------------------------------------- reading


def get_ai(session: Session) -> dict[str, Any]:
    row = session.get(AppSetting, "ai")
    value = dict(row.value) if row else {}
    out = {**DEFAULT_AI, **value}
    out["enhance"] = {**DEFAULT_AI["enhance"], **(value.get("enhance") or {})}
    out["rules"] = {**DEFAULT_AI["rules"], **(value.get("rules") or {})}
    return out


def save_ai(session: Session, ai: dict[str, Any]) -> None:
    row = session.get(AppSetting, "ai") or AppSetting(key="ai")
    row.value = ai
    row.updated_at = utcnow()
    session.add(row)


def provider_key(session: Session, settings: Settings, name: str) -> str:
    row = session.get(ProviderKey, name)
    if not row or not row.key_encrypted:
        return ""
    try:
        return crypto.decrypt(settings, row.key_encrypted)
    except crypto.KeyUnreadable as e:
        label = CATALOG.get(name, {}).get("label", name)
        raise crypto.KeyUnreadable(f"The saved {label} key can't be read any more. Enter it again in Settings.") from e


def key_unreadable(session: Session, settings: Settings, name: str) -> bool:
    """A key is saved, but not with the current data/secret.key or APP_SECRET_KEY."""
    try:
        provider_key(session, settings, name)
    except crypto.KeyUnreadable:
        return True
    return False


def provider_ready(session: Session, name: str) -> bool:
    row = session.get(ProviderKey, name)
    if not row:
        return False
    if CATALOG.get(name, {}).get("needs_url"):
        return bool(row.base_url)
    return bool(row.key_encrypted)


def base_url(session: Session, name: str) -> str | None:
    row = session.get(ProviderKey, name)
    return (row.base_url if row and row.base_url else None) or CATALOG.get(name, {}).get("base_url")


def task_ready(session: Session, task: str) -> bool:
    """A model is chosen for labelling/looks and its provider is set up (no key decrypted)."""
    pick = get_ai(session).get(task)
    return bool(pick and pick.get("provider") and pick.get("model") and provider_ready(session, pick["provider"]))


def llm_choice(session: Session, settings: Settings, task: str) -> llm.LLMChoice | None:
    """The model for labelling or looks, or None if none is set up."""
    pick = get_ai(session).get(task)
    if not pick or not pick.get("provider") or not pick.get("model"):
        return None
    name = pick["provider"]
    if not provider_ready(session, name):
        return None
    return llm.LLMChoice(name, pick["model"], provider_key(session, settings, name), base_url(session, name))


def enhance_choice(session: Session, settings: Settings) -> retouch.RetouchChoice | None:
    """The image model for enhancement, or None when enhancement is off or not set up."""
    e = get_ai(session)["enhance"]
    if not e.get("enabled") or not e.get("provider") or not e.get("model"):
        return None
    if not provider_ready(session, e["provider"]):
        return None
    return retouch.RetouchChoice(e["provider"], provider_key(session, settings, e["provider"]), e["model"],
                                 e.get("quality") or "medium", look=tuple(e["look"]))


def clean_look(value: Any) -> list[str]:
    if not isinstance(value, list) or any(v not in retouch.LOOKS for v in value):
        raise SettingsError(f"look: a list from {', '.join(retouch.LOOKS)}")
    return [name for name in retouch.LOOKS if name in value]


def builtin_prompts(session: Session) -> dict[str, str]:
    """The built-in instructions of each AI step, filled in as they are sent, without the user's rules."""
    from pipeline import analyze_wardrobe, classify_garments, generate_outfits, orient
    from pipeline.common import load_facets, load_occasions, read_prompt, vocabulary

    facets, occasions = load_facets(), load_occasions()
    return {
        "labelling": classify_garments.render_prompt(list(facets.get("facets", {}).get("style", [])), occasions),
        "upright": read_prompt(orient.PROMPT_FILE),
        "persona": generate_outfits.persona_text(),
        "looks": generate_outfits.render_system(vocabulary(facets, occasions), facets, occasions),
        "analysis": analyze_wardrobe.render_system(analyze_wardrobe.analysis_args()),
        "enhance": retouch.with_looks(read_prompt(retouch.PROMPT_FILE), get_ai(session)["enhance"]["look"]),
    }


def enhance_spending(session: Session) -> dict[str, Any]:
    """What enhancement has cost so far. `unpriced` requests aren't in the total."""
    rows = session.exec(select(AiUsage)).all()
    return {"requests": len(rows), "cost": round(sum(r.cost or 0 for r in rows), 4),
            "estimated": sum(1 for r in rows if r.estimated and r.cost is not None),
            "unpriced": sum(1 for r in rows if r.cost is None)}


def auto_enhance(session: Session) -> bool:
    """Whether new cut-outs are enhanced without being asked."""
    ai = get_ai(session)
    return enhance_on(session) and (ai["enhance"]["auto"] or ai["one_stop"])


def enhance_on(session: Session) -> bool:
    e = get_ai(session)["enhance"]
    return bool(e.get("enabled")) and bool(e.get("provider")) and provider_ready(session, e["provider"])


def view(session: Session, settings: Settings) -> dict[str, Any]:
    """Everything the Settings page shows. No key ever leaves the server."""
    rows = {r.name: r for r in session.exec(select(ProviderKey)).all()}
    providers = []
    for name, info in CATALOG.items():
        r = rows.get(name)
        unreadable = key_unreadable(session, settings, name)
        providers.append({
            "name": name,
            "label": info["label"],
            "tasks": info["tasks"],
            "defaults": info["defaults"],
            "needs_url": bool(info.get("needs_url")),
            "local": bool(info.get("local")),
            "pricing": info.get("pricing"),
            "keys": info.get("keys"),
            "key_note": info.get("key_note"),
            "base_url": (r.base_url if r else None) or info.get("base_url"),
            "has_key": bool(r and r.key_encrypted),
            "key_hint": r.key_hint if r else None,
            "key_unreadable": unreadable,
            "ready": provider_ready(session, name) and not unreadable,
            "tested_at": r.tested_at.isoformat() if r and r.tested_at else None,
        })
    return {"providers": providers, "ai": get_ai(session), "qualities": list(QUALITIES),
            "image_prices": retouch.IMAGE_PRICES, "enhance_spending": enhance_spending(session)}


# --------------------------------------------------------------------------- changing


def check_url(url: str) -> str:
    url = url.strip().rstrip("/")
    if not url.startswith(("http://", "https://")) or len(url) > 300:
        raise SettingsError("the URL must start with http:// or https://")
    return url


def set_provider(session: Session, settings: Settings, name: str, api_key: str | None,
                 url: str | None, test: bool = True) -> ProviderKey:
    """Store a provider's key and/or URL after checking it against the provider's model list."""
    if name not in CATALOG:
        raise SettingsError(f"unknown provider {name!r}")
    row = session.get(ProviderKey, name) or ProviderKey(name=name)
    if url is not None:
        row.base_url = check_url(url) if url.strip() else None
        if row.base_url and CATALOG[name].get("local"):
            row.base_url = row.base_url.removesuffix("/v1").rstrip("/")  # Ollama's own API, not its OpenAI-format one
    if CATALOG[name].get("needs_url") and not row.base_url:
        raise SettingsError("add the provider's base URL (for example http://localhost:1234/v1)")
    if api_key is not None:
        key = api_key.strip()
    else:
        try:
            key = provider_key(session, settings, name) if row.key_encrypted else ""
        except crypto.KeyUnreadable as e:
            raise SettingsError(str(e)) from e
    if api_key is not None and not key:
        raise SettingsError("paste the API key")
    if test:
        try:
            llm.list_models(llm.LLMChoice(name, "", key, row.base_url or CATALOG[name].get("base_url")))
        except llm.LLMError as e:
            raise SettingsError(f"{CATALOG[name]['label']}: {e}") from e
        row.tested_at = utcnow()
    if api_key is not None:
        row.key_encrypted = crypto.encrypt(settings, key)
        row.key_hint = crypto.hint(key)
    row.updated_at = utcnow()
    session.add(row)
    return row


def remove_provider(session: Session, name: str) -> None:
    """Forget a provider's key; tasks that used it are switched off."""
    row = session.get(ProviderKey, name)
    if row:
        session.delete(row)
    ai = get_ai(session)
    for task in ("labelling", "looks"):
        if ai.get(task) and ai[task].get("provider") == name:
            ai[task] = None
    if ai["enhance"].get("provider") == name:
        ai["enhance"] = {**ai["enhance"], "enabled": False, "provider": None, "model": None}
    save_ai(session, ai)


def update_ai(session: Session, patch: dict[str, Any]) -> dict[str, Any]:
    """Apply a change from the Settings page, after checking it makes sense."""
    ai = get_ai(session)
    for task in ("labelling", "looks"):
        if task not in patch:
            continue
        pick = patch[task]
        if pick is None:
            ai[task] = None
            continue
        name, model = pick.get("provider"), str(pick.get("model") or "").strip()
        if name not in CATALOG or task not in CATALOG[name]["tasks"]:
            raise SettingsError(f"{task}: {name!r} can't do this")
        if not provider_ready(session, name):
            raise SettingsError(f"{task}: add a key for {CATALOG[name]['label']} first")
        if not model or len(model) > 200:
            raise SettingsError(f"{task}: choose a model")
        ai[task] = {"provider": name, "model": model}
    if "enhance" in patch:
        e = {**ai["enhance"], **(patch["enhance"] or {})}
        if e.get("quality") not in QUALITIES:
            raise SettingsError(f"enhance: quality is one of {', '.join(QUALITIES)}")
        if e.get("provider") is not None and (e["provider"] not in CATALOG
                                              or "enhance" not in CATALOG[e["provider"]]["tasks"]):
            raise SettingsError("enhance: choose OpenAI or Gemini")
        if not isinstance(e.get("enabled"), bool) or not isinstance(e.get("auto"), bool):
            raise SettingsError("enhance: enabled and auto are true or false")
        e["look"] = clean_look(e.get("look"))
        if e.get("enabled"):
            if not e.get("provider") or not provider_ready(session, e["provider"]):
                raise SettingsError("enhance: add an OpenAI or Gemini key first")
            e["model"] = str(e.get("model") or CATALOG[e["provider"]]["defaults"]["enhance"]).strip()
        ai["enhance"] = {k: e.get(k) for k in DEFAULT_AI["enhance"]}
    if "rules" in patch:
        rules = patch["rules"]
        if not isinstance(rules, dict) or set(rules) - set(DEFAULT_AI["rules"]):
            raise SettingsError(f"rules: use {', '.join(DEFAULT_AI['rules'])}")
        if any(not isinstance(v, str) or len(v) > MAX_RULES for v in rules.values()):
            raise SettingsError(f"rules: text up to {MAX_RULES} characters")
        ai["rules"] = {**ai["rules"], **{k: v.strip() for k, v in rules.items()}}
    if "one_stop" in patch:
        if not isinstance(patch["one_stop"], bool):
            raise SettingsError("one_stop is true or false")
        if patch["one_stop"] and not (task_ready(session, "labelling") and task_ready(session, "looks")):
            raise SettingsError("choose a labelling model and a looks model first")
        ai["one_stop"] = patch["one_stop"]
    save_ai(session, ai)
    return ai


# --------------------------------------------------------------------------- first start


def bootstrap_from_env(session: Session, settings: Settings) -> list[str]:
    """Once: copy keys and model choices from .env into Settings. Returns what was imported."""
    if session.get(AppSetting, "bootstrapped"):
        return []
    imported = []
    env = os.environ
    keys = {
        "lumen": env.get("LUMEN_API_KEY", "").strip(),
        "claude": (env.get("ANTHROPIC_API_KEY") or "").strip(),
        "openai": env.get("OPENAI_API_KEY", "").strip(),
        "gemini": (env.get("GEMINI_API_KEY") or env.get("GOOGLE_API_KEY") or "").strip(),
    }
    for name, key in keys.items():
        if key and not session.get(ProviderKey, name):
            url = env.get("LUMEN_BASE_URL") if name == "lumen" else None
            set_provider(session, settings, name, key, url, test=False)
            imported.append(name)
    session.flush()

    ai = get_ai(session)
    prov = llm.provider()
    if provider_ready(session, prov) and prov in ("lumen", "claude"):
        if prov == "lumen":
            ai["labelling"] = {"provider": "lumen", "model": llm.LUMEN_VISION_MODEL}
            ai["looks"] = {"provider": "lumen", "model": llm.LUMEN_MODEL}
        else:
            ai["labelling"] = ai["looks"] = {"provider": "claude", "model": CATALOG["claude"]["defaults"]["labelling"]}
    rprov = retouch.provider()
    if provider_ready(session, rprov):
        ai["enhance"] = {"enabled": False, "auto": False, "provider": rprov, "model": retouch.model_name(rprov),
                         "quality": retouch.QUALITY if retouch.QUALITY in QUALITIES else "medium"}
    save_ai(session, ai)
    session.add(AppSetting(key="bootstrapped", value={"from_env": imported}))
    return imported
