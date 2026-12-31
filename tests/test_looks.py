"""Build looks, keep them valid after corrections, substitute on delete.

The looks model and the analysis are replaced with fakes; validation is the real one.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

import pipeline.analyze_wardrobe as analyze_mod
import pipeline.generate_outfits as gen_mod
import pipeline.llm as llm
from backend import ai_settings
from backend.app import create_app
from backend.models import Analysis, Garment, Outfit, OutfitGarment
from backend.settings import Settings
from pipeline.common import vocabulary

VOCAB = vocabulary()
OCC, TEMP = VOCAB["occasion"][0], VOCAB["temperature"][1]

PIECES = {
    "t1": "top", "t2": "top", "b1": "bottom", "s1": "shoes", "s2": "shoes", "d1": "dress",
}


def look(oid, garments, subs=None):
    return {"id": oid, "name": oid.title(), "garments": garments, "facets": {"occasion": [OCC], "temperature": [TEMP]},
            "temp_c": None, "palette": [], "scores": {"comfort": 0.5, "style": 0.5, "versatility": 0.5},
            "substitutions": subs or [], "note": ""}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    s = Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "none")
    app = create_app(s, start_worker=False)
    with TestClient(app) as c:
        with Session(app.state.engine) as db:
            for i, (gid, cat) in enumerate(PIECES.items()):
                db.add(Garment(id=gid, position=i, status="ready", reviewed=True,
                               inferred={"name": gid.upper(), "category": cat, "occasions": [OCC]}))
            db.flush()
            outfits = [look("o1", ["t1", "b1", "s1"], [{"replace": "s1", "with": ["s2"]}]), look("o2", ["d1", "s1"])]
            for pos, o in enumerate(outfits):
                db.add(Outfit(id=o["id"], position=pos, data={k: v for k, v in o.items() if k != "id"}))
                db.flush()
                for gid in o["garments"]:
                    db.add(OutfitGarment(outfit_id=o["id"], garment_id=gid))
            db.add(Analysis(id=1, data={"version": 1, "stats": {}}, stale=False))
            db.commit()
        monkeypatch.setattr(llm, "list_models", lambda choice, timeout=20: ["m"])
        yield c, app


def run_jobs(app) -> int:
    return app.state.worker.run_pending()


def outfit_ids(c):
    return [o["id"] for o in c.get("/api/outfits").json()["outfits"]]


def set_looks_model(c):
    assert c.put("/api/providers/openai", json={"api_key": "fake-" + "x" * 16}).status_code == 200
    assert c.patch("/api/settings", json={"looks": {"provider": "openai", "model": "gpt-5"}}).status_code == 200


def test_pending_counts_new_pieces_only(env):
    c, _ = env
    p = c.get("/api/looks/pending").json()
    # Pieces already in looks (imported) count as seen; t2 and s2 are in none.
    assert sorted(p["new"]) == ["s2", "t2"] and p["changed"] == [] and p["model"] is False
    assert p["job"] is None


def test_corrections_drop_looks_that_no_longer_hold(env):
    c, app = env
    c.patch("/api/garments/b1", json={"fields": {"material": "denim"}})  # harmless
    assert outfit_ids(c) == ["o1", "o2"]
    assert c.get("/api/analysis").json()["stale"] is False
    c.patch("/api/garments/t1", json={"fields": {"category": "shoes"}})  # o1 now has two shoes, no top
    assert outfit_ids(c) == ["o2"]
    assert c.get("/api/analysis").json()["stale"] is True
    # Undoing doesn't bring a dropped look back; Build new looks does that.
    c.patch("/api/garments/t1", json={"fields": {"category": None}})
    assert outfit_ids(c) == ["o2"]


def test_delete_swaps_in_a_recorded_substitute(env):
    c, _ = env
    r = c.delete("/api/garments/s1").json()
    assert r["outfits_swapped"] == ["o1"] and r["outfits_removed"] == ["o2"]
    o1 = c.get("/api/outfits").json()["outfits"][0]
    assert o1["id"] == "o1" and o1["garments"] == ["t1", "b1", "s2"] and o1["substitutions"] == []
    assert c.get("/api/analysis").json()["stale"] is True


def test_delete_does_not_swap_into_a_duplicate(env):
    c, app = env
    with Session(app.state.engine) as db:
        db.add(Outfit(id="o3", position=3, data={k: v for k, v in look("o3", ["t1", "b1", "s2"]).items() if k != "id"}))
        db.flush()
        for gid in ("t1", "b1", "s2"):
            db.add(OutfitGarment(outfit_id="o3", garment_id=gid))
        db.commit()
    r = c.delete("/api/garments/s1").json()
    assert r["outfits_swapped"] == [] and sorted(r["outfits_removed"]) == ["o1", "o2"]
    assert outfit_ids(c) == ["o3"]


def test_delete_outfit(env):
    c, _ = env
    assert c.delete("/api/outfits/o2").json() == {"deleted": "o2"}
    assert outfit_ids(c) == ["o1"]
    assert c.delete("/api/outfits/o2").status_code == 404


@pytest.fixture()
def fake_models(monkeypatch):
    calls = {"batches": None, "existing": None, "analyze": 0}

    def fake_generate(garments, batches, per_batch=8, existing=None, choice=None, on_batch=None, **kw):
        calls["batches"], calls["existing"], calls["choice"] = batches, [o["id"] for o in existing], choice
        if on_batch:
            on_batch(1, len(batches))
        new = [look("fresh", ["t2", "b1", "s2"]), look("broken", ["t2", "s2"])]  # second one is incomplete
        from pipeline.validate_outfits import validate_all
        kept, _ = validate_all(new, garments, existing=existing)
        return new, kept

    def fake_analyze(garments, outfits, args):
        calls["analyze"] += 1
        calls["analysis_llm"] = not args.no_llm
        return {"version": 1, "stats": {"outfits": len(outfits)}, "style_dna": {"summary": "fake"}}

    monkeypatch.setattr(gen_mod, "generate", fake_generate)
    monkeypatch.setattr(analyze_mod, "analyze", fake_analyze)
    return calls


def test_refresh_needs_a_looks_model(env, fake_models):
    c, _ = env
    r = c.post("/api/outfits/generate")
    assert r.status_code == 409 and "Settings" in r.json()["detail"]


def test_refresh_adds_looks_for_new_pieces_then_analyses(env, fake_models):
    c, app = env
    set_looks_model(c)
    p = c.post("/api/outfits/generate").json()
    assert p["job"]["status"] == "queued"
    assert c.post("/api/outfits/generate").status_code == 409  # one refresh at a time
    assert run_jobs(app) == 1

    assert fake_models["batches"] == [["s2", "t2"]] or sorted(fake_models["batches"][0]) == ["s2", "t2"]
    assert fake_models["existing"] == ["o1", "o2"] and fake_models["choice"].model == "gpt-5"
    assert outfit_ids(c) == ["o1", "o2", "fresh"]
    a = c.get("/api/analysis").json()
    assert a["stale"] is False and a["stats"] == {"outfits": 3} and fake_models["analysis_llm"]

    p = c.get("/api/looks/pending").json()
    assert p["new"] == [] and p["changed"] == [] and p["refreshed_at"]
    assert p["job"]["status"] == "done" and p["job"]["progress"] is None

    # A correction after the refresh shows as a changed piece and the looks it's in.
    c.patch("/api/garments/b1", json={"fields": {"warmth": 4}})
    p = c.get("/api/looks/pending").json()
    assert p["changed"] == ["b1"] and p["affected_looks"] == 2


def test_nothing_new_still_rechecks_and_analyses(env, fake_models):
    c, app = env
    set_looks_model(c)
    c.post("/api/outfits/generate")
    run_jobs(app)
    fake_models["batches"] = None
    c.post("/api/outfits/generate")
    run_jobs(app)
    assert fake_models["batches"] is None  # no anchors: no model call for looks
    assert fake_models["analyze"] == 2


def test_failed_refresh_keeps_the_looks(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)

    def boom(*a, **k):
        raise llm.LLMError("batch 1/1: openai rejected the API key (401)")

    monkeypatch.setattr(gen_mod, "generate", boom)
    c.post("/api/outfits/generate")
    run_jobs(app)
    p = c.get("/api/looks/pending").json()
    assert p["job"]["status"] == "failed" and "401" in p["job"]["error"]
    assert outfit_ids(c) == ["o1", "o2"] and sorted(p["new"]) == ["s2", "t2"]


def test_pieces_are_locked_while_looks_are_built(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    c.post("/api/outfits/generate")
    assert c.delete("/api/garments/t2").status_code == 409
    assert c.delete("/api/outfits/o1").status_code == 409
    assert c.patch("/api/garments/t2", json={"fields": {"warmth": 2}}).status_code == 409
    assert c.post("/api/garments/t2/reprocess?stage=image").status_code == 409
    assert c.patch("/api/garments/t2", json={"reviewed": False}).status_code == 200  # looks don't depend on it
    c.post("/api/looks/pause")
    assert c.patch("/api/garments/t2", json={"fields": {"warmth": 2}}).status_code == 200
    c.post("/api/looks/resume")
    assert c.delete("/api/garments/t2").status_code == 409
    c.post("/api/looks/stop")
    assert c.delete("/api/garments/t2").status_code == 200


def test_a_build_says_what_each_step_is_about(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    real, seen = gen_mod.generate, []

    def generate(*a, **k):
        seen.append(c.get("/api/looks/pending").json()["job"])
        return real(*a, **k)

    monkeypatch.setattr(gen_mod, "generate", generate)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert seen[0]["progress"] == "0/2" and seen[0]["replace"] is True
    assert [sorted(step) for step in seen[0]["plan"]] == [sorted(PIECES)]
    job = c.get("/api/looks/pending").json()["job"]
    assert job["progress"] is None and job["plan"] is None


def test_pieces_deleted_during_a_refresh_are_not_brought_back(env, fake_models, monkeypatch):
    c, app = env
    monkeypatch.setattr("backend.jobs.building_looks", lambda session: False)  # as if just before the lock
    set_looks_model(c)
    real_run = __import__("backend.looks", fromlist=["run"]).run

    def run_then_delete(inp, on_progress=None):
        result = real_run(inp, on_progress)
        assert c.delete("/api/garments/t2").status_code == 200  # while the model was working
        return result

    monkeypatch.setattr("backend.looks.run", run_then_delete)
    c.post("/api/outfits/generate")
    run_jobs(app)
    assert outfit_ids(c) == ["o1", "o2"]  # "fresh" used t2


def test_analysis_refresh_without_a_model_uses_statistics(env, fake_models):
    c, app = env
    c.patch("/api/garments/t1", json={"fields": {"category": "shoes"}})
    assert c.get("/api/analysis").json()["stale"] is True
    assert c.post("/api/analysis/refresh").status_code == 202
    run_jobs(app)
    a = c.get("/api/analysis").json()
    assert a["stale"] is False and a["stats"] == {"outfits": 1} and fake_models["analysis_llm"] is False


def test_looks_model_choice_is_validated(env):
    c, _ = env
    assert ai_settings.CATALOG["openai"]["tasks"].count("looks") == 1
    assert c.patch("/api/settings", json={"looks": {"provider": "openai", "model": "x"}}).status_code == 422


def plan_state(c, **state):
    assert c.put("/api/planner", json={"version": 2, **state}).status_code == 200


def test_starting_over_replaces_all_but_favourites_and_planned(env, fake_models):
    c, app = env
    set_looks_model(c)
    plan_state(c, favourites=["o2"], picks={"2020-01-01": "o1"})  # a day gone by doesn't count
    p = c.get("/api/looks/pending").json()
    assert (p["looks"], p["replaceable"]) == (2, 1)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert sorted(g for b in fake_models["batches"] for g in b) == sorted(PIECES)
    assert fake_models["existing"] == ["o2"] and outfit_ids(c) == ["o2", "fresh"]

    plan_state(c, favourites=[], locks={"2999-01-01": "fresh"})
    assert c.get("/api/looks/pending").json()["replaceable"] == 1
    plan_state(c, setAside={"2999-01-01": {"outfit": "fresh", "locked": True}})  # comes back after a special day
    assert c.get("/api/looks/pending").json()["replaceable"] == 1


@pytest.mark.parametrize("answer", ["error", "nothing"])
def test_starting_over_keeps_the_looks_when_it_fails(env, fake_models, monkeypatch, answer):
    c, app = env
    set_looks_model(c)

    def bad(*a, strict=False, **k):
        assert strict
        if answer == "error":
            raise llm.LLMError("out of credit")
        return [], []

    monkeypatch.setattr(gen_mod, "generate", bad)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert c.get("/api/looks/pending").json()["job"]["status"] == "failed" and outfit_ids(c) == ["o1", "o2"]


def test_a_look_planned_while_starting_over_is_kept(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    real_run = __import__("backend.looks", fromlist=["run"]).run

    def run_then_plan(inp, on_progress=None):
        result = real_run(inp, on_progress)
        plan_state(c, favourites=["o1"])
        return result

    monkeypatch.setattr("backend.looks.run", run_then_plan)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert outfit_ids(c) == ["o1", "fresh"]


def test_strict_generation_stops_at_the_first_failure(monkeypatch):
    calls = []

    def call_json(**kw):
        calls.append(kw["cache_parts"][-1])
        raise llm.LLMError("limit")

    monkeypatch.setattr(llm, "call_json", call_json)
    clothes = [{"id": "t1", "name": "t1", "category": "top"}]
    choice = llm.LLMChoice("lumen", "m", "k")
    with pytest.raises(llm.LLMError):
        gen_mod.generate(clothes, [["t1"], ["t1"]], choice=choice, strict=True, salt="start-1")
    assert calls == ["start-1"]


def interrupt(c, monkeypatch, *actions):
    """Press the buttons while the looks model is working on its first request."""
    real = gen_mod.generate
    pressed = []

    def generate(*a, **k):
        if not pressed:
            pressed.extend(c.post(f"/api/looks/{x}").json()["job"]["status"] for x in actions)
        return real(*a, **k)

    monkeypatch.setattr(gen_mod, "generate", generate)
    return pressed


def test_a_looks_build_can_be_paused_and_continued(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    assert interrupt(c, monkeypatch, "pause") == []
    c.post("/api/outfits/generate?replace=true")
    assert run_jobs(app) == 1 and outfit_ids(c) == ["o1", "o2"] and fake_models["analyze"] == 0
    app.state.worker.recover()  # still paused after a restart
    c.post("/api/jobs/resume")  # that's the photos' button
    assert run_jobs(app) == 0 and c.get("/api/looks/pending").json()["job"]["status"] == "held"
    assert c.post("/api/outfits/generate").status_code == 409  # would otherwise join the paused one
    c.post("/api/looks/resume")
    assert run_jobs(app) == 1 and outfit_ids(c) == ["fresh"]
    assert c.post("/api/looks/stop").json()["job"]["status"] == "done"  # nothing left to stop


def test_a_looks_build_can_be_stopped(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    pressed = interrupt(c, monkeypatch, "stop")
    c.post("/api/outfits/generate?replace=true")
    assert run_jobs(app) == 1 and pressed == ["stopped"]
    assert outfit_ids(c) == ["o1", "o2"] and c.get("/api/looks/pending").json()["job"]["status"] == "stopped"
    c.post("/api/looks/resume")
    assert run_jobs(app) == 0  # stopped for good
    c.post("/api/outfits/generate?replace=true")
    assert run_jobs(app) == 1 and outfit_ids(c) == ["fresh"]


def test_pausing_during_the_analysis_changes_nothing(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)

    def analyze(garments, outfits, args):
        c.post("/api/looks/pause")
        args.check()

    monkeypatch.setattr(analyze_mod, "analyze", analyze)
    c.post("/api/outfits/generate?replace=true")
    run_jobs(app)
    assert outfit_ids(c) == ["o1", "o2"] and c.get("/api/looks/pending").json()["job"]["status"] == "held"


def test_pause_then_continue_during_one_request_still_finishes(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    interrupt(c, monkeypatch, "pause", "resume")
    c.post("/api/outfits/generate?replace=true")
    assert run_jobs(app) == 2 and outfit_ids(c) == ["fresh"]


def test_a_failed_analysis_keeps_the_old_notes(env, fake_models, monkeypatch):
    c, app = env
    set_looks_model(c)
    c.post("/api/analysis/refresh")
    run_jobs(app)
    monkeypatch.setattr(analyze_mod, "analyze", lambda *a: {"style_dna": {"summary": "counted"}, "failed": "lumen 503"})

    c.post("/api/analysis/refresh")
    run_jobs(app)
    assert c.get("/api/analysis").json()["style_dna"]["summary"] == "fake"
    job = c.get("/api/looks/pending").json()["job"]
    assert job["status"] == "failed" and "lumen 503" in job["error"]

    c.post("/api/outfits/generate")  # the looks are still added, and the old notes marked out of date
    run_jobs(app)
    a = c.get("/api/analysis").json()
    assert "fresh" in outfit_ids(c) and a["style_dna"]["summary"] == "fake" and a["stale"] is True
