"""Looks made by hand: saved with warnings instead of rules, and never lost to the AI's looks."""

from __future__ import annotations

import pytest

from pipeline.handmade import clashes, derive, matches, missing, suggest_occasions, temp_range
from tests.test_looks import OCC, env, fake_models, outfit_ids, plan_state, run_jobs, set_looks_model  # noqa: F401


def piece(gid, category, **kw):
    return {"id": gid, "name": gid, "category": category, "occasions": [OCC], **kw}


TEE = piece("tee", "top", warmth=1, layer="base", formality=2, styles=["classic"], colors=[{"name": "white", "hex": "#ffffff"}])
JEANS = piece("jeans", "bottom", warmth=2, formality=2, colors=[{"name": "blue", "hex": "#224488"}])
FLATS = piece("flats", "shoes", formality=3)
SNEAKERS = piece("sneakers", "shoes", formality=1)
DRESS = piece("dress", "dress", warmth=2, formality=3)
COAT = piece("coat", "outerwear", warmth=5, layer="outer")


def make(c, garments, name="Mine", **kw):
    return c.post("/api/outfits", json={"name": name, "garments": garments, "occasions": [OCC], **kw})


# --------------------------------------------------------------------------- rules


def test_missing_pieces():
    assert missing([TEE, JEANS, FLATS]) == [] and missing([DRESS, FLATS]) == []
    assert missing([TEE, JEANS]) == ["no shoes"]
    assert missing([TEE, FLATS]) == ["no bottom"] and missing([JEANS, FLATS]) == ["no top"]
    assert len(missing([])) == 2


def test_clashes_only_when_something_is_odd():
    assert clashes([TEE, JEANS, FLATS]) == []
    assert "2 pairs of shoes" in clashes([TEE, JEANS, FLATS, SNEAKERS])
    assert clashes([DRESS, SNEAKERS])  # the pairing rules for AI looks


def test_a_coat_makes_a_look_colder_and_tags_are_in_the_vocabulary():
    plain, coat = temp_range([TEE, JEANS, FLATS]), temp_range([TEE, JEANS, FLATS, COAT])
    assert coat[0] < plain[0] and coat[1] < plain[1]
    from pipeline.common import vocabulary
    vocab = vocabulary()
    for pieces in ([TEE, JEANS, FLATS], [TEE, JEANS, FLATS, COAT], [FLATS], [piece("x", "top")]):
        d = derive(pieces, [OCC])
        assert d["temp_c"][0] < d["temp_c"][1] and d["facets"]["temperature"]
        for facet in ("temperature", "weather", "palette", "effort"):
            assert set(d["facets"][facet]) <= set(vocab[facet]), facet


def test_good_matches_come_first_and_everything_is_offered():
    m = matches([DRESS], [TEE, JEANS, FLATS, SNEAKERS, DRESS])
    assert m[0] == {"id": "flats", "problems": []}
    assert {x["id"] for x in m} == {"tee", "jeans", "flats", "sneakers"}
    assert next(x for x in m if x["id"] == "sneakers")["problems"]
    assert suggest_occasions([TEE, JEANS]) == [OCC]


# --------------------------------------------------------------------------- saving


def test_make_change_and_delete(env):  # noqa: F811
    c, _ = env
    r = make(c, ["t2", "b1", "s2"], name="  Mine ", based_on="o1")
    assert r.status_code == 201
    o = r.json()
    assert (o["name"], o["handmade"], o["complete"], o["problems"], o["based_on"]) == ("Mine", True, True, [], "o1")
    assert outfit_ids(c) == [o["id"], "o1", "o2"]  # the original stays

    r = c.put(f"/api/outfits/{o['id']}", json={"name": "Mine", "garments": ["t2", "d1"]})  # odd and incomplete
    assert r.status_code == 200 and r.json()["complete"] is False and r.json()["problems"]
    assert r.json()["based_on"] == "o1" and outfit_ids(c) == [o["id"], "o1", "o2"]

    assert c.delete(f"/api/outfits/{o['id']}").status_code == 200
    assert outfit_ids(c) == ["o1", "o2"]


@pytest.mark.parametrize("body", [
    {"name": "", "garments": ["t1"]}, {"name": "x", "garments": []}, {"name": "x", "garments": ["gone"]},
    {"name": "x", "garments": ["t1", "t1"]}, {"name": "x", "garments": ["t1"], "occasions": ["moon"]},
])
def test_what_cannot_be_saved(env, body):  # noqa: F811
    c, _ = env
    assert c.post("/api/outfits", json=body).status_code == 422
    assert outfit_ids(c) == ["o1", "o2"]


def test_an_ai_look_is_never_overwritten(env):  # noqa: F811
    c, _ = env
    assert c.put("/api/outfits/o1", json={"name": "x", "garments": ["t1"]}).status_code == 409
    assert c.put("/api/outfits/nope", json={"name": "x", "garments": ["t1"]}).status_code == 404


def test_your_version_can_replace_the_original(env, fake_models):  # noqa: F811
    c, app = env
    assert make(c, ["t2", "b1", "s2"], based_on="gone", replace_original=True).status_code == 404
    assert outfit_ids(c) == ["o1", "o2"]  # nothing was saved either
    o = make(c, ["t2", "b1", "s2"], based_on="o1", replace_original=True).json()
    assert o["based_on"] is None and outfit_ids(c) == [o["id"], "o2"]

    set_looks_model(c)
    c.post("/api/outfits/generate")  # the build would bring the original back
    assert make(c, ["d1", "s2"], based_on="o2", replace_original=True).status_code == 409
    assert outfit_ids(c) == [o["id"], "o2"]


def test_check_saves_nothing(env):  # noqa: F811
    c, _ = env
    r = c.post("/api/outfits/check", json={"garments": ["t1", "b1", "s1"], "replace": "s1"}).json()
    assert r["complete"] and r["problems"] == [] and len(r["temp_c"]) == 2
    ids = [m["id"] for m in r["matches"]]
    assert ids[0] == "s2" and not {"t1", "b1", "s1"} & set(ids)
    empty = c.post("/api/outfits/check", json={"garments": []}).json()
    assert empty["temp_c"] is None and len(empty["matches"]) == 6
    assert outfit_ids(c) == ["o1", "o2"]


# --------------------------------------------------------------------------- never lost


def test_corrections_never_drop_a_handmade_look(env):  # noqa: F811
    c, _ = env
    mine = make(c, ["t1", "b1", "s1"]).json()["id"]
    c.patch("/api/garments/t1", json={"fields": {"category": "shoes"}})
    assert outfit_ids(c) == [mine, "o2"]
    o = c.get("/api/outfits").json()["outfits"][0]
    assert o["complete"] is False and "no top" in o["problems"]


def test_deleting_a_piece_keeps_the_rest_of_a_handmade_look(env):  # noqa: F811
    c, _ = env
    mine = make(c, ["t1", "b1", "s1"]).json()["id"]
    alone = make(c, ["s1"]).json()["id"]
    r = c.delete("/api/garments/s1").json()
    assert r["outfits_trimmed"] == [mine] and alone in r["outfits_removed"]
    o = next(o for o in c.get("/api/outfits").json()["outfits"] if o["id"] == mine)
    assert o["garments"] == ["t1", "b1"] and o["complete"] is False


def test_starting_over_keeps_handmade_looks(env, fake_models):  # noqa: F811
    c, app = env
    set_looks_model(c)
    whole, half = make(c, ["t1", "b1", "s2"]).json()["id"], make(c, ["t1"]).json()["id"]
    p = c.get("/api/looks/pending").json()
    assert (p["looks"], p["replaceable"]) == (4, 2)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert fake_models["existing"] == [whole]  # half a look is no example for the AI
    assert outfit_ids(c) == [half, whole, "fresh"]
    assert c.get("/api/analysis").json()["stale"] is False


@pytest.mark.parametrize("mode", ["", "?replace=true"])
def test_looks_made_changed_and_deleted_during_a_build_hold(env, fake_models, monkeypatch, mode):  # noqa: F811
    c, app = env
    set_looks_model(c)
    changed, deleted = make(c, ["t1", "b1", "s2"]).json()["id"], make(c, ["d1", "s2"]).json()["id"]
    real_run, made = __import__("backend.looks", fromlist=["run"]).run, []

    def run_meanwhile(inp, on_progress=None):
        result = real_run(inp, on_progress)
        made.append(make(c, ["d1", "s2"], name="New").json()["id"])
        assert c.put(f"/api/outfits/{changed}", json={"name": "Changed", "garments": ["t1", "b1"]}).status_code == 200
        assert c.delete(f"/api/outfits/{deleted}").status_code == 200  # an AI look answers 409 now
        return result

    monkeypatch.setattr("backend.looks.run", run_meanwhile)
    c.post(f"/api/outfits/generate{mode}")
    run_jobs(app)
    assert c.get("/api/looks/pending").json()["job"]["status"] == "done"
    assert outfit_ids(c) == [made[0], changed, *([] if mode else ["o1", "o2"]), "fresh"]
    o = c.get("/api/outfits").json()["outfits"][1]
    assert o["name"] == "Changed" and o["garments"] == ["t1", "b1"]
    assert c.get("/api/analysis").json()["stale"] is True


def test_a_piece_only_used_by_hand_is_still_new_to_the_ai(env):  # noqa: F811
    c, _ = env
    make(c, ["t2", "b1", "s1"])
    assert sorted(c.get("/api/looks/pending").json()["new"]) == ["s2", "t2"]
