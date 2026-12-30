"""Settings page: AI providers (your keys), which model does which task, AI enhancement.

GET    /api/settings                      providers (keys masked) and task choices
GET    /api/prompts                       the built-in instructions of each AI step, to read
PATCH  /api/settings                      {labelling?, looks?, enhance?, one_stop?, rules?}
PUT    /api/providers/{name}              {api_key?, base_url?}: tested, then stored encrypted
DELETE /api/providers/{name}              forget the key; tasks that used it are switched off
GET    /api/providers/{name}/models       model ids for the dropdowns (?task=enhance: image models;
                                          labelling: local models that can see)
POST   /api/enhancement/backfill          enhance existing pieces (?dry_run=true: just count)
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlmodel import Session

from pipeline import llm, retouch

from .. import ai_settings, jobs
from ..crypto import KeyUnreadable
from ..settings import Settings
from .deps import get_session, get_settings

router = APIRouter(prefix="/api")


def wake(request: Request) -> None:
    worker = getattr(request.app.state, "worker", None)
    if worker:
        worker.wake()


@router.get("/settings")
def get_settings_view(session: Session = Depends(get_session),
                      settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    return ai_settings.view(session, settings)


@router.get("/prompts")
def prompts(session: Session = Depends(get_session)) -> dict[str, str]:
    return ai_settings.builtin_prompts(session)


@router.patch("/settings")
def patch_settings(patch: dict[str, Any] = Body(...), session: Session = Depends(get_session),
                   settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    unknown = set(patch) - {*ai_settings.TASKS, "one_stop", "rules"}
    if unknown:
        raise HTTPException(422, f"unknown settings: {', '.join(sorted(unknown))}")
    try:
        ai_settings.update_ai(session, patch)
    except ai_settings.SettingsError as e:
        raise HTTPException(422, str(e)) from None
    session.commit()
    return ai_settings.view(session, settings)


class ProviderIn(BaseModel):
    api_key: str | None = None
    base_url: str | None = None


@router.put("/providers/{name}")
def put_provider(
    name: str,
    body: ProviderIn,
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    if name not in ai_settings.CATALOG:
        raise HTTPException(404, f"unknown provider {name!r}")
    try:
        ai_settings.set_provider(session, settings, name, body.api_key, body.base_url)
    except ai_settings.SettingsError as e:
        raise HTTPException(400, str(e)) from None
    session.commit()
    return ai_settings.view(session, settings)


@router.delete("/providers/{name}")
def delete_provider(name: str, session: Session = Depends(get_session),
                    settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    if name not in ai_settings.CATALOG:
        raise HTTPException(404, f"unknown provider {name!r}")
    ai_settings.remove_provider(session, name)
    session.commit()
    return ai_settings.view(session, settings)


@router.get("/providers/{name}/models")
def provider_models(
    name: str,
    task: str | None = Query(None),
    session: Session = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    if name not in ai_settings.CATALOG:
        raise HTTPException(404, f"unknown provider {name!r}")
    if not ai_settings.provider_ready(session, name):
        raise HTTPException(409, "add this provider's key first")
    try:
        key = ai_settings.provider_key(session, settings, name)
    except KeyUnreadable as e:
        raise HTTPException(409, str(e)) from None
    choice = llm.LLMChoice(name, "", key, ai_settings.base_url(session, name))
    try:
        ids = llm.list_models(choice, vision=True) if name == "local" and task == "labelling" else llm.list_models(choice)
    except llm.LLMError as e:
        raise HTTPException(502, str(e)) from None
    if task == "enhance":
        ids = retouch.image_models(ids)
    return {"models": ids}


@router.post("/enhancement/backfill")
def backfill(request: Request, dry_run: bool = Query(False), session: Session = Depends(get_session)) -> dict[str, Any]:
    """Enhance every piece that has no enhanced version yet. Each one is a paid image call on
    your key, so the page asks with ?dry_run=true first and shows the count."""
    if not ai_settings.enhance_on(session):
        raise HTTPException(409, "turn on AI enhancement in Settings first")
    todo = jobs.backfill_candidates(session)
    e = ai_settings.get_ai(session)["enhance"]
    out = {"count": len(todo), "provider": e["provider"], "model": e["model"], "quality": e["quality"],
           "pricing": ai_settings.CATALOG[e["provider"]]["pricing"], "queued": 0}
    if dry_run:
        return out
    jobs.clear_enhance_notice(session)
    jobs.resume(session)  # asking for a batch continues whatever was paused
    for g in todo:
        jobs.enqueue(session, "enhance", g.id)
    session.commit()
    wake(request)
    return {**out, "queued": len(todo)}


@router.delete("/enhancement/notice")
def dismiss_notice(session: Session = Depends(get_session)) -> dict[str, bool]:
    jobs.clear_enhance_notice(session)
    session.commit()
    return {"dismissed": True}
