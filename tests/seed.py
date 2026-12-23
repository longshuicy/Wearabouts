"""A tiny wardrobe written straight into a test database (pieces, photos, images, looks)."""

from __future__ import annotations

import shutil
from pathlib import Path

from PIL import Image
from sqlmodel import Session

from pipeline.common import sha256_file

from backend import storage
from backend.db import make_engine, migrate
from backend.models import Analysis, Garment, Outfit, OutfitGarment, Photo
from backend.settings import Settings


def write_webp(path: Path, colour: tuple[int, int, int, int], size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", (size, size), colour).save(path, "WEBP")


def store_image_pair(settings: Settings, gid: str, large: Path, small: Path) -> str:
    image_hash = sha256_file(large)[:storage.HASH_LEN]
    settings.images_dir.mkdir(parents=True, exist_ok=True)
    for src, dest in zip((large, small), storage.image_files(settings, gid, image_hash)):
        shutil.copy2(src, dest)
    return image_hash


def seed_wardrobe(settings: Settings, tmp: Path) -> None:
    """img-0001 grey tee (material corrected by you, reviewed), img-0002 jeans (rotated 10°,
    not reviewed), img-0003 loafers (no photo, no image); looks "easy" (all
    three) and "solo"; an analysis."""
    migrate(settings)
    write_webp(tmp / "src" / "tee.webp", (200, 200, 200, 255), 40)
    write_webp(tmp / "src" / "tee.480.webp", (200, 200, 200, 255), 16)
    write_webp(tmp / "src" / "jeans.webp", (20, 30, 90, 255), 40)
    tee_hash = store_image_pair(settings, "img-0001", tmp / "src" / "tee.webp", tmp / "src" / "tee.480.webp")
    jeans_hash = store_image_pair(settings, "img-0002", tmp / "src" / "jeans.webp", tmp / "src" / "jeans.webp")
    engine = make_engine(settings)
    with Session(engine) as db:
        db.add(Garment(id="img-0001", position=0, status="ready", reviewed=True, image_hash=tee_hash,
                       inferred={"name": "Grey tee", "category": "top", "material": "polyester"},
                       user_fields={"material": "cotton"}))
        db.add(Garment(id="img-0002", position=1, status="ready", reviewed=False, image_hash=jeans_hash,
                       inferred={"name": "Jeans", "category": "bottom"}, image_settings={"rotate": 10}))
        db.add(Garment(id="img-0003", position=2, status="ready", reviewed=False,
                       inferred={"name": "Loafers", "category": "shoes"}))
        for gid in ("img-0001", "img-0002"):
            photo = tmp / "src" / f"{gid}.jpg"
            Image.new("RGB", (8, 8), (1, 2, 3)).save(photo, "JPEG")
            sha, rel = storage.store_original(settings, gid, photo.read_bytes(), ".jpg")
            db.add(Photo(garment_id=gid, sha256=sha, path=rel))
        db.flush()
        looks = {"easy": ["img-0001", "img-0002", "img-0003"], "solo": ["img-0001"]}
        for pos, (oid, gids) in enumerate(looks.items()):
            db.add(Outfit(id=oid, position=pos, data={"name": oid.title(), "garments": gids, "facets": {}}))
            db.flush()
            for gid in gids:
                db.add(OutfitGarment(outfit_id=oid, garment_id=gid))
        db.add(Analysis(id=1, data={"version": 1, "stats": {"garments": 3}}))
        db.commit()
    engine.dispose()
