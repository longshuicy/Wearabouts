"""Database tables."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Garment(SQLModel, table=True):
    __tablename__ = "garments"

    id: str = Field(primary_key=True)
    position: int = Field(default=0, index=True)
    # processing | labelling | ready | failed
    status: str = Field(default="ready")
    reviewed: bool = Field(default=False)
    # Labels from AI. user_fields always win over these when merged.
    inferred: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    user_fields: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    # rotate, no_clean, enhance (bool), enhance_note, ...
    image_settings: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    # Short content hash of the basic cut-out: data/images/<id>.<hash>.webp (+ .480.webp)
    image_hash: Optional[str] = None
    # Same for the AI-enhanced cut-out: data/images/<id>.<hash>.ai.webp
    enhanced_hash: Optional[str] = None
    # AI enhancement of this piece: none | queued | running | done | failed
    enhance_status: str = Field(default="none")
    enhance_error: Optional[str] = None
    error: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class Photo(SQLModel, table=True):
    """An uploaded original. Never modified; the newest one is the garment's current photo."""

    __tablename__ = "photos"

    id: Optional[int] = Field(default=None, primary_key=True)
    garment_id: str = Field(foreign_key="garments.id", index=True)
    sha256: str
    path: str  # relative to the data dir
    uploaded_at: datetime = Field(default_factory=utcnow)


class Outfit(SQLModel, table=True):
    __tablename__ = "outfits"

    id: str = Field(primary_key=True)
    position: int = Field(default=0, index=True)
    # The outfit as the API returns it (name, garments, facets, temp_c, ...).
    data: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    created_at: datetime = Field(default_factory=utcnow)


class OutfitGarment(SQLModel, table=True):
    __tablename__ = "outfit_garments"

    outfit_id: str = Field(foreign_key="outfits.id", primary_key=True)
    garment_id: str = Field(foreign_key="garments.id", primary_key=True, index=True)


class Analysis(SQLModel, table=True):
    __tablename__ = "analysis"

    id: int = Field(default=1, primary_key=True)
    data: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    stale: bool = Field(default=False)
    computed_at: datetime = Field(default_factory=utcnow)


class PlannerState(SQLModel, table=True):
    """The web app's planner state (locks, picks, routine, favourites, ...), one row."""

    __tablename__ = "planner_state"

    id: int = Field(default=1, primary_key=True)
    state: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    revision: int = Field(default=0)
    updated_at: datetime = Field(default_factory=utcnow)


class Job(SQLModel, table=True):
    """Background work. Kinds: process, label, enhance (one piece); looks, analysis (all)."""

    __tablename__ = "jobs"

    id: Optional[int] = Field(default=None, primary_key=True)
    kind: str = Field(index=True)
    garment_id: Optional[str] = Field(default=None, index=True)
    # queued | held | running | done | failed | stopped
    status: str = Field(default="queued", index=True)
    # Extra arguments, e.g. {"then_label": true}
    params: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    attempts: int = Field(default=0)
    error: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None


class AiUsage(SQLModel, table=True):
    """One paid enhancement request, kept when the piece is deleted. No key or picture is stored."""

    __tablename__ = "ai_usage"

    id: Optional[int] = Field(default=None, primary_key=True)
    created_at: datetime = Field(default_factory=utcnow)
    provider: str
    model: str
    garment_id: Optional[str] = None
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    cost: Optional[float] = None  # USD from list prices; None when the model's price isn't known
    estimated: bool = Field(default=False)  # a flat price per picture, not the tokens really used


class ProviderKey(SQLModel, table=True):
    """An AI provider's API key (encrypted) and base URL. One row per provider name."""

    __tablename__ = "providers"

    name: str = Field(primary_key=True)  # claude | openai | gemini | lumen | local | custom
    base_url: Optional[str] = None
    key_encrypted: Optional[str] = None
    key_hint: Optional[str] = None  # last four characters, for display
    tested_at: Optional[datetime] = None
    updated_at: datetime = Field(default_factory=utcnow)


class AppSetting(SQLModel, table=True):
    """Small JSON settings by key: "ai" (task -> provider/model), "bootstrapped"."""

    __tablename__ = "settings"

    key: str = Field(primary_key=True)
    value: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False))
    updated_at: datetime = Field(default_factory=utcnow)
