"""Pairings that never work: dropped from new looks, hidden or trimmed in the ones you have."""

from __future__ import annotations

import pytest
from sqlmodel import Session

from backend.models import Garment, Outfit, OutfitGarment
from pipeline.generate_outfits import render_system
from pipeline.pairing import is_dressy_shoe, is_gym_bottom, is_leggings, pairing_problems
from pipeline.validate_outfits import validate_all
from tests.test_looks import env, look  # noqa: F401


def g(i, category, subcategory="", **kw):
    return {"id": i, "name": kw.pop("name", subcategory), "category": category, "subcategory": subcategory, **kw}


SNEAKERS = g("run", "shoes", "sneakers", styles=["sporty"])
FLATS = g("flat", "shoes", "flats", styles=["feminine"])
TEE = g("tee", "top", "t-shirt", layer="base")
CARDI = g("cardi", "top", "cardigan", layer="mid")
LEGGINGS = g("leg", "bottom", "leggings")
JEANS = g("jeans", "bottom", "jeans")
VEST = g("vest", "outerwear", "puffer vest", texture="quilted")


@pytest.mark.parametrize("sub,name,yes", [
    ("leggings", "", True), ("joggers", "Teal athletic joggers", True), ("track pants", "Black track pants", True),
    ("sweatpants", "Black athletic pants with side stripes", True), ("sweatpants", "Grey sweatpants", False),
    ("shorts", "Example athletic shorts", False), ("trousers", "Drawstring trousers", False),
])
def test_leggings_under_other_names(sub, name, yes):
    assert is_leggings(g("x", "bottom", sub, name=name)) is yes


def test_gym_clothes_need_sporty_shoes():
    assert is_gym_bottom(g("x", "bottom", "shorts", name="Example athletic shorts"))
    assert is_dressy_shoe(FLATS) and not is_dressy_shoe(SNEAKERS)
    assert not is_dressy_shoe(g("x", "shoes"))  # not labelled yet
    assert pairing_problems([TEE, LEGGINGS, FLATS]) and not pairing_problems([TEE, LEGGINGS, SNEAKERS])
    assert not pairing_problems([TEE, JEANS, FLATS])


def test_over_dresses_and_wide_sleeves():
    def dress(sleeves=None):
        return g("dress", "dress", "wrap dress", sleeves=sleeves)
    assert pairing_problems([dress("short"), VEST, FLATS]) and not pairing_problems([TEE, JEANS, VEST, FLATS])
    assert pairing_problems([dress("wide"), CARDI, FLATS]) and pairing_problems([dress(), CARDI, FLATS])
    assert not pairing_problems([dress("short"), CARDI, FLATS])
    assert pairing_problems([{**TEE, "sleeves": "wide"}, CARDI, JEANS, FLATS])


def test_leggings_looks_are_for_active_days_only():
    wardrobe = [TEE, LEGGINGS, JEANS, SNEAKERS, FLATS]

    def check(pieces, occasions, subs=()):
        kept, _ = validate_all([{"id": "l", "name": "L", "garments": pieces, "temp_c": [14, 18],
                                 "facets": {"occasion": occasions}, "substitutions": list(subs)}], wardrobe)
        return kept[0] if kept else None

    assert check(["tee", "leg", "run"], ["workday", "wfh"]) is None
    swap = {"replace": "run", "with": ["flat"]}
    o = check(["tee", "leg", "run"], ["active", "errands"], [swap])
    assert o["facets"]["occasion"] == ["active"] and o["substitutions"] == []
    assert check(["tee", "jeans", "run"], ["workday"], [swap])["substitutions"] == [swap]


def test_looks_you_have_are_hidden_not_deleted(env):  # noqa: F811
    c, app = env
    with Session(app.state.engine) as db:
        db.add(Garment(id="leg", position=9, status="ready", inferred=LEGGINGS))
        db.flush()
        for oid, occ in (("bad", ["workday"]), ("gym", ["active", "errands"])):
            data = look(oid, ["t1", "leg", "s1"])
            data["facets"]["occasion"] = occ
            db.add(Outfit(id=oid, position=9, data=data))
            db.flush()
            for gid in data["garments"]:
                db.add(OutfitGarment(outfit_id=oid, garment_id=gid))
        db.commit()
    shown = {o["id"]: o for o in c.get("/api/outfits").json()["outfits"]}
    assert "bad" not in shown and shown["gym"]["workout_only"] and shown["gym"]["facets"]["occasion"] == ["active"]
    with Session(app.state.engine) as db:
        assert db.get(Outfit, "bad")


def test_sleeves_can_be_corrected(env):  # noqa: F811
    c, _ = env
    assert c.patch("/api/garments/d1", json={"fields": {"sleeves": "huge"}}).status_code == 422
    assert c.patch("/api/garments/d1", json={"fields": {"sleeves": "wide"}}).json()["sleeves"] == "wide"


def test_persona_is_built_in_and_can_be_added_to(env):  # noqa: F811
    c, _ = env
    s = c.patch("/api/settings", json={"rules": {"persona": "You love {{OCCASIONS}} linen."}}).json()
    assert s["ai"]["rules"]["persona"] == "You love {{OCCASIONS}} linen."
    vocab = {"occasion": ["active"]}
    plain, own = render_system(vocab, {}, {}), render_system(vocab, {}, {}, "You love {{OCCASIONS}} linen.")
    assert "minimalist, elegant stylist" in plain and "{{" not in plain
    assert "minimalist, elegant stylist" in own and "You love {{OCCASIONS}} linen." in own
    assert "minimalist" in c.get("/api/prompts").json()["persona"]
