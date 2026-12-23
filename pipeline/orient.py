"""Find which way up a cut-out is, with the labelling model.

The model sees all four quarter turns side by side and picks the upright one: on real photos
that was far more reliable than asking which way one picture points. Its own confidence says
nothing useful, so a turn needs two answers that agree, with the pictures in another order.
"""

from __future__ import annotations

import io
import random
from pathlib import Path

from . import llm
from .common import JsonCache, get_logger, read_prompt, sha256_file
from .schemas import upright_schema

log = get_logger("orient")

PROMPT_FILE = "upright_garment.md"
LETTERS = "ABCD"
CELL = 460


def _sheet(img: Path, order: list[int]) -> bytes:
    """The four turns in a 2x2 grid; order[i] is how many quarter turns picture i has."""
    from PIL import Image, ImageDraw

    with Image.open(img) as im:
        src = im.convert("RGBA")
    sheet = Image.new("RGB", (CELL * 2, CELL * 2), "white")
    draw = ImageDraw.Draw(sheet)
    for i, quarters in enumerate(order):
        x, y = i % 2 * CELL, i // 2 * CELL
        turned = src.rotate(90 * quarters, expand=True)
        turned.thumbnail((CELL - 50, CELL - 50))
        sheet.paste(turned, (x + 30, y + 30), turned)
        draw.text((x + 6, y + 4), LETTERS[i], fill="red", font_size=28)
        draw.rectangle((x, y, x + CELL - 1, y + CELL - 1), outline="#999999")
    out = io.BytesIO()
    sheet.save(out, "WEBP", quality=88)
    return out.getvalue()


def upright_turn(gid: str, img: Path, choice: llm.LLMChoice) -> int:
    """Degrees to turn the image counter-clockwise (0, 90, 180 or 270) so the garment is upright.
    0 also when it isn't clothing or the answers disagree. Raises on API errors."""
    sha = sha256_file(img)
    order = [0, 1, 2, 3]
    random.Random(sha).shuffle(order)
    turns: list[int] = []
    for attempt in range(2):
        shown = order if attempt == 0 else order[2:] + order[:2]
        answer, _hit = llm.call_json(
            system=read_prompt(PROMPT_FILE),
            content=[llm.image_block(_sheet(img, shown)), llm.text_block("Which picture is upright?")],
            schema=upright_schema(), cache=JsonCache(f"upright-{choice.provider}"),
            cache_parts=["upright", sha, shown], choice=choice, effort="low", max_tokens=4000,
            label=f"upright {gid}",
        )
        if answer.get("kind") != "clothing" or answer.get("upright") not in tuple(LETTERS):
            return 0
        turns.append(90 * shown[LETTERS.index(answer["upright"])])
        if turns[0] == 0:
            return 0  # already upright: no need to ask again
    if turns[0] != turns[1]:
        log.info("%s: unsure which way is up (%s), left as it is", gid, turns)
        return 0
    return turns[0]
