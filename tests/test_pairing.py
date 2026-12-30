"""Pairings that never work: dropped from new looks, hidden or trimmed in the ones you have."""

from __future__ import annotations

import pytest
from sqlmodel import Session

from backend.models import Garment, Outfit, OutfitGarment
from pipeline.generate_outfits import render_system
from pipeline.pairing import is_dressy_shoe, is_gym_bottom, is_leggings, label_check, pairing_problems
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


def test_sporty_bottoms_and_leggings_tops():
    drawstring = g("x", "bottom", "trousers", styles=["minimalist", "sporty"])
    assert pairing_problems([TEE, drawstring, FLATS]) and not pairing_problems([TEE, drawstring, SNEAKERS])
    assert pairing_problems([TEE, g("x", "bottom", "sweatpants"), FLATS])
    crop = g("c", "top", "t-shirt", layer="base", silhouette="cropped")
    assert pairing_problems([crop, LEGGINGS, SNEAKERS]) and not pairing_problems([crop, JEANS, SNEAKERS])


def test_over_dresses_and_wide_sleeves():
    def dress(sleeves=None):
        return g("dress", "dress", "wrap dress", sleeves=sleeves)
    assert pairing_problems([dress("short"), VEST, FLATS]) and not pairing_problems([TEE, JEANS, VEST, FLATS])
    assert pairing_problems([dress("wide"), CARDI, FLATS]) and pairing_problems([dress(), CARDI, FLATS])
    assert not pairing_problems([dress("short"), CARDI, FLATS])
    assert pairing_problems([{**TEE, "sleeves": "wide"}, CARDI, JEANS, FLATS])


@pytest.mark.parametrize("name,sub", [("Black long-sleeve sweater", "long-sleeve"), ("Wine sweather", "t-shirt"),
                                      ("Grey top", "hoodie"), ("Red sweatshirt", "")])
def test_one_pullover_at_a_time(name, sub):
    under = g("u", "top", sub, name=name, layer="base")  # labelled wrong
    sweater = g("s", "top", "sweater", layer="mid")
    assert pairing_problems([under, sweater, JEANS, FLATS])
    assert not pairing_problems([under, JEANS, FLATS]) and not pairing_problems([TEE, sweater, JEANS, FLATS])
    assert not pairing_problems([under, CARDI, JEANS, FLATS])
    assert not pairing_problems([{**under, "user_set": ["layer"]}, sweater, JEANS, FLATS])  # your label wins


def test_a_dress_goes_with_neither_bottoms_nor_tops():
    dress = g("dress", "dress", "t-shirt dress", sleeves="short")
    assert pairing_problems([dress, JEANS, FLATS]) and pairing_problems([TEE, dress, FLATS])
    assert pairing_problems([dress, g("s", "top", "sweater", layer="mid"), FLATS])
    assert not pairing_problems([dress, FLATS]) and not pairing_problems([dress, CARDI, FLATS])


@pytest.mark.parametrize("shoe,ok", [
    (SNEAKERS, False), (g("x", "shoes", "boots", name="Brown leather hiking boots"), False),
    (g("x", "shoes", "sneakers", name="White leather sneakers", styles=["minimalist"]), False),
    (g("x", "shoes", "clogs", name="Black crocs"), False),
    (FLATS, True), (g("x", "shoes", "ankle boots", styles=["classic"]), True), (g("x", "shoes"), True),
])
def test_no_sporty_shoes_with_a_dress(shoe, ok):
    assert not pairing_problems([g("dress", "dress", "midi dress"), shoe]) is ok
    assert not pairing_problems([TEE, JEANS, shoe])  # fine with jeans


def test_light_looks_reach_warm_and_hot_days():
    from pipeline.warmth import comfortable_range

    def p(category, warmth, sub="", summer=False, **kw):
        return g(sub or category, category, sub, warmth=warmth, seasons=["spring", *(["summer"] if summer else [])], **kw)
    tee, shorts, jeans = p("top", 1, "t-shirt", True, layer="base"), p("bottom", 2, "shorts", True), p("bottom", 3, "jeans")
    cardi, coat = p("top", 3, "cardigan", layer="mid"), p("outerwear", 4, "coat")
    dress, boots = p("dress", 2, "wrap dress", True), p("shoes", 3, "ankle boots")
    assert comfortable_range([13, 20], [tee, shorts, FLATS]) == [20, 35]
    assert comfortable_range([13, 20], [dress, FLATS]) == [13, 35] and comfortable_range([13, 20], [dress, boots]) == [13, 26]
    assert comfortable_range([13, 20], [tee, jeans, FLATS]) == [13, 26]
    assert comfortable_range([7, 13], [tee, cardi, jeans, FLATS]) == [7, 20]
    assert comfortable_range([0, 7], [tee, cardi, jeans, coat, FLATS]) == [0, 7]
    assert comfortable_range([7, 13], [p("top", 4, "sweater", layer="mid"), jeans, FLATS]) == [7, 13]
    assert comfortable_range([13, 20], [TEE, JEANS, FLATS]) == [13, 20]  # warmth not labelled
    kept, _ = validate_all([{"id": "l", "name": "L", "garments": ["t-shirt", "shorts", "flat"], "temp_c": [13, 20],
                             "facets": {"occasion": ["errands"], "temperature": ["mild"]}}], [tee, shorts, FLATS])
    assert kept[0]["temp_c"] == [20, 35] and kept[0]["facets"]["temperature"] == ["warm", "hot"]


@pytest.mark.parametrize("piece,fits", [
    (g("x", "bottom", "silk scarf", name="Black and white floral silk scarf"), ("category", "accessory")),
    (g("x", "dress", "wrap dress", name="Red dress with belt"), None),
    (g("x", "top", "long-sleeve", name="Black long-sleeve sweater", layer="base"), ("layer", "mid")),
    (g("x", "top", "cardigan", layer="base"), ("layer", "mid")),
    (g("x", "top", "blouse", name="Black floral wrap dress", layer="base"), ("category", "dress")),
    (g("x", "dress", "t-shirt dress", name="Striped t-shirt", layer="base"), ("category", "top")),
    (g("x", "dress", "t-shirt dress", name="Striped t-shirt dress", layer="base"), None),
    (g("x", "top", "shirt", name="White dress shirt", layer="base"), None),
    (g("x", "top", "long-sleeve", name="Black sweater", layer="base", user_set=["layer"]), None),
    (g("x", "top", "sweater", layer="mid"), None), (g("x", None, name="Blue dress"), None),
])
def test_labels_that_contradict_the_name(piece, fits):
    found = label_check(piece)
    assert (found and (found["field"], found["value"])) == fits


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


def test_tights_go_under_a_dress_but_leggings_do_not():
    dress = g("dress", "dress", "wrap dress", sleeves="short", layer="base", warmth=2, seasons=["summer"])
    tights = g("tights", "accessory", "tights", name="Sheer black tights")
    assert not pairing_problems([dress, tights, FLATS]) and pairing_problems([dress, LEGGINGS, FLATS])
    look = {"id": "l", "name": "L", "garments": ["dress", "tights", "flat"], "temp_c": [10, 18],
            "facets": {"occasion": ["workday"]}}
    kept, _ = validate_all([look], [dress, tights, FLATS])
    assert kept[0]["garments"] == look["garments"] and kept[0]["facets"]["occasion"] == ["workday"]
    assert kept[0]["temp_c"] == [10, 20]  # without tights this dress would reach hot days


@pytest.mark.parametrize("piece,flagged", [
    (g("x", "bottom", "leggings", name="Sheer black tights"), True),
    (g("x", "bottom", "leggings", name="Black running tights"), False),
    (g("x", "bottom", "leggings", name="Black tights", styles=["sporty"]), False),
    (g("x", "bottom", "leggings", name="Black tights", user_set=["category"]), False),
    (g("x", "accessory", "tights", name="Black tights"), False),
])
def test_tights_labelled_as_a_bottom_are_flagged(piece, flagged):
    found = label_check(piece)
    assert (found is not None and found["value"] == "accessory") is flagged
