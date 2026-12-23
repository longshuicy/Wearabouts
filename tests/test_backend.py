"""Read-only API, media and planner sync."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import Settings
from tests.seed import seed_wardrobe


@pytest.fixture()
def settings(tmp_path: Path) -> Settings:
    return Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "no-dist")


@pytest.fixture()
def client(settings: Settings, tmp_path: Path) -> TestClient:
    seed_wardrobe(settings, tmp_path)
    with TestClient(create_app(settings)) as c:
        yield c


def test_wardrobe_matches_web_contract(client):
    w = client.get("/api/wardrobe").json()
    assert set(w) >= {"garments", "outfits", "analysis", "config", "planner"}
    by_id = {g["id"]: g for g in w["garments"]}
    assert list(by_id) == ["img-0001", "img-0002", "img-0003"]  # position order

    tee = by_id["img-0001"]
    assert tee["material"] == "cotton"  # your correction wins over the AI's label
    assert tee["user_set"] == ["material"]
    assert tee["reviewed"] is True and tee["status"] == "ready"
    assert "rotate" not in tee and "retouch" not in tee  # image settings aren't labels
    assert tee["image"].startswith("media/garments/img-0001.") and tee["image"].endswith(".webp")
    assert by_id["img-0002"]["reviewed"] is False
    assert by_id["img-0003"]["image"] is None

    assert [o["id"] for o in w["outfits"]] == ["easy", "solo"]
    assert w["outfits"][0]["garments"] == ["img-0001", "img-0002", "img-0003"]
    assert w["analysis"]["stats"] == {"garments": 3}
    assert w["config"]["version"] == 1 and "preferences" in w["config"]
    assert w["planner"] == {"state": None, "revision": 0, "updated_at": None}


def test_single_resources(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/api/garments/img-0002").json()["name"] == "Jeans"
    assert client.get("/api/garments/nope").status_code == 404
    assert len(client.get("/api/garments").json()["garments"]) == 3
    assert len(client.get("/api/outfits").json()["outfits"]) == 2


def test_media_serves_hashed_images_only(client):
    url = client.get("/api/garments/img-0001").json()["image"]
    large = client.get(f"/{url}")
    assert large.status_code == 200 and large.headers["content-type"] == "image/webp"
    assert "immutable" in large.headers["cache-control"]
    small = client.get(f"/{url.replace('.webp', '.480.webp')}")
    assert small.status_code == 200 and small.content != large.content
    # img-0002 had no 480 px file; the large one stands in.
    jeans = client.get("/api/garments/img-0002").json()["image"]
    assert client.get(f"/{jeans.replace('.webp', '.480.webp')}").status_code == 200

    assert client.get("/media/garments/img-0001.webp").status_code == 404  # unhashed name
    assert client.get("/media/garments/..%2Fwearabouts.db").status_code == 404
    assert client.get("/media/garments/%2E%2E").status_code == 404


def test_planner_saves_and_detects_conflicts(client):
    state = {"version": 2, "locks": {"2026-12-11": "easy"}, "favourites": ["easy"]}
    first = client.put("/api/planner", json=state, headers={"If-Match": "0"})
    assert first.status_code == 200 and first.json()["revision"] == 1
    assert client.get("/api/planner").json()["state"] == state

    # Another device saved revision 2 meanwhile; a save based on revision 1 must not win.
    newer = {**state, "favourites": []}
    assert client.put("/api/planner", json=newer, headers={"If-Match": "1"}).json()["revision"] == 2
    stale = client.put("/api/planner", json={"version": 2, "locks": {}}, headers={"If-Match": "1"})
    assert stale.status_code == 409
    assert stale.json()["state"] == newer and stale.json()["revision"] == 2

    assert client.put("/api/planner", json=state, headers={"If-Match": "x"}).status_code == 400
    assert client.get("/api/wardrobe").json()["planner"]["revision"] == 2


def test_serves_built_web_app(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>Wearabouts</title>")
    s = Settings(data_dir=tmp_path / "data2", web_dist=dist)
    with TestClient(create_app(s)) as c:
        assert "Wearabouts" in c.get("/").text
        assert c.get("/api/health").status_code == 200
