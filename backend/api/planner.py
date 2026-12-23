"""Planner state (locks, picks, routine, favourites, ...), synced from the web app.

PUT sends the whole state with the revision it was based on (If-Match header). If someone
else saved in between (another device), the server answers 409 with its current state and
the client adopts it, so two devices never silently overwrite each other.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from sqlmodel import Session

from .. import wardrobe
from ..models import PlannerState, utcnow
from .deps import get_session

router = APIRouter(prefix="/api/planner")
MAX_STATE_BYTES = 256 * 1024


@router.get("")
def get_planner(session: Session = Depends(get_session)) -> dict[str, Any]:
    return wardrobe.planner_json(session.get(PlannerState, 1))


@router.put("")
def put_planner(
    state: dict[str, Any] = Body(...),
    if_match: str | None = Header(default=None),
    session: Session = Depends(get_session),
):
    if len(json.dumps(state)) > MAX_STATE_BYTES:
        raise HTTPException(413, "planner state too large")
    row = session.get(PlannerState, 1)
    current = row.revision if row else 0
    if if_match is not None:
        try:
            base = int(if_match.strip('"'))
        except ValueError:
            raise HTTPException(400, "If-Match must be the revision number") from None
        if base != current:
            return JSONResponse(status_code=409, content=wardrobe.planner_json(row))
    if not row:
        row = PlannerState(id=1)
    row.state = state
    row.revision = current + 1
    row.updated_at = utcnow()
    session.add(row)
    session.commit()
    session.refresh(row)
    return wardrobe.planner_json(row)
