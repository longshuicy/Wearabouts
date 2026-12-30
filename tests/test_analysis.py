"""The model's part of the wardrobe analysis: what is kept from it, and what happens without it."""

from __future__ import annotations

import pytest

import pipeline.analyze_wardrobe as mod
import pipeline.llm as llm
from tests.test_handmade import FLATS, JEANS, TEE

CLOTHES = [{**TEE, "styles": ["minimalist"]}, JEANS, FLATS]
CHOICE = llm.LLMChoice("claude", "m", "k")


@pytest.fixture(autouse=True)
def no_cache(tmp_path, monkeypatch):
    monkeypatch.setattr("pipeline.common.CACHE_DIR", tmp_path)


def test_profile_and_inspiration_keep_only_pieces_you_own(monkeypatch):
    seen = {}

    def answer(**kw):
        seen.update(kw)
        return {
            "style_dna": {"headline": "Tees and jeans", "summary": "S", "silhouettes": [], "aesthetics": [],
                          "traits": [{"aspect": "colors", "note": "N"}],
                          "formulas": [{"name": "A", "garments": ["tee", "jeans", "gone"], "note": "N"},
                                       {"name": "B", "garments": ["gone", "tee"], "note": "N"}]},
            "inspiration": {"styles": [{"name": "French casual", "why": "W", "try_it": "T", "garments": ["tee", "gone"]}],
                            "brands": [{"name": "X", "price": "budget", "known_for": "K", "why": "W"}],
                            "searches": ["tee and jeans"]},
        }, False

    monkeypatch.setattr(llm, "call_json", answer)
    a = mod.analyze(CLOTHES, [], mod.analysis_args(CHOICE, persona="Loves linen."))
    assert [f["garments"] for f in a["style_dna"]["formulas"]] == [["tee", "jeans"]]
    assert a["inspiration"]["styles"][0]["garments"] == ["tee"] and a["inspiration"]["brands"][0]["name"] == "X"
    assert "failed" not in a and "Loves linen." in str(seen["content"])
    assert a["stats"]["styles"] == {"minimalist": 1}
    assert {"style_dna", "inspiration"} <= set(seen["schema"]["properties"])


def test_without_a_model_there_are_statistics_but_no_ideas():
    a = mod.analyze(CLOTHES, [], mod.analysis_args(None))
    assert a["inspiration"] is None and a["style_dna"]["summary"] and "failed" not in a


def test_a_failing_model_is_reported(monkeypatch):
    def down(**kw):
        raise llm.LLMError("lumen 503")

    monkeypatch.setattr(llm, "call_json", down)
    assert mod.analyze(CLOTHES, [], mod.analysis_args(CHOICE))["failed"] == "lumen 503"


def test_own_laundry_rules_reach_the_statistics():
    def tops(**kw):
        return next(r for r in mod.analyze(CLOTHES, [], mod.analysis_args(None, **kw))["stats"]["laundry"] if r["by_group"].get("jeans") or r["by_group"].get("bottoms"))

    assert tops(wears={"jeans": 1, "bottoms": 1, "gone": 2})["weekly_capacity"] < tops()["weekly_capacity"]
