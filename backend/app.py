"""Wearabouts backend: one FastAPI process serving the API, garment images and the web app.

    uvicorn backend.app:app --reload          # dev, on :8000 (Vite proxies /api and /media here)
"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from sqlmodel import Session

from . import ai_settings
from .api import garments, looks as looks_api, media, planner, settings as settings_api, wardrobe
from .db import make_engine, migrate
from .jobs import Worker
from .settings import Settings, load_settings


def create_app(settings: Settings | None = None, start_worker: bool = True) -> FastAPI:
    """start_worker=False leaves background jobs queued (tests run them with app.state.worker)."""
    settings = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        migrate(settings)
        app.state.engine = make_engine(settings)
        with Session(app.state.engine) as session:
            ai_settings.bootstrap_from_env(session, settings)  # once: keys from .env -> Settings
            session.commit()
        app.state.worker = Worker(settings, app.state.engine)
        if start_worker:
            app.state.worker.start()
        yield
        app.state.worker.stop()
        app.state.engine.dispose()

    app = FastAPI(title="Wearabouts", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.state.settings = settings
    app.include_router(wardrobe.router)
    app.include_router(garments.router)
    app.include_router(settings_api.router)
    app.include_router(looks_api.router)
    app.include_router(planner.router)
    app.include_router(media.router)

    # The built web app, when there is one (make serve, Docker). In dev, Vite serves it.
    if (settings.web_dist / "index.html").is_file():
        app.mount("/", StaticFiles(directory=settings.web_dist, html=True), name="web")
    return app


app = create_app()
