"""Looks: the "Build new looks" button and what it would do.

GET    /api/looks/pending        new / changed pieces, affected looks, model set, last job
POST   /api/outfits/generate     build new looks (?full=true anchors every piece, ?replace=true
                                 also replaces the old looks); then analysis
POST   /api/looks/pause | /resume | /stop   the running build; finished AI answers are reused
DELETE /api/outfits/{id}         remove one look
POST   /api/analysis/refresh     redo the analysis for the current looks (no new looks)
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlmodel import Session, delete, select

from .. import ai_settings, jobs, looks
from ..models import Job, Outfit, OutfitGarment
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


@router.delete("/outfits/{outfit_id}")
def delete_outfit(outfit_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    if not session.get(Outfit, outfit_id):
        raise HTTPException(404, f"no look {outfit_id!r}")
    if jobs.building_looks(session):
        raise HTTPException(409, "new looks are being built; pause or stop the build to delete a look")
    session.exec(delete(OutfitGarment).where(OutfitGarment.outfit_id == outfit_id))
    session.exec(delete(Outfit).where(Outfit.id == outfit_id))
    looks.mark_analysis_stale(session)
    session.commit()
    return {"deleted": outfit_id}
