"""Specific types from the labels, the categories that finish a look, and the length of tops."""

from __future__ import annotations

import pytest

from pipeline.common import CATEGORIES, EXTRAS, garment_summary, load_wear_rules, temperature_bands, vocabulary
from pipeline.pairing import label_check, pairing_problems
from pipeline.types import type_names, type_of
from pipeline.validate_outfits import validate_all, validate_outfit
from tests.test_handmade import DRESS, FLATS, JEANS, TEE, piece
from tests.test_looks import OCC, env, fake_models  # noqa: F401


def named(category, name, sub="", **kw):
    return {"id": "x", "category": category, "name": name, "subcategory": sub, **kw}


@pytest.mark.parametrize("g,want", [
    (named("bottom", "Black leggings", "sweatpants"), "leggings"),  # the name beats the AI's label
    (named("bottom", "Black leggings", "sweatpants", user_set=["subcategory"]), "sweatpants"),  # but not yours
    (named("bottom", "Black wide-leg pants", "jeans"), "jeans"),
    (named("bottom", "Grey marled A-line skirt", "midi skirt"), "midi skirt"),
    (named("bottom", "Teal floral skirt", "skirt"), "other skirt"),
    (named("shoes", "Gold lace-up flat sandals", "sandals"), "sandals"),
    (named("shoes", "Dark green mesh hiking shoes", "sneakers"), "hiking shoes"),
    (named("top", "Dark green long sleeve t-shirt", "t-shirt"), "long-sleeve tee"),
    (named("top", "White long-sleeve button-down shirt", "blouse"), "shirt"),
    (named("top", "Black long-sleeve sweater", "long-sleeve"), "sweater"),
    (named("jewelry", "Gold hoop earrings"), "earrings"),
    (named("accessory", "Sheer black tights", "socks"), "tights"),
    (named("accessory", "Grey wool socks"), "socks"),
    (named("bottom", "Black running tights"), "leggings"),
    (named("umbrella", "Black umbrella"), None),
    (named("top", "Something odd"), None),
    (named(None, "New piece"), None),
])
def test_type(g, want):
    assert type_of(g) == want


def test_every_type_is_recognised_by_its_own_name():
    for category, types in type_names().items():
        for t in types:
            assert type_of(named(category, "x", t, user_set=["subcategory"])) == t


def test_every_category_has_types_and_a_wear_group():
    assert set(type_names()) == set(CATEGORIES) == set(load_wear_rules()["default_group_by_category"])


@pytest.mark.parametrize("category", EXTRAS)
def test_extras_neither_complete_a_look_nor_make_it_a_new_one(category):
    vocab, bands = vocabulary(), temperature_bands()
    extra = piece("extra", category)
    garments = [TEE, JEANS, FLATS, DRESS, extra]
    look = {"name": "A", "garments": ["tee", "jeans", "flats"], "facets": {"occasion": [OCC]}, "temp_c": [15, 25]}
    kept, _ = validate_all([look, {**look, "garments": [*look["garments"], "extra"]}], garments, vocab, bands)
    assert len(kept) == 1
    _, _, why = validate_outfit({**look, "garments": ["extra", "flats"]}, {g["id"]: g for g in garments}, vocab, bands)
    assert why


def test_one_bag_at_a_time():
    garments = {g["id"]: g for g in [TEE, JEANS, FLATS, piece("b1", "bag"), piece("b2", "bag")]}
    look = {"name": "A", "garments": list(garments), "facets": {"occasion": [OCC]}, "temp_c": [15, 25]}
    assert validate_outfit(look, garments, vocabulary(), temperature_bands())[0] is None


@pytest.mark.parametrize("labels,ok", [
    ({"length": "cropped"}, False), ({"length": "regular"}, True), ({"length": "long"}, True),
    ({"silhouette": "cropped"}, False), ({"silhouette": "cropped", "length": "regular"}, True), ({}, True),
])
def test_length_decides_about_leggings(labels, ok):
    top = named("top", "Black tee", "t-shirt", **labels)
    problems = pairing_problems([top, named("bottom", "Black leggings", "leggings")])
    assert ("leggings with a cropped top" not in problems) is ok


@pytest.mark.parametrize("name,value", [("Gold necklace", "jewelry"), ("Black leather tote", "bag"),
                                        ("Red umbrella", "umbrella"), ("Wool scarf", "accessory")])
def test_label_check_knows_the_new_categories(name, value):
    assert label_check(named("top", name))["value"] == value
    assert label_check(named(value, name)) is None


def test_setting_category_type_and_length(env):  # noqa: F811
    c, _ = env
    g = c.patch("/api/garments/t2", json={"fields": {"category": "bag", "subcategory": "tote", "wear_group": "accessories"}}).json()
    assert (g["category"], g["type"]) == ("bag", "tote")
    assert c.patch("/api/garments/t1", json={"fields": {"length": "cropped"}}).json()["length"] == "cropped"
    assert c.patch("/api/garments/t1", json={"fields": {"length": "huge"}}).status_code == 422
    assert "tote" in c.get("/api/wardrobe").json()["config"]["types"]["bag"]


def test_filling_in_lengths_does_not_ask_for_a_rebuild():
    from backend.looks import signature

    assert signature(TEE) == signature({**TEE, "length": "long"}) != signature({**TEE, "warmth": 5})
    assert "length" in garment_summary({**TEE, "length": "long"}) and "length" not in garment_summary(TEE)


def test_umbrellas_are_not_offered_to_the_ai(monkeypatch):
    import pipeline.generate_outfits as gen
    import pipeline.llm as llm

    seen = {}

    def call_json(**kw):
        seen.update(kw)
        return {"outfits": []}, False

    monkeypatch.setattr(llm, "call_json", call_json)
    gen.generate([TEE, JEANS, FLATS, piece("brolly", "umbrella"), piece("tote", "bag")], [["tee"]],
                 choice=llm.LLMChoice("lumen", "m", "k"))
    assert "brolly" not in str(seen["content"]) + str(seen["schema"]) and "tote" in str(seen["schema"])
