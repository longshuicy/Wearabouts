"""Processed garment images. Filenames carry a content hash, so they never change and can be
cached forever. Originals are never served."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from ..settings import Settings
from ..storage import MEDIA_NAME
from .deps import get_settings

router = APIRouter(prefix="/media")


@router.get("/garments/{name}")
def garment_image(name: str, settings: Settings = Depends(get_settings)) -> FileResponse:
    if not MEDIA_NAME.match(name):
        raise HTTPException(404)
    path = settings.images_dir / name
    if not path.is_file():
        raise HTTPException(404)
    return FileResponse(path, media_type="image/webp",
                        headers={"Cache-Control": "public, max-age=31536000, immutable"})
