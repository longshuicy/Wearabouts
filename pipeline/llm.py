"""LLM helper: one structured-JSON call, cached on disk by hash of (inputs + prompt + model).

The caller passes an `LLMChoice` (provider, model, key, base URL) from the backend's Settings.

claude          the Anthropic API via the official SDK: structured outputs
                (`output_config.format` = JSON schema), adaptive thinking with an explicit
                effort, prompt caching on the stable prefix (system prompt + wardrobe),
                streaming, server-side refusal fallbacks and a `stop_reason` check.
openai, gemini, one OpenAI-format adapter (`/chat/completions` with a `response_format` JSON
lumen, custom   schema, falling back to asking for JSON in the prompt where it isn't supported).
                Lumen is NCSA's gateway; custom is any OpenAI-compatible URL (e.g. LM Studio).
local           models on this computer, through Ollama's own `/api/chat`; free, no key.

`provider()` and the LUMEN_* values read .env only so the backend can copy them into Settings
on first start.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import time
from dataclasses import dataclass
from typing import Any

from .common import JsonCache, get_logger, hash_inputs

log = get_logger("llm")

FALLBACK_BETA = "server-side-fallback-2026-07-01"

LUMEN_BASE_URL = os.environ.get("LUMEN_BASE_URL", "https://lumen.ncsa.illinois.edu/v1").rstrip("/")
LUMEN_MODEL = os.environ.get("LUMEN_MODEL", "gemma-4-31b-it")
LUMEN_VISION_MODEL = os.environ.get("LUMEN_VISION_MODEL", "qwen3.8-27b")
LUMEN_MAX_TOKENS = int(os.environ.get("LUMEN_MAX_TOKENS", "16000"))
LUMEN_TIMEOUT = int(os.environ.get("LUMEN_TIMEOUT", "300"))
LOCAL_TIMEOUT = int(os.environ.get("LOCAL_TIMEOUT", "900"))  # a model on this computer can take minutes
LOCAL_MIN_CONTEXT = 16384


def provider() -> str:
    p = os.environ.get("LLM_PROVIDER", "").strip().lower()
    if p:
        return p
    return "lumen" if os.environ.get("LUMEN_API_KEY") else "claude"


class LLMError(RuntimeError):
    pass


# Chat providers. "claude" uses the Anthropic SDK; the rest speak the OpenAI chat format.
OPENAI_COMPAT_URLS = {
    "openai": "https://api.openai.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "lumen": LUMEN_BASE_URL,
}


@dataclass(frozen=True)
class LLMChoice:
    """Which model answers, and with whose key. `provider` is claude, openai, gemini, lumen,
    local (Ollama, by its own API) or custom (any OpenAI-compatible URL, e.g. LM Studio)."""

    provider: str
    model: str
    api_key: str = ""
    base_url: str | None = None

    @property
    def url(self) -> str:
        return (self.base_url or OPENAI_COMPAT_URLS.get(self.provider, "")).rstrip("/")


_CLIENTS: dict[str, Any] = {}


def get_client(api_key: str = ""):
    """One Anthropic client per key; fail clearly if there is none."""
    key = api_key or os.environ.get("ANTHROPIC_API_KEY") or ""
    if key in _CLIENTS:
        return _CLIENTS[key]
    if not key and not os.environ.get("ANTHROPIC_AUTH_TOKEN"):
        raise LLMError("no Anthropic API key set")
    try:
        import anthropic
    except ImportError:
        raise LLMError("the `anthropic` package is not installed; run `make setup`") from None
    _CLIENTS[key] = anthropic.Anthropic(api_key=key) if key else anthropic.Anthropic()
    return _CLIENTS[key]


def list_models(choice: LLMChoice, timeout: int = 20, vision: bool = False) -> list[str]:
    """Model ids the key can use; also how the backend tests a key. Raises LLMError.
    `vision` leaves out models that can't see images, where the provider says so (local only)."""
    import requests

    if choice.provider == "local":
        return _local_models(choice, timeout, vision)
    if choice.provider == "claude":
        url = "https://api.anthropic.com/v1/models?limit=1000"
        headers = {"x-api-key": choice.api_key, "anthropic-version": "2023-06-01"}
    else:
        if not choice.url:
            raise LLMError("no base URL set")
        url = f"{choice.url}/models"
        headers = {"Authorization": f"Bearer {choice.api_key}"} if choice.api_key else {}
    try:
        r = requests.get(url, headers=headers, timeout=timeout)
    except requests.RequestException as e:
        raise LLMError(f"can't reach {url.split('/v1')[0]}: {e.__class__.__name__}") from e
    if r.status_code in (401, 403):
        raise LLMError("the provider rejected this key")
    if r.status_code != 200:
        raise LLMError(f"the provider answered {r.status_code}: {r.text[:200]}")
    try:
        items = r.json().get("data") or r.json().get("models") or []
    except ValueError as e:
        raise LLMError("the provider's model list was not JSON") from e
    ids = [str(m.get("id") or m.get("name", "")).removeprefix("models/") for m in items if isinstance(m, dict)]
    return sorted(i for i in ids if i)


def image_block(data: bytes, media_type: str = "image/webp") -> dict:
    return {
        "type": "image",
        "source": {"type": "base64", "media_type": media_type, "data": base64.standard_b64encode(data).decode()},
    }


def text_block(text: str, cache: bool = False) -> dict:
    block: dict[str, Any] = {"type": "text", "text": text}
    if cache:
        block["cache_control"] = {"type": "ephemeral"}
    return block


def call_json(
    *,
    system: str,
    content: list[dict],
    schema: dict,
    cache: JsonCache,
    cache_parts: list[Any],
    choice: LLMChoice,
    effort: str = "medium",
    max_tokens: int = 32000,
    label: str = "llm",
) -> tuple[Any, bool]:
    """Return (parsed_json, cache_hit).

    `cache_parts` must identify every input that affects the answer except the system
    prompt, schema and model, which are added here. Pass image hashes, not image bytes.
    `choice` picks provider, model and key.
    """
    prov, model = choice.provider, choice.model
    key = hash_inputs(prov, model, effort, system, schema, cache_parts)
    cached = cache.get(key)
    if cached is not None:
        log.debug("%s: cache hit %s", label, key[:12])
        return cached, True

    if prov == "local":
        data = _local_json(system, content, schema, choice, max_tokens, label)
        cache.set(key, data)
        return data, False

    if prov != "claude":
        if prov not in OPENAI_COMPAT_URLS and prov != "custom":
            raise LLMError(f"unknown provider {prov!r}")
        limit = LUMEN_MAX_TOKENS if prov in ("lumen", "custom") else max_tokens
        data = _openai_compat_json(system, content, schema, choice, min(max_tokens, limit), label)
        cache.set(key, data)
        return data, False

    client = get_client(choice.api_key)
    import anthropic

    try:
        with client.beta.messages.stream(
            model=model,
            max_tokens=max_tokens,
            system=[text_block(system, cache=True)],
            messages=[{"role": "user", "content": content}],
            thinking={"type": "adaptive"},
            output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
            betas=[FALLBACK_BETA],
            fallbacks="default",
        ) as stream:
            message = stream.get_final_message()
    except anthropic.AuthenticationError as e:
        raise LLMError(f"{label}: Anthropic rejected the API key (401)") from e
    except anthropic.NotFoundError as e:
        raise LLMError(f"{label}: model not found ({model}): {e.message}") from e
    except anthropic.BadRequestError as e:
        raise LLMError(f"{label}: bad request: {e.message}") from e
    except anthropic.RateLimitError as e:
        raise LLMError(f"{label}: rate limited after SDK retries; try again later") from e
    except anthropic.APIStatusError as e:
        raise LLMError(f"{label}: API error {e.status_code}: {e.message}") from e
    except anthropic.APIConnectionError as e:
        raise LLMError(f"{label}: network error: {e}") from e

    if message.stop_reason == "refusal":
        raise LLMError(f"{label}: request was declined (refusal); request id {message._request_id}")
    if message.stop_reason == "max_tokens":
        raise LLMError(f"{label}: output hit max_tokens={max_tokens}; reduce the batch size")
    if message.stop_reason == "schema_enforcement_failed":
        raise LLMError(f"{label}: the answer didn't have the right form; try again")
    text = next((b.text for b in message.content if b.type == "text"), None)
    if text is None:
        raise LLMError(f"{label}: no text block in response (stop_reason={message.stop_reason})")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise LLMError(f"{label}: response was not valid JSON: {e}") from e

    u = message.usage
    log.info(
        "%s: %s in=%s cache_read=%s cache_write=%s out=%s",
        label, message.model, u.input_tokens, getattr(u, "cache_read_input_tokens", None) or 0,
        getattr(u, "cache_creation_input_tokens", None) or 0, u.output_tokens,
    )
    cache.set(key, data)
    return data, False


# ---------------------------------------------------------------- Lumen (OpenAI-compatible)


def _to_openai(block: dict) -> dict:
    """Anthropic-style content block -> OpenAI chat content part."""
    if block.get("type") == "image":
        src = block["source"]
        return {"type": "image_url", "image_url": {"url": f"data:{src['media_type']};base64,{src['data']}"}}
    return {"type": "text", "text": block.get("text", "")}


def _parse_loose(text: str) -> Any:
    """Models sometimes fence their JSON or add a preamble."""
    cleaned = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.MULTILINE).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        m = re.search(r"(\{.*\}|\[.*\])", cleaned, re.DOTALL)
        if m:
            return json.loads(m.group(1))
        raise


def _openai_compat_json(system: str, content: list[dict], schema: dict, choice: LLMChoice, max_tokens: int,
                        label: str) -> Any:
    """Structured JSON from an OpenAI-format chat endpoint (OpenAI, Gemini, Lumen, custom)."""
    import requests

    prov, model = choice.provider, choice.model
    if not choice.api_key and prov != "custom":
        raise LLMError(f"{label}: no {prov} API key set")
    url = f"{choice.url}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if choice.api_key:
        headers["Authorization"] = f"Bearer {choice.api_key}"
    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": [_to_openai(b) for b in content]},
        ],
        "response_format": {"type": "json_schema", "json_schema": {"name": "result", "schema": schema}},
    }
    if prov == "openai":
        # Current OpenAI models take max_completion_tokens and only the default temperature.
        payload["max_completion_tokens"] = max_tokens
    else:
        payload["max_tokens"] = max_tokens
        payload["temperature"] = 0.2
    if prov in ("lumen", "custom"):
        # vLLM/SGLang backends: skip "thinking" so the budget goes to the answer.
        payload["chat_template_kwargs"] = {"enable_thinking": False}

    last: Exception | None = None
    for attempt in range(4):
        try:
            r = requests.post(url, headers=headers, json=payload, timeout=LUMEN_TIMEOUT)
        except requests.RequestException as e:
            last = LLMError(f"{label}: network error: {e}")
            time.sleep(2**attempt)
            continue
        if r.status_code in (401, 403):
            raise LLMError(f"{label}: {prov} rejected the API key ({r.status_code})")
        if r.status_code == 400 and "chat_template_kwargs" in payload and "chat_template" in r.text:
            payload.pop("chat_template_kwargs")
            continue
        if r.status_code == 400 and "response_format" in payload:
            # Some backends can't do schema-constrained output: ask in the prompt instead.
            log.warning("%s: %s rejected response_format; asking for JSON in the prompt", label, model)
            payload.pop("response_format")
            payload["messages"][0]["content"] = (
                system + "\n\nReturn ONLY JSON matching this JSON Schema, no prose or fences:\n" + json.dumps(schema)
            )
            continue
        if r.status_code in (429, 500, 502, 503, 504):
            last = LLMError(f"{label}: {prov} {r.status_code}: {r.text[:200]}")
            time.sleep(2 ** attempt * 2)
            continue
        if r.status_code != 200:
            raise LLMError(f"{label}: {prov} {r.status_code}: {r.text[:300]}")

        data = r.json()
        choice0 = (data.get("choices") or [{}])[0]
        text = ((choice0.get("message") or {}).get("content") or "").strip()
        if choice0.get("finish_reason") == "length":
            raise LLMError(f"{label}: output hit max_tokens={max_tokens}; reduce the batch size")
        if not text:
            raise LLMError(f"{label}: {prov} returned no content (finish_reason={choice0.get('finish_reason')})")
        try:
            parsed = _parse_loose(text)
        except json.JSONDecodeError as e:
            raise LLMError(f"{label}: response was not valid JSON: {e}") from e
        u = data.get("usage") or {}
        log.info("%s: %s/%s in=%s out=%s", label, prov, model, u.get("prompt_tokens"), u.get("completion_tokens"))
        return parsed
    raise last or LLMError(f"{label}: {prov} call failed")


# ---------------------------------------------------------------- Ollama on this computer
# Its own API rather than its OpenAI-format one: that one can't set the context size, and cuts a
# longer prompt without saying so (the model then answers about clothes it never saw).


def _local_error(r: Any, choice: LLMChoice) -> str:
    try:
        message = str(r.json().get("error") or r.text)
    except (ValueError, AttributeError):
        message = r.text
    if r.status_code == 404:
        return f"{choice.model} isn't installed; run `ollama pull {choice.model}`"
    return f"Ollama {r.status_code}: {message[:300]}"


def _local_models(choice: LLMChoice, timeout: int, vision: bool) -> list[str]:
    """Installed models that can write text; with `vision`, only those that can also see."""
    import requests

    if not choice.url:
        raise LLMError("no address set")
    try:
        r = requests.get(f"{choice.url}/api/tags", timeout=timeout)
    except requests.RequestException as e:
        raise LLMError(f"can't reach Ollama at {choice.url}; is it running?") from e
    try:
        items = r.json()["models"] if r.status_code == 200 else None
    except (ValueError, KeyError, TypeError):
        items = None
    if not isinstance(items, list):
        raise LLMError(f"{choice.url} doesn't answer like Ollama")
    need = {"completion", "vision"} if vision else {"completion"}
    # Older versions of Ollama don't list capabilities: show those models rather than hide them.
    return sorted(m["name"] for m in items if not m.get("capabilities") or need <= set(m["capabilities"]))


def _local_image(block: dict) -> str:
    """The picture as a base64 JPEG on white: not every local model reads WebP or transparency."""
    from PIL import Image

    img = Image.open(io.BytesIO(base64.b64decode(block["source"]["data"]))).convert("RGBA")
    flat = Image.new("RGB", img.size, (255, 255, 255))
    flat.paste(img, mask=img.getchannel("A"))
    out = io.BytesIO()
    flat.save(out, "JPEG", quality=92)
    return base64.standard_b64encode(out.getvalue()).decode()


def _local_context(chars: int, images: int, max_tokens: int) -> int:
    """Room for the prompt and the answer, in doubling steps: a new size makes Ollama reload the model."""
    need = chars // 3 + images * 2000 + max_tokens
    size = LOCAL_MIN_CONTEXT
    while size < need:
        size *= 2
    return size


def _local_json(system: str, content: list[dict], schema: dict, choice: LLMChoice, max_tokens: int,
                label: str) -> Any:
    """Structured JSON from Ollama's /api/chat."""
    import requests

    text = "\n\n".join(b.get("text", "") for b in content if b.get("type") != "image")
    images = [_local_image(b) for b in content if b.get("type") == "image"]
    message: dict[str, Any] = {"role": "user", "content": text}
    if images:
        message["images"] = images
    payload = {
        "model": choice.model,
        "messages": [{"role": "system", "content": system}, message],
        "format": schema,
        "stream": False,
        "think": False,
        "truncate": False,  # fail rather than drop part of the prompt
        "options": {"temperature": 0.2, "num_predict": max_tokens,
                    "num_ctx": _local_context(len(system) + len(text), len(images), max_tokens)},
    }
    if choice.model.split("/")[-1].startswith("qwen3"):
        # Qwen 3 thinks at length even when told not to; an answer that starts after its thinking
        # skips it (about 6 s a photo instead of 30).
        payload["messages"].append({"role": "assistant", "content": "<think>\n\n</think>\n\n"})
    try:
        r = requests.post(f"{choice.url}/api/chat", json=payload, timeout=LOCAL_TIMEOUT)
    except requests.Timeout as e:  # not retried: it would only keep the computer busy
        raise LLMError(f"{label}: {choice.model} took longer than {LOCAL_TIMEOUT // 60} minutes") from e
    except requests.RequestException as e:
        raise LLMError(f"{label}: can't reach Ollama at {choice.url}; is it running?") from e
    if r.status_code != 200:
        raise LLMError(f"{label}: {_local_error(r, choice)}")
    data = r.json()
    if data.get("done_reason") == "length":
        raise LLMError(f"{label}: {choice.model} didn't finish its answer")
    answer = ((data.get("message") or {}).get("content") or "").strip()
    if not answer:
        raise LLMError(f"{label}: {choice.model} returned no content")
    try:
        parsed = _parse_loose(answer)
    except json.JSONDecodeError as e:
        raise LLMError(f"{label}: response was not valid JSON: {e}") from e
    log.info("%s: local/%s in=%s out=%s", label, choice.model, data.get("prompt_eval_count"), data.get("eval_count"))
    return parsed
