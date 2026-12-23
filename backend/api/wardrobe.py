"""Read-only wardrobe endpoints: everything the web app loads on start."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session

from .. import jobs, wardrobe
from ..models import Garment, PlannerState
from .deps import get_session

router = APIRouter(prefix="/api")


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/config")
def config() -> dict[str, Any]:
    return wardrobe.app_config()


@router.get("/wardrobe")
def full_wardrobe(session: Session = Depends(get_session)) -> dict[str, Any]:
    """Garments, outfits, analysis, config and planner state in one call (initial load)."""
    return {
        "version": 1,
        "garments": wardrobe.list_garments(session),
        "outfits": wardrobe.list_outfits(session),
        "analysis": wardrobe.get_analysis(session),
        "config": wardrobe.app_config(),
        "planner": wardrobe.planner_json(session.get(PlannerState, 1)),
        "enhance_stopped": jobs.enhance_notice(session),
        "paused": jobs.is_paused(session),
        "progress": jobs.progress(session),
    }


@router.get("/garments")
def garments(session: Session = Depends(get_session)) -> dict[str, Any]:
    return {"version": 1, "garments": wardrobe.list_garments(session),
            "enhance_stopped": jobs.enhance_notice(session), "paused": jobs.is_paused(session),
            "progress": jobs.progress(session)}


@router.get("/garments/{garment_id}")
def garment(garment_id: str, session: Session = Depends(get_session)) -> dict[str, Any]:
    row = session.get(Garment, garment_id)
    if not row:
        raise HTTPException(404, f"no garment {garment_id!r}")
    return wardrobe.garment_out(session, row)


@router.get("/outfits")
def outfits(session: Session = Depends(get_session)) -> dict[str, Any]:
    return {"version": 1, "outfits": wardrobe.list_outfits(session)}


@router.get("/analysis")
def analysis(session: Session = Depends(get_session)) -> dict[str, Any] | None:
    return wardrobe.get_analysis(session)
