"""Looks: the "Build new looks" button and what it would do.

GET    /api/looks/pending        new / changed pieces, affected looks, model set, last job
POST   /api/outfits/generate     build new looks (?full=true anchors every piece, ?replace=true
                                 also replaces the old looks); then analysis
POST   /api/looks/pause | /resume | /stop   the running build; finished AI answers are reused
POST   /api/outfits/check        what is odd about these pieces, and which others go with them
POST   /api/outfits              save a look made by hand
PUT    /api/outfits/{id}         change a look made by hand
DELETE /api/outfits/{id}         remove one look
Looks made by hand can be saved, changed and deleted while a build runs; it never touches them.
POST   /api/analysis/refresh     redo the analysis for the current looks (no new looks)
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from pipeline.common import load_occasions, occasion_ids
from pipeline.handmade import clashes, derive, matches, missing, suggest_occasions

from .. import ai_settings, jobs, looks, wardrobe
from ..models import Garment, Job, Outfit, OutfitGarment
from .deps import get_session

router = APIRouter(prefix="/api")


def wake(request: Request) -> None:
    if worker := getattr(request.app.state, "worker", None):
        worker.wake()


def busy(session: Session) -> Job | None:
    return session.exec(
        select(Job).where(Job.kind.in_(jobs.GLOBAL_KINDS), Job.status.in_((*jobs.ACTIVE, "held")))
    ).first()


@router.get("/looks/pending")
def pending(session: Session = Depends(get_session)) -> dict[str, Any]:
    return looks.pending(session)


@router.post("/outfits/generate", status_code=202)
def generate(request: Request, full: bool = Query(False), replace: bool = Query(False),
             session: Session = Depends(get_session)) -> dict[str, Any]:
    if not ai_settings.task_ready(session, "looks"):
        raise HTTPException(409, "choose a looks model in Settings first")
    if busy(session):
        raise HTTPException(409, "a build is already running or paused")
    if not looks.usable_garments(session):
        raise HTTPException(409, "no labelled pieces yet")
    jobs.enqueue(session, "looks", None, full=full or replace, replace=replace)
    session.commit()
    wake(request)
    return looks.pending(session)


@router.post("/looks/{action}")
def control(action: Literal["pause", "resume", "stop"], request: Request,
            session: Session = Depends(get_session)) -> dict[str, Any]:
    """Pause, continue or stop the build. A request already sent to the AI still finishes."""
    change = {"pause": jobs.pause_looks, "resume": jobs.resume_looks, "stop": jobs.stop_looks}[action]
    change(session)
    session.commit()
    wake(request)
    return looks.pending(session)


@router.post("/analysis/refresh", status_code=202)
def refresh_analysis(request: Request, session: Session = Depends(get_session)) -> dict[str, Any]:
    if busy(session):
        raise HTTPException(409, "a build is already running or paused")
    jobs.enqueue(session, "analysis", None)
    session.commit()
    wake(request)
    return looks.pending(session)


MAX_PIECES = 10


class Pieces(BaseModel):
    garments: list[str]
    occasions: list[str] = []
    replace: str | None = None  # the piece being swapped, one of `garments`


class HandmadeLook(BaseModel):
    name: str
    garments: list[str]
    occasions: list[str] = []
    note: str = ""
    based_on: str | None = None  # the look it was edited from
    replace_original: bool = False  # delete that look; only when saving a new one


def all_garments(session: Session) -> dict[str, dict]:
    return {g.id: wardrobe.garment_json(g) for g in session.exec(select(Garment)).all()}


def check_ids(garments: list[str], occasions: list[str], known: dict[str, dict]) -> None:
    if len(set(garments)) != len(garments):
        raise HTTPException(422, "a piece can be in a look only once")
    if len(garments) > MAX_PIECES:
        raise HTTPException(422, f"at most {MAX_PIECES} pieces in a look")
    if lost := [g for g in garments if g not in known]:
        raise HTTPException(422, f"no piece {lost[0]!r} in your wardrobe any more")
    if odd := [o for o in occasions if o not in occasion_ids(load_occasions())]:
        raise HTTPException(422, f"no occasion {odd[0]!r}")


def handmade(look: HandmadeLook, session: Session, based_on: str | None) -> dict[str, Any]:
    known = all_garments(session)
    check_ids(look.garments, look.occasions, known)
    name = look.name.strip()
    if not name or len(name) > 80:
        raise HTTPException(422, "give the look a name of up to 80 characters")
    if len(look.note) > 500:
        raise HTTPException(422, "the note can be up to 500 characters")
    if not look.garments:
        raise HTTPException(422, "add at least one piece")
    return looks.handmade_data(name, look.note.strip(), look.garments, list(dict.fromkeys(look.occasions)), based_on, known)


def remove_outfit(session: Session, outfit_id: str) -> None:
    session.exec(delete(OutfitGarment).where(OutfitGarment.outfit_id == outfit_id))
    session.exec(delete(Outfit).where(Outfit.id == outfit_id))


def outfit_out(session: Session, outfit_id: str) -> dict[str, Any]:
    row = session.get(Outfit, outfit_id)
    return wardrobe.wearable({**row.data, "id": row.id}, all_garments(session))


@router.post("/outfits/check")
def check_outfit(body: Pieces, session: Session = Depends(get_session)) -> dict[str, Any]:
    """For the look editor. Saves nothing."""
    known = all_garments(session)
    check_ids(body.garments, body.occasions, known)
    pieces = [known[g] for g in body.garments]
    rest = [g for g in pieces if g["id"] != body.replace]
    lacking = missing(pieces)
    usable = [g for g in known.values() if g["status"] == "ready" and g["category"]]
    return {
        "problems": [*lacking, *clashes(pieces, body.occasions)],
        "complete": not lacking,
        "temp_c": derive(pieces, body.occasions)["temp_c"] if pieces else None,
        "occasions": suggest_occasions(pieces),
        "matches": matches(rest, usable, body.occasions, known.get(body.replace) if body.replace else None),
    }


@router.post("/outfits", status_code=201)
def create_outfit(body: HandmadeLook, session: Session = Depends(get_session)) -> dict[str, Any]:
    data = handmade(body, session, None if body.replace_original else body.based_on)
    outfit_id = looks.save_handmade(session, data)  # takes the write lock, so no build can start before the commit
    if body.replace_original:
        if not body.based_on or not session.get(Outfit, body.based_on):
            raise HTTPException(404, "the look to replace isn't in your lookbook any more")
        if jobs.building_looks(session):  # it would bring the original back
            raise HTTPException(409, "new looks are being built; pause or stop the build to replace a look")
        remove_outfit(session, body.based_on)
    session.commit()
    return outfit_out(session, outfit_id)


@router.put("/outfits/{outfit_id}")
def change_outfit(outfit_id: str, body: HandmadeLook, session: Session = Depends(get_session)) -> dict[str, Any]:
    row = session.get(Outfit, outfit_id)
    if not row:
        raise HTTPException(404, f"no look {outfit_id!r}")
    if not row.data.get("handmade"):
        raise HTTPException(409, "an AI look can't be changed; save your version as a new look")
    looks.save_handmade(session, handmade(body, session, row.data.get("based_on")), outfit_id)
    session.commit()
    return outfit_out(session, outfit_id)


@router.delete("/outfits/{outfit_id}")
def delete_outfit(outfit_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    row = session.get(Outfit, outfit_id)
    if not row:
        raise HTTPException(404, f"no look {outfit_id!r}")
    if not row.data.get("handmade") and jobs.building_looks(session):
        raise HTTPException(409, "new looks are being built; pause or stop the build to delete a look")
    remove_outfit(session, outfit_id)
    looks.mark_analysis_stale(session)
    session.commit()
    return {"deleted": outfit_id}
