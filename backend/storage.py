"""File layout under the data dir.

data/originals/<garment-id>/<sha256>.<ext>   uploaded photos, never modified
data/images/<garment-id>.<hash>.webp          basic cut-out, 1200 px (+ .480.webp)
data/images/<garment-id>.<hash>.ai.webp       AI-enhanced cut-out (+ .ai.480.webp)

The hash in an image filename is the first 12 hex chars of the large file's SHA-256, so a URL
always names one exact image and can be cached forever.
"""

from __future__ import annotations

import os
import re
import shutil
import tempfile
from pathlib import Path

from pipeline.common import sha256_bytes, sha256_file

from .settings import Settings

HASH_LEN = 12
# <id>.<hash>[.ai][.480].webp; ids are lowercase kebab-case.
MEDIA_NAME = re.compile(r"^[a-z0-9][a-z0-9-]*\.[0-9a-f]{%d}(\.ai)?(\.480)?\.webp$" % HASH_LEN)


def image_name(garment_id: str, image_hash: str, enhanced: bool = False, small: bool = False) -> str:
    return f"{garment_id}.{image_hash}{'.ai' if enhanced else ''}{'.480' if small else ''}.webp"


def media_url(garment_id: str, image_hash: str | None, enhanced: bool = False) -> str | None:
    """Relative URL the web app uses for the large image; it derives .480 itself."""
    if not image_hash:
        return None
    return f"media/garments/{image_name(garment_id, image_hash, enhanced)}"


def store_original(settings: Settings, garment_id: str, data: bytes, suffix: str) -> tuple[str, str]:
    digest = sha256_bytes(data)
    dest_dir = settings.originals_dir / garment_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / f"{digest}{suffix.lower()}"
    if not dest.exists():
        dest.write_bytes(data)
    return digest, str(dest.relative_to(settings.data_dir))


def save_processed(settings: Settings, garment_id: str, rgba, enhanced: bool = False) -> str:
    """Write a cut-out (PIL RGBA) as the 1200 px + 480 px WebPs under hashed names; return the hash."""
    from pipeline.process_images import save_sizes

    settings.images_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=settings.images_dir) as tmp:
        large, small = Path(tmp) / "large.webp", Path(tmp) / "small.webp"
        save_sizes(rgba, large, small)
        image_hash = sha256_file(large)[:HASH_LEN]
        os.replace(large, settings.images_dir / image_name(garment_id, image_hash, enhanced))
        os.replace(small, settings.images_dir / image_name(garment_id, image_hash, enhanced, small=True))
    return image_hash


def turn_image(settings: Settings, garment_id: str, image_hash: str, degrees: float, enhanced: bool = False) -> str:
    """Rotate a saved image (counter-clockwise) as it is: no new cut-out, no AI, no extra
    sharpening. Returns the new hash; the caller removes the old files."""
    from PIL import Image

    from pipeline.process_images import ProcessOptions, crop_to_content

    turned = []
    for src in image_files(settings, garment_id, image_hash, enhanced):
        with Image.open(src) as im:
            out = im.convert("RGBA").rotate(degrees, resample=Image.BICUBIC, expand=True)
        if degrees % 90:  # tilted: the corners left new empty space
            out = crop_to_content(out, ProcessOptions().padding)
        turned.append(out)
    return _save_sizes_as_is(settings, garment_id, *turned, enhanced=enhanced)


def relight_image(settings: Settings, garment_id: str, image_hash: str, made: dict, light: str, rotate: float,
                  measured: list | None, base: dict | None) -> tuple[str, dict]:
    """The cut-out for another light setting (and rotation), made from the cut-out: the photo isn't
    needed. `made` is the light and rotation of the current image. The first change keeps a copy of
    it, and later ones start from that copy, so switching back and forth never wears the picture
    down. Returns the new hash and what the copy was made with."""
    from PIL import Image

    from pipeline.process_images import SMALL_EDGE, ProcessOptions, crop_to_content, relight, resize_longest

    copy = settings.originals_dir / garment_id / "cutout.webp"
    if not base or not copy.exists():
        copy.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(image_files(settings, garment_id, image_hash)[0], copy)
        base = made
    with Image.open(copy) as im:
        out = relight(im.convert("RGBA"), base["light"], light, measured)
    if turn := (rotate - base["rotate"]) % 360:
        out = out.rotate(turn, resample=Image.BICUBIC, expand=True)
        if turn % 90:
            out = crop_to_content(out, ProcessOptions().padding)
    return _save_sizes_as_is(settings, garment_id, out, resize_longest(out, SMALL_EDGE), enhanced=False), base


def recolour_enhanced(settings: Settings, garment_id: str, enhanced_hash: str, image_hash: str) -> str:
    """Match the enhanced image's colours to the current cut-out, without AI. Returns the new
    hash; the caller removes the old files."""
    from PIL import Image

    from pipeline.process_images import SMALL_EDGE, resize_longest
    from pipeline.retouch import lock_colour

    def on_white(im):
        flat = Image.new("RGB", im.size, (255, 255, 255))
        flat.paste(im, mask=im.getchannel("A"))
        return flat

    with Image.open(image_files(settings, garment_id, enhanced_hash, enhanced=True)[0]) as im:
        large = im.convert("RGBA")
    with Image.open(image_files(settings, garment_id, image_hash)[0]) as im:
        ref = im.convert("RGBA")
    out = lock_colour(on_white(large), on_white(ref)).convert("RGBA")
    out.putalpha(large.getchannel("A"))
    return _save_sizes_as_is(settings, garment_id, out, resize_longest(out, SMALL_EDGE), enhanced=True)


def _save_sizes_as_is(settings: Settings, garment_id: str, large, small, enhanced: bool) -> str:
    """Save already finished images under their hash, without sharpening them again."""
    from pipeline.process_images import save_webp

    settings.images_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=settings.images_dir) as tmp:
        paths = [Path(tmp) / "large.webp", Path(tmp) / "small.webp"]
        for im, dest in zip((large, small), paths):
            save_webp(im, dest, method=4)  # 20x faster than the default, about 1% larger
        new_hash = sha256_file(paths[0])[:HASH_LEN]
        for src, dest in zip(paths, image_files(settings, garment_id, new_hash, enhanced)):
            os.replace(src, dest)
    return new_hash


def remove_image(settings: Settings, garment_id: str, image_hash: str, enhanced: bool = False) -> None:
    for p in image_files(settings, garment_id, image_hash, enhanced):
        p.unlink(missing_ok=True)


def image_files(settings: Settings, garment_id: str, image_hash: str, enhanced: bool = False) -> list[Path]:
    return [settings.images_dir / image_name(garment_id, image_hash, enhanced, small=s) for s in (False, True)]


def has_image(settings: Settings, garment_id: str, image_hash: str | None, enhanced: bool = False) -> bool:
    return bool(image_hash) and all(p.exists() for p in image_files(settings, garment_id, image_hash, enhanced))


def delete_garment_files(settings: Settings, garment_id: str) -> None:
    """Remove a garment's processed images and originals."""
    for p in settings.images_dir.glob(f"{garment_id}.*.webp"):
        if MEDIA_NAME.match(p.name) and p.name.split(".")[0] == garment_id:
            p.unlink(missing_ok=True)
    shutil.rmtree(settings.originals_dir / garment_id, ignore_errors=True)
