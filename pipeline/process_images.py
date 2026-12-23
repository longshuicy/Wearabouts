"""Photo -> cleaned garment cut-out with no background (the backend's "process" job).

Steps: EXIF orient -> white balance (illuminant estimated from the whole photo, background
included) -> background removal (rembg / BiRefNet, local) -> optional rotation -> crop to the
alpha bounding box with even padding -> brightness/contrast finish on lightness -> cleanup
(small dark specks on light areas inpainted, near-whites pulled to white) -> colour boost that
leaves whites and greys alone. `save_sizes` then writes 1200 px and 480 px transparent WebPs.

Optional AI enhancement of the result lives in retouch.py.
"""

from __future__ import annotations

import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from .common import get_logger

log = get_logger("process_images")

PIPELINE_VERSION = 4  # bump to invalidate the image cache when processing logic changes
LARGE_EDGE = 1200
SMALL_EDGE = 480
WORK_EDGE = 2400  # downscale huge phone photos before background removal (speed)
ALPHA_THRESHOLD = 16  # alpha below this is treated as background for bbox / stats
WEBP_QUALITY = 88

_HEIF_OK: bool | None = None
_SESSION = None


# --------------------------------------------------------------------------- setup


def enable_heif() -> bool:
    """Register the HEIC/HEIF opener if pillow-heif is installed."""
    global _HEIF_OK
    if _HEIF_OK is None:
        try:
            from pillow_heif import register_heif_opener

            register_heif_opener()
            _HEIF_OK = True
        except ImportError:
            _HEIF_OK = False
    return _HEIF_OK


def get_session(model: str):
    """Create the rembg session once. Imported lazily so other stages don't need rembg."""
    global _SESSION
    if _SESSION is None:
        try:
            from rembg import new_session
        except ImportError:
            sys.exit(
                "error: rembg is not installed. Run `make setup` (or `pip install rembg`), "
                "or pass --no-rembg to skip background removal."
            )
        log.info("loading rembg model %s (first run downloads weights)...", model)
        t0 = time.perf_counter()
        _SESSION = new_session(model)
        log.info("model ready in %.1fs", time.perf_counter() - t0)
    return _SESSION


# --------------------------------------------------------------------------- image ops


def load_oriented(path: Path) -> Image.Image:
    img = Image.open(path)
    img = ImageOps.exif_transpose(img)
    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
    return img


def downscale(img: Image.Image, edge: int) -> Image.Image:
    if max(img.size) <= edge:
        return img
    img = img.copy()
    img.thumbnail((edge, edge), Image.LANCZOS)
    return img


def remove_background(img: Image.Image, session) -> Image.Image:
    from rembg import remove

    out = remove(img.convert("RGB"), session=session)
    return out.convert("RGBA")


def binary_mask(rgba: Image.Image) -> Image.Image:
    return rgba.getchannel("A").point(lambda a: 255 if a >= ALPHA_THRESHOLD else 0)


def crop_to_content(rgba: Image.Image, padding: float) -> Image.Image:
    """Crop to the alpha bbox, then pad evenly on all sides (padding = fraction of longer side)."""
    alpha = rgba.getchannel("A")
    # Zero out faint alpha noise so stray specks don't inflate the bbox.
    clean_alpha = alpha.point(lambda a: a if a >= ALPHA_THRESHOLD else 0)
    rgba = rgba.copy()
    rgba.putalpha(clean_alpha)
    bbox = clean_alpha.getbbox()
    if bbox:
        rgba = rgba.crop(bbox)
    w, h = rgba.size
    pad = max(1, round(max(w, h) * padding))
    canvas = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    canvas.paste(rgba, (pad, pad))
    return canvas


def _srgb_to_linear(x: np.ndarray) -> np.ndarray:
    x = x / 255.0
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def _linear_to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055) * 255.0


# The light measured in typical indoor photos (warm bulbs), for cut-outs whose own was never saved.
TYPICAL_LIGHT = (0.81, 1.0, 1.45)


def measure_light(img: Image.Image) -> np.ndarray:
    """Per-channel gains that fully neutralize the light source (e.g. warm indoor bulbs).

    Measured on the WHOLE photo, background included, because the background is lit by the
    same light and gives the neutral reference a cut-out garment lacks. Uses the brighter,
    least-colorful pixels (sheets, walls, white soles) as the reference; clipped pixels are
    ignored. Gains are anchored on green; `wb_gains` softens and clamps them.
    """
    small = img.convert("RGB").copy()
    small.thumbnail((512, 512))
    lin = _srgb_to_linear(np.asarray(small, dtype=np.float64)).reshape(-1, 3)
    unclipped = lin.max(axis=1) < 0.98
    if unclipped.sum() < 100:
        return np.ones(3)
    lum = lin @ np.array([0.2126, 0.7152, 0.0722])
    bright = lin[unclipped & (lum > np.quantile(lum[unclipped], 0.6))]
    if not len(bright):  # one flat colour: nothing to measure
        return np.ones(3)
    chroma = np.abs(bright / np.maximum(bright.mean(axis=1, keepdims=True), 1e-6) - 1).max(axis=1)
    ref = bright[chroma <= np.quantile(chroma, 0.5)].mean(axis=0)
    gains = ref.mean() / np.maximum(ref, 1e-6)
    return gains / gains[1]


def wb_gains(measured, strength: float) -> np.ndarray:
    return np.clip(1 + (np.asarray(measured, dtype=np.float64) - 1) * strength, 0.6, 1.6)


def estimate_wb_gains(img: Image.Image, strength: float = 0.85) -> np.ndarray:
    return wb_gains(measure_light(img), strength)


def apply_wb(img: Image.Image, gains: np.ndarray) -> Image.Image:
    rgb = np.asarray(img.convert("RGB"), dtype=np.float64)
    out = _linear_to_srgb(_srgb_to_linear(rgb) * gains).astype(np.uint8)
    return Image.fromarray(out, "RGB")


def finish(rgba: Image.Image, white: int = 248, contrast: float = 0.22, denoise: int = 2) -> Image.Image:
    """Clean, bright "studio" finish.

    Contrast works on the L channel of Lab, so stretching it doesn't push hue (a plain RGB
    stretch made warm garments look more yellow). Levels are measured on garment pixels:
    highlights go to `white`, and dark garments are not crushed. Then an S-curve and optional
    light denoising (higher values smear fabric texture).

    Colour is boosted separately, after cleanup: see `vivid`.
    """
    import cv2

    alpha = np.asarray(rgba.getchannel("A"))
    rgb = np.asarray(rgba.convert("RGB"))
    if denoise > 0:
        rgb = cv2.fastNlMeansDenoisingColored(rgb, None, denoise, denoise, 7, 21)
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    L = lab[..., 0]
    garment = alpha > 128
    if garment.sum() > 100:
        lo, hi = np.percentile(L[garment], 0.5), np.percentile(L[garment], 99.5)
        lo_target = min(lo, 35.0) * 0.6
        L = (L - lo) / max(hi - lo, 1.0) * (white - lo_target) + lo_target
    t = np.clip(L / 255.0, 0, 1)
    t = t + contrast * (t - 0.5) * (1 - np.abs(2 * t - 1))
    lab[..., 0] = np.clip(t * 255.0, 0, 255)
    out = Image.fromarray(cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2RGB), "RGB").convert("RGBA")
    out.putalpha(rgba.getchannel("A"))
    return out


def vivid(rgba: Image.Image, saturation: float = 1.4, vibrance: float = 0.6) -> Image.Image:
    """Richer colour without blotches or tinted whites. Runs last, after cleanup: run before
    it, the boosted marl made `remove_spots` read dark strands as dirt and smear them.

    Scales Lab chroma (a, b) by `saturation`. How much each pixel gets is decided from the
    *local* colour (chroma blurred over a few pixels), not the pixel alone, so a two-tone knit
    gets one even lift instead of only its coloured strands. Near-neutral areas (whites,
    greys) are left alone. `vibrance` adds up to that much extra for muted colours (oatmeal,
    mauve, faded denim), tapering to none for strong ones so reds don't clip.
    """
    import cv2

    if saturation == 1.0:
        return rgba
    rgb = np.asarray(rgba.convert("RGB"))
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    a, b = lab[..., 1] - 128.0, lab[..., 2] - 128.0
    local = np.hypot(cv2.GaussianBlur(a, (0, 0), 10), cv2.GaussianBlur(b, (0, 0), 10))
    w = np.clip((local - 4.0) / 10.0, 0, 1)
    w = w * w * (3 - 2 * w)
    muted = 1.0 - np.clip(local / 50.0, 0, 1)
    k = 1.0 + (saturation - 1.0) * w * (1.0 + vibrance * muted)
    lab[..., 1] = np.clip(128.0 + a * k, 0, 255)
    lab[..., 2] = np.clip(128.0 + b * k, 0, 255)
    out = Image.fromarray(cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2RGB), "RGB").convert("RGBA")
    out.putalpha(rgba.getchannel("A"))
    return out


def remove_spots(rgba: Image.Image, max_frac: float = 0.012, light_min: int = 140, strength: int = 18) -> Image.Image:
    """Inpaint small dark specks on light surfaces (dirt on soles, lint, small marks).

    A morphological close shows what the surface would look like without dark specks; pixels
    much darker than that, on a light, low-color surface, inside the garment, become the
    inpaint mask. Connected regions bigger than a speck are left alone (they're design, not
    dirt), so logos, laces and seams survive.
    """
    import cv2

    rgb = np.asarray(rgba.convert("RGB")).copy()
    alpha = np.asarray(rgba.getchannel("A"))
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    L = lab[..., 0]
    k = max(5, int(max(L.shape) * max_frac)) | 1
    closed = cv2.morphologyEx(L, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    darker = closed.astype(np.int16) - L.astype(np.int16)
    chroma = np.hypot(lab[..., 1].astype(np.float32) - 128, lab[..., 2].astype(np.float32) - 128)
    inner = cv2.erode((alpha > 200).astype(np.uint8), np.ones((9, 9), np.uint8))
    mask = ((darker > strength) & (closed > light_min) & (chroma < 28) & (inner > 0)).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    small = np.zeros(n, dtype=bool)
    small[1:] = stats[1:, cv2.CC_STAT_AREA] <= k * k * 0.6
    mask = cv2.dilate(small[labels].astype(np.uint8), np.ones((3, 3), np.uint8))
    if not mask.any():
        return rgba
    out = Image.fromarray(cv2.inpaint(rgb, mask * 255, 5, cv2.INPAINT_TELEA), "RGB").convert("RGBA")
    out.putalpha(rgba.getchannel("A"))
    return out


def clean_whites(rgba: Image.Image, l_min: int = 175, c_max: float = 12.0, lift: float = 0.5) -> Image.Image:
    """Pull dingy near-whites (soles, laces, mesh) toward clean white.

    Only very low-color, bright pixels are affected; `c_max` is kept low so cream and ivory
    garments keep their warmth. Use --no-clean for a photo where this goes too far.
    """
    import cv2

    lab = cv2.cvtColor(np.asarray(rgba.convert("RGB")), cv2.COLOR_RGB2LAB).astype(np.float32)
    L, a, b = lab[..., 0], lab[..., 1] - 128, lab[..., 2] - 128
    w = np.clip((L - l_min) / 40, 0, 1) * np.clip((c_max - np.hypot(a, b)) / c_max, 0, 1)
    w = cv2.GaussianBlur(w, (0, 0), 2) * lift
    lab[..., 1] = 128 + a * (1 - w)
    lab[..., 2] = 128 + b * (1 - w)
    lab[..., 0] = L + (250 - L) * w * 0.6
    rgb = cv2.cvtColor(np.clip(lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2RGB)
    out = Image.fromarray(rgb, "RGB").convert("RGBA")
    out.putalpha(rgba.getchannel("A"))
    return out


def sharpen(img: Image.Image) -> Image.Image:
    return img.filter(ImageFilter.UnsharpMask(radius=1.0, percent=60, threshold=2))


def resize_longest(img: Image.Image, edge: int) -> Image.Image:
    w, h = img.size
    scale = edge / max(w, h)
    if scale >= 1:  # never upscale; small sources keep their native size
        return img
    return img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)


def save_webp(img: Image.Image, path: Path, method: int = 6) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.webp")
    img.save(tmp, "WEBP", quality=WEBP_QUALITY, method=method)
    tmp.replace(path)


# --------------------------------------------------------------------------- driver


@dataclass(frozen=True)
class ProcessOptions:
    """Image processing settings; the defaults are the tested ones ."""

    model: str = "birefnet-general"  # rembg model
    padding: float = 0.06
    rembg: bool = True
    wb: bool = True
    wb_strength: float = 0.85
    finish: bool = True
    clean: bool = True
    white: int = 248
    contrast: float = 0.22
    denoise: int = 2
    saturation: float = 1.4
    vibrance: float = 0.6

    @classmethod
    def for_light(cls, light: str = "auto", **kw) -> "ProcessOptions":
        """Options for how a photo was lit: "auto" evens out what it measures, "yellow" corrects
        warm bulbs harder, "off" keeps the colours as photographed."""
        if light == "off":
            return cls(wb=False, **kw)
        return cls(wb_strength=1.3, **kw) if light == "yellow" else cls(**kw)

    def cache_params(self, rotate: float = 0) -> dict:
        return {"v": PIPELINE_VERSION, **asdict(self), "rotate": rotate}


def cutout(src: Path, opts: ProcessOptions = ProcessOptions(), rotate: float = 0) -> tuple[Image.Image, list | None]:
    """Photo -> cleaned, cropped garment cut-out (RGBA, before resize/sharpen) and the white
    balance gains used. Raises RuntimeError when no garment is found."""
    img = downscale(load_oriented(src), WORK_EDGE)
    wb = None
    if opts.wb:
        gains = estimate_wb_gains(img, opts.wb_strength)
        img = apply_wb(img, gains)
        wb = [round(float(g), 3) for g in gains]
    rgba = remove_background(img, get_session(opts.model)) if opts.rembg else img.convert("RGBA")
    if binary_mask(rgba).getbbox() is None:
        raise RuntimeError("background removal left an empty image (no garment detected)")
    if rotate:
        rgba = rgba.rotate(rotate, resample=Image.BICUBIC, expand=True)  # counter-clockwise degrees
    rgba = crop_to_content(rgba, opts.padding)
    if opts.finish:
        rgba = finish(rgba, opts.white, opts.contrast, opts.denoise)
    if opts.clean:
        rgba = clean_whites(remove_spots(rgba))
    if opts.finish:
        rgba = vivid(rgba, opts.saturation, opts.vibrance)
    return rgba, wb


def relight(rgba: Image.Image, before: str, after: str, measured=None) -> Image.Image:
    """Change a finished cut-out from one light setting to another, without the photo: undo the
    correction it was made with and apply the new one. `measured` is the photo's `measure_light`."""
    def gains(light: str) -> np.ndarray:
        o = ProcessOptions.for_light(light)
        return wb_gains(measured or TYPICAL_LIGHT, o.wb_strength) if o.wb else np.ones(3)

    if before == after:
        return rgba
    out = apply_wb(rgba, gains(after) / gains(before)).convert("RGBA")
    out.putalpha(rgba.getchannel("A"))
    return out


def save_sizes(rgba: Image.Image, large: Path, small: Path, sharpen_output: bool = True) -> None:
    """Write the 1200 px and 480 px transparent WebPs."""
    post = sharpen if sharpen_output else (lambda im: im)
    save_webp(post(resize_longest(rgba, LARGE_EDGE)), large)
    save_webp(post(resize_longest(rgba, SMALL_EDGE)), small)
