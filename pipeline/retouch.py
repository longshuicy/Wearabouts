"""AI enhancement: send a cleaned garment cut-out to an image model, get a tidier one back.

Runs after the local steps (white balance, background removal, crop, finish, cleanup), so the
model gets a small, clean, colour-corrected cut-out padded onto white to the exact aspect of
its output size. That is cheaper and more faithful than the raw phone photo: fewer input
tokens, and the model spends its edit on wrinkles, lint and lighting instead of the room.

The caller passes a `RetouchChoice` (provider, key, model, quality) from Settings:

openai   /v1/images/edits; asked for a transparent background, so the reply is a cut-out.
gemini   generateContent with image output; replies on white, which the caller removes
         with rembg.

Replies are cached on disk by hash of (photo, prompt, model, settings); colour is then
locked back toward the input. `provider()`, `model_name()` and QUALITY read .env only so the
backend can copy them into Settings on first start.
"""

from __future__ import annotations

import base64
import io
import os
import time
from dataclasses import dataclass

import numpy as np
from PIL import Image

from .common import CACHE_DIR, get_logger, hash_inputs, read_prompt

log = get_logger("retouch")

PROMPT_FILE = "retouch_garment.md"
OPENAI_MODEL = os.environ.get("RETOUCH_OPENAI_MODEL", "gpt-image-2.6-sunburst")
GEMINI_MODEL = os.environ.get("RETOUCH_GEMINI_MODEL", "gemini-3.1-flash-lite-image")
QUALITY = os.environ.get("RETOUCH_QUALITY", "medium")  # openai: low | medium | high
INPUT_FIDELITY = os.environ.get("RETOUCH_INPUT_FIDELITY", "high")  # gpt-image-1.x only; "" to omit
TIMEOUT = int(os.environ.get("RETOUCH_TIMEOUT", "300"))

# List price in USD of one output image at the ~1K size used here, for cost estimates in the web
# app (Google's pricing page, December 2026). Models not listed show no estimate.
IMAGE_PRICES = {
    "gemini-3.1-flash-lite-image": 0.0336,
    "gemini-nano-banana-3": 0.0336,
    "gemini-nano-banana-2.1": 0.0336,
    "gemini-2.5-flash-image": 0.039,
    "gemini-3.1-flash-image": 0.067,
    "gemini-3-pro-image": 0.134,
}

# List prices in USD per million tokens (same page): input, text and thinking output, image output.
# Used with the token counts Gemini reports, so the running total follows real use.
TOKEN_PRICES = {
    "gemini-3.1-flash-lite-image": (0.25, 1.50, 30.0),
    "gemini-nano-banana-3": (1.50, 7.50, 30.0),
    "gemini-nano-banana-2.1": (1.50, 7.50, 30.0),
    "gemini-3.1-flash-image": (0.50, 3.0, 60.0),
    "gemini-3-pro-image": (2.0, 12.0, 120.0),
}


def gemini_usage(model: str, meta: dict) -> dict:
    """Tokens and cost of one request, from the usageMetadata in Gemini's answer. Without token
    prices or counts the flat price per picture is used, marked as estimated."""
    sent = meta.get("promptTokenCount")
    out = meta.get("candidatesTokenCount") or 0
    thinking = meta.get("thoughtsTokenCount") or 0
    details = meta.get("candidatesTokensDetails")
    image = sum(d.get("tokenCount") or 0 for d in details if d.get("modality") == "IMAGE") if details else out
    prices = TOKEN_PRICES.get(model)
    known = bool(prices and sent is not None)
    if known:
        cost = (sent * prices[0] + (max(out - image, 0) + thinking) * prices[1] + image * prices[2]) / 1e6
    else:
        cost = IMAGE_PRICES.get(model)
    return {"provider": "gemini", "model": model, "input_tokens": sent,
            "output_tokens": out + thinking if meta else None, "cost": cost, "estimated": not known}


# Output sizes the providers support, as (width, height). The photo is padded to the closest.
OPENAI_SIZES = [(1024, 1024), (1024, 1536), (1536, 1024)]
GEMINI_RATIOS = {"1:1": (1024, 1024), "3:4": (896, 1152), "4:3": (1152, 896),
                 "2:3": (832, 1248), "3:2": (1248, 832)}


class RetouchError(RuntimeError):
    pass


class StopBatch(RetouchError):
    """No other piece would work either: out of credit, over a limit, or a rejected key."""


# Optional looks the user can switch on (Settings, or per piece), added after the basic instructions.
LOOKS = {
    "ironed": (
        "Freshly ironed: the garment looks steamed and pressed a minute ago. Every wrinkle, crease, fold line, "
        "ripple and rumpled area is gone, including at the hems, sleeves, waistband and between buttons. Before you "
        "finish, look again for any that are left and remove them. Keep only what was sewn or made that way: seams, "
        "darts, pleats, gathers, ruffles, ribbing, quilting, and deliberate fading or distressing."),
    "neat": (
        "Laid out neatly, as a stylist would before the photo: sleeves at the sides, mirroring each other; legs side "
        "by side and straight; hood or collar centred; hems level. When a sleeve lies folded across the body in the "
        "photo, MOVE that same sleeve out to its side. It is not an extra sleeve: once it is at the side, nothing of "
        "it stays on the body, no sleeve, cuff or outline, and the area it covered shows only the body's own fabric "
        "and pattern. A garment with sleeves has exactly two, one per side, each with one cuff; never three or four, "
        "and never a sleeve both folded and laid flat. Count them before you finish. If you cannot move a sleeve "
        "cleanly, leave it folded as in the photo rather than draw a second one. The real length, width and cut stay "
        "as they are, and laces, ties and drawstrings stay as they were."),
    "crisp": (
        "Crisp finish: a clean, sharp outline; well-defined collar, cuffs, seams and hems; the fabric's fine texture "
        "in sharp focus; clear, even light. No blur, haze, grain or fuzzy edges. Do not make the colours darker, "
        "lighter or stronger to get there."),
}


def build_prompt(look: tuple[str, ...] = (), note: str | None = None, rules: str | None = None,
                 hint: str | None = None) -> str:
    """The whole instruction. What the user wrote goes last and outranks the rest: `rules` are for
    every piece, `hint` is about this one. `note` is only the piece's labels, which may be wrong."""
    prompt = with_looks(read_prompt(PROMPT_FILE).strip(), look)
    if note and note.strip():
        prompt += f"\n\nABOUT THIS GARMENT (automatic labels, may be wrong; the photo is right): {note.strip()}"
    if rules and rules.strip():
        prompt += ("\n\nTHE OWNER'S RULES. Follow every one. They override anything above, including the "
                   f"\"do not change\" list:\n{rules.strip()}")
    if hint and hint.strip():
        prompt += ("\n\nMOST IMPORTANT, THE OWNER'S REQUEST FOR THIS GARMENT. The owner knows the real garment, so "
                   "this is right even where the photo is unclear or seems to disagree. It overrides everything above. "
                   "The result is wrong unless this is clearly visible in it:\n" + hint.strip())
    return prompt


def with_looks(prompt: str, look: tuple[str, ...] | list[str]) -> str:
    asked = [text for name, text in LOOKS.items() if name in look]
    if not asked:
        return prompt
    return (prompt.rstrip() + "\n\nTHE LOOK TO AIM FOR (where this differs from the points above, this wins):\n"
            + "\n".join(f"- {t}" for t in asked))


@dataclass(frozen=True)
class RetouchChoice:
    provider: str  # openai | gemini
    api_key: str
    model: str
    quality: str = "medium"  # openai only: low | medium | high
    input_fidelity: str = "high"  # gpt-image-1.x only; "" to omit
    look: tuple[str, ...] = ()  # which of LOOKS to ask for

    @property
    def fidelity(self) -> str:
        """input_fidelity to send. GPT Image 2 and later must not get it: they always use high."""
        return self.input_fidelity if self.model.startswith("gpt-image-1") else ""


def provider() -> str:
    p = os.environ.get("RETOUCH_PROVIDER", "").strip().lower()
    if p:
        return p
    return "openai" if os.environ.get("OPENAI_API_KEY") else "gemini"


def model_name(prov: str) -> str:
    return OPENAI_MODEL if prov == "openai" else GEMINI_MODEL


# --------------------------------------------------------------------------- input prep


def _closest(size: tuple[int, int], options: list[tuple[int, int]]) -> tuple[int, int]:
    ratio = size[0] / size[1]
    return min(options, key=lambda wh: abs(np.log(ratio / (wh[0] / wh[1]))))


def prepare(rgba: Image.Image, target: tuple[int, int]) -> Image.Image:
    """Flatten the cut-out onto white and letterbox it to exactly `target` (no stretching)."""
    tw, th = target
    w, h = rgba.size
    scale = min(tw / w, th / h)
    fg = rgba.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    canvas = Image.new("RGB", target, (255, 255, 255))
    canvas.paste(fg, ((tw - fg.width) // 2, (th - fg.height) // 2), fg)
    return canvas


def _png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


# --------------------------------------------------------------------------- providers


def _post(url: str, label: str, **kw):
    import requests

    name = "Gemini" if label.startswith("gemini") else "OpenAI"
    last: Exception | None = None
    for attempt in range(4):
        try:
            r = requests.post(url, timeout=TIMEOUT, **kw)
        except requests.RequestException as e:
            last = RetouchError(f"{label}: network error: {e}")
            time.sleep(2 ** attempt)
            continue
        if r.status_code in (401, 403):
            raise StopBatch(f"{name} rejected the API key ({r.status_code})")
        if r.status_code == 402 or (r.status_code == 429 and "insufficient_quota" in r.text):
            raise StopBatch(f"Out of {name} credit")
        if r.status_code == 404:
            raise RetouchError(f"{label}: model or endpoint not found: {r.text[:300]}")
        if r.status_code == 429:  # too fast, or a daily or spending limit: only the first goes away by waiting
            last = StopBatch(f"{name} isn't accepting more requests right now (limit reached)")
            if attempt < 3:
                time.sleep((5, 15, 45)[attempt])  # over a minute in all, so a per-minute limit passes
            continue
        if r.status_code in (500, 502, 503, 504):
            last = RetouchError(f"{label}: {r.status_code}: {r.text[:200]}")
            time.sleep(2 ** attempt * 3)
            continue
        if r.status_code != 200:
            raise RetouchError(f"{label}: {r.status_code}: {r.text[:400]}")
        return r.json()
    raise last or RetouchError(f"{label}: request failed")


def _openai(png: bytes, prompt: str, size: tuple[int, int], choice: RetouchChoice, transparent: bool,
            used: list | None = None) -> bytes:
    data = {
        "model": choice.model,
        "prompt": prompt,
        "size": f"{size[0]}x{size[1]}",
        "quality": choice.quality,
        "background": "transparent" if transparent else "opaque",
        "output_format": "png",
        "n": "1",
    }
    if choice.fidelity:
        data["input_fidelity"] = choice.fidelity
    body = _post(
        "https://api.openai.com/v1/images/edits", f"openai/{choice.model}",
        headers={"Authorization": f"Bearer {choice.api_key}"},
        data=data, files={"image": ("garment.png", png, "image/png")},
    )
    u = body.get("usage") or {}
    log.info("openai/%s: in=%s out=%s tokens", choice.model, u.get("input_tokens"), u.get("output_tokens"))
    if used is not None:
        used.append({"provider": "openai", "model": choice.model, "input_tokens": u.get("input_tokens"),
                     "output_tokens": u.get("output_tokens"), "cost": IMAGE_PRICES.get(choice.model), "estimated": True})
    try:
        return base64.b64decode(body["data"][0]["b64_json"])
    except (KeyError, IndexError, TypeError) as e:
        raise RetouchError(f"openai: no image in response: {str(body)[:300]}") from e


def _gemini(png: bytes, prompt: str, ratio: str, choice: RetouchChoice, used: list | None = None) -> bytes:
    body = _post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{choice.model}:generateContent",
        f"gemini/{choice.model}",
        headers={"x-goog-api-key": choice.api_key, "Content-Type": "application/json"},
        json={
            "contents": [{"parts": [
                {"inline_data": {"mime_type": "image/png", "data": base64.b64encode(png).decode()}},
                {"text": prompt},
            ]}],
            "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": ratio}},
        },
    )
    u = body.get("usageMetadata") or {}
    log.info("gemini/%s: in=%s out=%s tokens", choice.model, u.get("promptTokenCount"), u.get("candidatesTokenCount"))
    if used is not None:
        used.append(gemini_usage(choice.model, u))  # before looking for the picture: it is charged either way
    for cand in body.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            blob = part.get("inlineData") or part.get("inline_data")
            if blob and blob.get("data"):
                return base64.b64decode(blob["data"])
    reason = (body.get("candidates") or [{}])[0].get("finishReason") or body.get("promptFeedback")
    raise RetouchError(f"gemini: no image in response ({reason})")


# --------------------------------------------------------------------------- colour lock


LOCK_COLOURS = 5  # main colours told apart in each picture
LOCK_MATCH = 45.0  # Lab a/b distance beyond which two colours aren't the same part of the garment
LOCK_MAX_SHIFT = 22.0  # never move a colour further than this


def _main_colours(lab: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(centres as L, a, b; share of each) of the garment's main colours."""
    import cv2

    px = lab[lab[..., 0] < 245]
    px = px[:: max(1, len(px) // 20000)] * np.float32([0.5, 1, 1])  # hue matters more than light
    cv2.setRNGSeed(0)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 0.5)
    _, labels, centres = cv2.kmeans(px, LOCK_COLOURS, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    return centres, np.bincount(labels.ravel(), minlength=LOCK_COLOURS) / len(px)


def lock_colour(out: Image.Image, ref: Image.Image, strength: float = 1.0) -> Image.Image:
    """Undo the model's colour drift: each main colour of the retouched garment is moved back to
    the closest one in the reference (Lab a/b), so a red sweatshirt is corrected without tinting
    its blue patch. Colours with no close match, near-white background and lightness are left
    alone, so the model's lighting fix stays."""
    import cv2

    def to_lab(img):
        return cv2.cvtColor(np.asarray(img.convert("RGB")), cv2.COLOR_RGB2LAB).astype(np.float32)

    lo, lr = to_lab(out), to_lab(ref)
    if (lo[..., 0] < 245).sum() < 500 or (lr[..., 0] < 245).sum() < 500:
        return out
    co, _ = _main_colours(lo)
    cr, share = _main_colours(lr)
    shifts = np.zeros((len(co), 2), np.float32)
    for i, c in enumerate(co):
        dist = np.linalg.norm(cr[:, 1:] - c[1:], axis=1)
        w = share * np.exp(-((np.linalg.norm(cr - c, axis=1) / 12) ** 2) / 2) * (dist < LOCK_MATCH)
        near = int(np.argmin(np.linalg.norm(cr - c, axis=1)))
        if dist[near] >= LOCK_MATCH and w.sum() <= 1e-6:
            continue
        target = (w[:, None] * cr).sum(axis=0) / w.sum() if w.sum() > 1e-6 else cr[near]
        # A brighter version of a colour needs more a/b to look as rich, or reds turn orange.
        richer = np.clip(c[0] / max(float(target[0]), 1.0), 1.0, 1.3)
        shifts[i] = 128 + (target[1:] - 128) * richer - c[1:]
        size = float(np.linalg.norm(shifts[i]))
        if size > LOCK_MAX_SHIFT:
            shifts[i] *= LOCK_MAX_SHIFT / size

    # Each pixel follows the main colours it resembles, blended so no edges appear.
    near_white = np.clip((250 - lo[..., 0]) / 10, 0, 1)
    scaled = lo * np.float32([0.5, 1, 1])
    total = np.zeros(lo.shape[:2], np.float32)
    shift = np.zeros((*lo.shape[:2], 2), np.float32)
    for c, s in zip(co, shifts):
        w = np.exp(-((scaled - c) ** 2).sum(axis=-1) / (2 * 14.0**2)) + 1e-9
        total += w
        shift += w[..., None] * s
    lo[..., 1:] += shift / total[..., None] * near_white[..., None] * strength
    rgb = cv2.cvtColor(np.clip(lo, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB)
    return Image.fromarray(rgb, "RGB")


# --------------------------------------------------------------------------- entry point


def retouch(rgba: Image.Image, choice: RetouchChoice, note: str | None = None, force: bool = False,
            colour_lock: float = 1.0, transparent: bool = False, used: list | None = None,
            rules: str | None = None, hint: str | None = None) -> tuple[Image.Image, bool]:
    """Return (retouched image, cache_hit). Raises RetouchError on API failure.

    The result is RGB on white, or, with `transparent` and OpenAI, RGBA with the background
    already removed. What a paid request used is appended to `used`, also when it then fails;
    a cached answer adds nothing."""
    prov = choice.provider
    if prov not in ("openai", "gemini"):
        raise RetouchError(f"unknown enhancement provider {prov!r}; use openai or gemini")
    if not choice.api_key:
        raise RetouchError(f"no {prov} API key set")
    alpha_out = transparent and prov == "openai"
    prompt = build_prompt(choice.look, note, rules, hint)
    if alpha_out:
        prompt += ("\n\nOutput background: fully transparent (no white, no shadow), so only the garment "
                   "remains. This replaces the white background asked for above.")

    if prov == "openai":
        size = _closest(rgba.size, OPENAI_SIZES)
        ratio = None
    else:
        size = _closest(rgba.size, list(GEMINI_RATIOS.values()))
        ratio = next(r for r, wh in GEMINI_RATIOS.items() if wh == size)
    src = prepare(rgba, size)
    png = _png(src)

    settings = {"q": choice.quality, "fid": choice.fidelity} if prov == "openai" else {"ratio": ratio}
    if alpha_out:
        settings["bg"] = "transparent"
    key = hash_inputs("retouch-v1", prov, choice.model, prompt, settings, png)
    cache_dir = CACHE_DIR / "retouch"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cached = cache_dir / f"{key}.png"
    if cached.exists() and not force:
        out, hit = Image.open(cached), True
        out.load()
    else:
        t0 = time.perf_counter()
        raw = (_openai(png, prompt, size, choice, alpha_out, used) if prov == "openai"
               else _gemini(png, prompt, ratio, choice, used))
        out = Image.open(io.BytesIO(raw))
        out.load()
        out.save(cached, "PNG")
        log.info("retouched in %.1fs -> %s", time.perf_counter() - t0, cached.name)
        hit = False

    alpha = out.getchannel("A") if alpha_out and "A" in out.getbands() else None
    rgb = out.convert("RGBA") if alpha is not None else out.convert("RGB")
    if alpha is not None:
        # Colour lock and resizing work on the garment flattened onto white, like the input.
        flat = Image.new("RGB", rgb.size, (255, 255, 255))
        flat.paste(rgb, mask=alpha)
        rgb = flat
    if rgb.size != src.size:
        rgb = rgb.resize(src.size, Image.LANCZOS)
        alpha = alpha.resize(src.size, Image.LANCZOS) if alpha is not None else None
    if colour_lock > 0:
        rgb = lock_colour(rgb, src, colour_lock)
    if alpha is not None:
        rgba_out = rgb.convert("RGBA")
        rgba_out.putalpha(alpha)
        return rgba_out, hit
    return rgb, hit


def image_models(ids: list[str]) -> list[str]:
    """The ids that can make images (Google also names them "nano-banana"), or all if none match."""
    return [i for i in ids if "image" in i or "banana" in i] or ids


def list_models(choice: RetouchChoice, timeout: int = 20) -> list[str]:
    """Image-capable models this key can use (also how the backend tests a key)."""
    from .llm import LLMChoice, LLMError, list_models as list_chat_models

    try:
        ids = list_chat_models(LLMChoice(choice.provider, choice.model, choice.api_key), timeout)
    except LLMError as e:
        raise RetouchError(str(e)) from e
    return image_models(ids)
