"""Adding, correcting and removing garments.

POST   /api/garments                  photos only (multipart "photos"), one garment per photo
PATCH  /api/garments/{id}             correct labels (they win over the AI), image settings, reviewed
PUT    /api/garments/{id}/photo       replace the photo; processes and labels again
POST   /api/garments/{id}/reprocess   ?stage=image|label|enhance (retry, re-label, re-enhance)
DELETE /api/garments/{id}             the piece, its files, and looks that contain it
Changing labels or the photo, asking for labels again and deleting answer 409 while looks are built.
GET    /api/jobs                      background work still queued or running
POST   /api/jobs/pause | /resume       hold photos that haven't started / continue them
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel
from sqlmodel import Session, delete, func, select

from pipeline.common import CATEGORIES, LAYERS, LENGTHS, SEASONS, SLEEVES, load_facets, load_occasions
from pipeline.common import load_wear_rules, occasion_ids, slugify
from pipeline.schemas import normalize_colors

from .. import ai_settings, jobs, looks, storage, wardrobe
from ..models import AppSetting, Garment, Job, Outfit, OutfitGarment, Photo, utcnow
from ..settings import Settings
from .deps import get_session, get_settings

router = APIRouter(prefix="/api")

PHOTO_TYPES = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp"}
MAX_PHOTO_BYTES = 40 * 1024 * 1024
MAX_PHOTOS_PER_UPLOAD = 50

TEXT_FIELDS = {"name", "subcategory", "pattern", "texture", "silhouette", "material", "care"}
LIGHTS = ("auto", "yellow", "off")  # see ProcessOptions.for_light
SCALE_FIELDS = {"formality", "warmth", "comfort"}  # 1-5


def wake(request: Request) -> None:
    worker = getattr(request.app.state, "worker", None)
    if worker:
        worker.wake()


def get_garment(session: Session, garment_id: str) -> Garment:
    g = session.get(Garment, garment_id)
    if not g:
        raise HTTPException(404, f"no garment {garment_id!r}")
    return g


def not_while_building(session: Session) -> None:
    if jobs.building_looks(session):
        raise HTTPException(409, "New looks are being built from your pieces. Pause or stop the build to change them.")


# --------------------------------------------------------------------------- photos


def read_photo(upload: UploadFile) -> tuple[bytes, str]:
    """Bytes and lowercase suffix of an uploaded photo, after checking it really is one."""
    from PIL import Image

    from pipeline.process_images import enable_heif

    name = upload.filename or "photo.jpg"
    suffix = Path(name).suffix.lower()
    if suffix not in PHOTO_TYPES:
        raise HTTPException(400, f"{name}: not a photo (use JPEG, PNG, HEIC or WebP)")
    data = upload.file.read(MAX_PHOTO_BYTES + 1)
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(413, f"{name}: larger than {MAX_PHOTO_BYTES // (1024 * 1024)} MB")
    if suffix in (".heic", ".heif"):
        enable_heif()
    try:
        with Image.open(io.BytesIO(data)) as im:
            im.verify()
    except Exception:
        raise HTTPException(400, f"{name}: can't be read as an image") from None
    return data, suffix


def new_id(session: Session, filename: str, taken: set[str]) -> str:
    base = slugify(Path(filename or "piece").stem) or "piece"
    gid, n = base, 2
    while gid in taken or session.get(Garment, gid):
        gid, n = f"{base}-{n}", n + 1
    taken.add(gid)
    return gid


@router.post("/garments", status_code=201)
def upload_garments(
    request: Request,
    photos: list[UploadFile] = File(...),
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Each photo becomes a garment; it is cut out, cleaned and labelled in the background."""
    if not photos:
        raise HTTPException(400, "add at least one photo")
    if len(photos) > MAX_PHOTOS_PER_UPLOAD:
        raise HTTPException(400, f"at most {MAX_PHOTOS_PER_UPLOAD} photos at a time")
    checked = [(up.filename or "photo.jpg", *read_photo(up)) for up in photos]  # all valid, or none saved

    position = (session.exec(select(func.max(Garment.position))).one() or 0) + 1
    taken: set[str] = set()
    created = []
    for i, (filename, data, suffix) in enumerate(checked):
        gid = new_id(session, filename, taken)
        g = Garment(id=gid, position=position + i, status="processing", reviewed=False)
        session.add(g)
        session.flush()
        digest, rel = storage.store_original(settings, gid, data, suffix)
        session.add(Photo(garment_id=gid, sha256=digest, path=rel))
        jobs.follow_up(session, "process", gid, then_label=True)
        created.append(g)
    jobs.want_looks(session)
    session.commit()
    wake(request)
    return {"garments": [wardrobe.garment_out(session, session.get(Garment, g.id)) for g in created]}


@router.put("/garments/{garment_id}/photo")
def replace_photo(
    garment_id: str,
    request: Request,
    photo: UploadFile = File(...),
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    g = get_garment(session, garment_id)
    not_while_building(session)
    data, suffix = read_photo(photo)
    digest, rel = storage.store_original(settings, g.id, data, suffix)
    session.add(Photo(garment_id=g.id, sha256=digest, path=rel))
    g.reviewed = False
    # A different photo: check again which way is up.
    g.image_settings = {k: v for k, v in g.image_settings.items() if k not in ("_upright", "_rotate_home")}
    jobs.enqueue(session, "process", g.id, then_label=True, now=True)
    session.commit()
    wake(request)
    return wardrobe.garment_out(session, session.get(Garment, g.id))


@router.post("/garments/{garment_id}/reprocess")
def reprocess(
    garment_id: str,
    request: Request,
    stage: Literal["image", "label", "enhance"] = Query("image"),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """image: cut out and clean again (then label if it never was); label: ask the AI again;
    enhance: ask the image model again."""
    g = get_garment(session, garment_id)
    if stage != "enhance":  # that only changes the picture
        not_while_building(session)
    if stage == "enhance":
        if not g.image_hash:
            raise HTTPException(409, "this piece has no cut-out to enhance yet")
        if not ai_settings.enhance_on(session):
            raise HTTPException(409, "turn on AI enhancement in Settings first")
        jobs.enqueue(session, "enhance", g.id, force=True, now=True)
    elif stage == "image":
        jobs.enqueue(session, "process", g.id, then_label=not g.inferred, force=True, now=True)
    else:
        if not g.image_hash:
            raise HTTPException(409, "this piece has no image to label yet")
        jobs.enqueue(session, "label", g.id, force=True, now=True)
    session.commit()
    wake(request)
    return wardrobe.garment_out(session, session.get(Garment, g.id))


# --------------------------------------------------------------------------- corrections


class GarmentPatch(BaseModel):
    # label -> value; null removes your value so the AI's shows again
    fields: dict[str, Any] | None = None
    # rotate (degrees counter-clockwise), no_clean (skip speck/white cleanup), light (LIGHTS)
    image_settings: dict[str, Any] | None = None
    reviewed: bool | None = None


def clean_field(key: str, value: Any) -> Any:
    """Validate one label the user set; raises 422 with a readable message."""
    def bad(msg: str):
        raise HTTPException(422, f"{key}: {msg}")

    if key in TEXT_FIELDS:
        if not isinstance(value, str) or len(value) > 200:
            bad("text up to 200 characters")
        value = value.strip()
        if key == "name" and not value:
            bad("a piece needs a name")
        return value
    if key in SCALE_FIELDS:
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 5:
            bad("a whole number from 1 to 5")
        return value
    if key == "category":
        return value if value in CATEGORIES else bad(f"one of {', '.join(CATEGORIES)}")
    if key == "layer":
        return value if value in LAYERS else bad(f"one of {', '.join(LAYERS)}")
    if key == "sleeves":
        return value if value in SLEEVES else bad(f"one of {', '.join(SLEEVES)}")
    if key == "length":
        return value if value in LENGTHS else bad(f"one of {', '.join(LENGTHS)}")
    if key == "wear_group":
        groups = load_wear_rules().get("wear_groups", {})
        return value if value in groups else bad(f"one of {', '.join(groups)}")
    vocab = {
        "styles": lambda: load_facets().get("facets", {}).get("style", []),
        "seasons": lambda: SEASONS,
        "occasions": lambda: occasion_ids(load_occasions()),
    }
    if key in vocab:
        allowed = list(vocab[key]())
        if not isinstance(value, list) or any(v not in allowed for v in value):
            bad(f"a list from: {', '.join(allowed)}")
        return list(dict.fromkeys(value))
    if key == "colors":
        if not isinstance(value, list):
            bad("a list of {name, hex, share}")
        return normalize_colors(value)
    bad("not a label you can set")


@router.patch("/garments/{garment_id}")
def correct_garment(
    garment_id: str,
    patch: GarmentPatch,
    request: Request,
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    g = get_garment(session, garment_id)
    replaced: list[tuple[str, bool]] = []  # images to remove once the change is saved
    if patch.fields:
        not_while_building(session)
    if patch.fields is not None:
        user = dict(g.user_fields)
        for key, value in patch.fields.items():
            if value is None:
                user.pop(key, None)
            else:
                user[key] = clean_field(key, value)
        g.user_fields = user
        g.reviewed = True if patch.reviewed is None else patch.reviewed
    if patch.reviewed is not None:
        g.reviewed = patch.reviewed

    if patch.image_settings is not None:
        current = {**g.image_settings, "_image_rotate": jobs.image_rotation(g.image_settings)}
        current.setdefault("_image_light", current.get("light") or "auto")  # what the current picture was made with
        current.setdefault("_rotate_home", current.get("rotate") or 0)  # what "Reset rotation" goes back to
        changed: set[str] = set()
        defaults = {"rotate": 0, "no_clean": False, "light": "auto", "enhance": True, "enhance_note": "", "enhance_look": None}
        for key, value in patch.image_settings.items():
            if key == "rotate":
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise HTTPException(422, "rotate: degrees as a number")
                value = float(value) % 360
                value = int(value) if value.is_integer() else value
            elif key in ("no_clean", "enhance"):
                if not isinstance(value, bool):
                    raise HTTPException(422, f"{key}: true or false")
            elif key == "light":
                if value not in LIGHTS:
                    raise HTTPException(422, f"light: one of {', '.join(LIGHTS)}")
                if value != current.get("light", "auto") and g.enhance_status in ("queued", "running"):
                    raise HTTPException(409, "wait for the enhancement to finish first")
            elif key == "enhance_note":
                if not isinstance(value, str) or len(value) > 300:
                    raise HTTPException(422, "enhance_note: text up to 300 characters")
                value = value.strip()
            elif key == "enhance_look":  # null: what Settings says
                try:
                    value = None if value is None else ai_settings.clean_look(value)
                except ai_settings.SettingsError as e:
                    raise HTTPException(422, str(e)) from e
            else:
                raise HTTPException(422, f"{key}: not an image setting")
            if current.get(key, defaults[key]) != value:
                current[key] = value
                changed.add(key)
        if "rotate" in changed:
            current["_upright"] = True  # the user decided: never turned automatically after this
        g.image_settings = current
        if changed & {"rotate", "no_clean", "light"}:
            # A rotation alone turns the saved images, normally at once. A different light recolours
            # the cut-out and the enhanced image, without the photo and without AI. Anything else makes a
            # new cut-out and re-enhances afterwards.
            only_rotated = changed == {"rotate"}
            local = "no_clean" not in changed
            turned = jobs.turn_now(session, settings, g) if only_rotated else None
            if turned is None:
                jobs.enqueue(session, "process", g.id, rotated=local, changed=not local,
                             recolour="light" in changed, now=True)
            else:
                replaced = turned
        elif (changed & {"enhance", "enhance_note", "enhance_look"} and current.get("enhance", True) is not False
              and ai_settings.enhance_on(session) and (not g.enhanced_hash or changed & {"enhance_note", "enhance_look"})):
            jobs.enqueue(session, "enhance", g.id, now=True)
    g.updated_at = utcnow()
    session.add(g)
    if patch.fields:
        session.flush()
        looks.revalidate(session, [g.id])  # a corrected label may break some of its looks
    session.commit()
    for image_hash, enhanced in replaced:
        storage.remove_image(settings, garment_id, image_hash, enhanced)
    wake(request)
    return wardrobe.garment_out(session, session.get(Garment, g.id))


@router.delete("/garments/{garment_id}")
def delete_garment(
    garment_id: str,
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    g = get_garment(session, garment_id)
    not_while_building(session)
    swapped, removed, trimmed = looks.remove_garment(session, g.id)
    # Anything still pointing at it (e.g. a look with this piece that isn't ready any more).
    leftover = list(session.exec(select(OutfitGarment.outfit_id).where(OutfitGarment.garment_id == g.id)).all())
    if leftover:
        session.exec(delete(OutfitGarment).where(OutfitGarment.outfit_id.in_(leftover)))
        session.exec(delete(Outfit).where(Outfit.id.in_(leftover)))
        looks.mark_analysis_stale(session)
        removed = sorted(set(removed) | set(leftover))
    for job in session.exec(select(Job).where(Job.garment_id == g.id, Job.status.in_(("queued", "held")))).all():
        job.status, job.error = "failed", "garment deleted"
        session.add(job)
    session.exec(delete(Photo).where(Photo.garment_id == g.id))
    session.delete(g)
    session.commit()
    storage.delete_garment_files(settings, garment_id)
    return {"deleted": garment_id, "outfits_removed": removed, "outfits_swapped": swapped, "outfits_trimmed": trimmed}


# --------------------------------------------------------------------------- jobs


@router.post("/jobs/pause")
def pause_jobs(session: Session = Depends(get_session)) -> dict[str, int]:
    """Stop every step (background removal, labelling, enhancement); the current piece finishes."""
    n = jobs.pause(session)
    session.commit()
    return {"paused": n}


@router.post("/jobs/resume")
def resume_jobs(request: Request, session: Session = Depends(get_session)) -> dict[str, int]:
    n = jobs.resume(session)
    if session.get(AppSetting, "looks_due"):
        jobs.want_looks(session)
    session.commit()
    wake(request)
    return {"resumed": n}


@router.get("/jobs")
def list_jobs(session: Session = Depends(get_session)) -> dict[str, Any]:
    return {"jobs": [
        {"id": j.id, "kind": j.kind, "garment_id": j.garment_id, "status": j.status,
         "created_at": j.created_at.isoformat()}
        for j in jobs.active_jobs(session)
    ]}
