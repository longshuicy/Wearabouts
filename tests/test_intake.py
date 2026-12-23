"""Photo upload, background jobs, corrections, re-processing and delete.

rembg and the labelling model are replaced with fakes; jobs run in the test's thread via
app.state.worker.run_pending().
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import pipeline.classify_garments as classify
import pipeline.orient as orient
import pipeline.process_images as process
from backend import ai_settings
from backend.app import create_app
from pipeline.llm import LLMChoice
from backend.settings import Settings
from tests.seed import seed_wardrobe


REAL_UPRIGHT = orient.upright_turn


def jpeg(colour=(120, 30, 30), size=(64, 48)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, colour).save(buf, "JPEG")
    return buf.getvalue()


@pytest.fixture()
def fakes(monkeypatch):
    calls = {"cutout": [], "label": [], "upright": [], "turn": 0}  # turn: what the upright check answers

    def fake_cutout(src: Path, opts=None, rotate: float = 0):
        calls["cutout"].append((src.name, rotate, opts.clean))
        im = Image.open(src).convert("RGBA")
        return (im.rotate(rotate, expand=True) if rotate else im), [1.0, 1.0, 1.0]

    def fake_classify(gid: str, img: Path, force: bool = False, choice=None, rules=None):
        calls["rules"] = rules
        assert choice is not None and choice.model == "vision-model"
        calls["label"].append((gid, force))
        calls["label_size"] = Image.open(img).size
        return {"name": "Red wool jumper", "category": "top", "formality": 2, "warmth": 4,
                "styles": ["classic"], "colors": [{"name": "red", "hex": "#AA2222", "share": 1.0}]}, False

    def fake_upright(gid: str, img: Path, choice):
        calls["upright"].append(gid)
        if isinstance(calls["turn"], Exception):
            raise calls["turn"]
        return calls["turn"]

    monkeypatch.setattr(orient, "upright_turn", fake_upright)
    monkeypatch.setattr(process, "cutout", fake_cutout)
    monkeypatch.setattr(classify, "classify_image", fake_classify)
    monkeypatch.setattr(ai_settings, "llm_choice",
                        lambda session, settings, task: LLMChoice("lumen", "vision-model", "k"))
    return calls


@pytest.fixture()
def app_client(tmp_path):
    s = Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "none")
    app = create_app(s, start_worker=False)
    with TestClient(app) as c:
        yield c, app, s


def run_jobs(app) -> int:
    return app.state.worker.run_pending()


def upload(c, *names, data=None):
    files = [("photos", (n, data or jpeg(), "image/jpeg")) for n in names]
    return c.post("/api/garments", files=files)


def test_upload_processes_and_labels(app_client, fakes):
    c, app, s = app_client
    r = upload(c, "IMG_1.JPG", "IMG_2.jpeg")
    assert r.status_code == 201
    made = r.json()["garments"]
    assert [g["id"] for g in made] == ["img-1", "img-2"]
    assert all(g["status"] == "processing" and g["image"] is None and g["reviewed"] is False for g in made)
    assert len(c.get("/api/jobs").json()["jobs"]) == 2

    assert run_jobs(app) == 4  # process + label, for each photo
    g = c.get("/api/garments/img-1").json()
    assert g["status"] == "ready" and g["name"] == "Red wool jumper" and g["category"] == "top"
    assert g["image"] and c.get(f"/{g['image']}").status_code == 200
    assert c.get(f"/{g['image'].replace('.webp', '.480.webp')}").status_code == 200
    assert c.get("/api/jobs").json()["jobs"] == []
    assert len(list((s.originals_dir / "img-1").iterdir())) == 1


def test_upload_ids_never_collide(app_client, fakes):
    c, app, _ = app_client
    upload(c, "shirt.jpg")
    r = upload(c, "shirt.jpg", "shirt.jpg")
    assert [g["id"] for g in r.json()["garments"]] == ["shirt-2", "shirt-3"]


def test_upload_rejects_non_photos_and_saves_nothing(app_client, fakes):
    c, _, s = app_client
    files = [("photos", ("ok.jpg", jpeg(), "image/jpeg")), ("photos", ("notes.txt", b"hi", "text/plain"))]
    r = c.post("/api/garments", files=files)
    assert r.status_code == 400 and "notes.txt" in r.json()["detail"]
    fake = c.post("/api/garments", files=[("photos", ("fake.jpg", b"not an image", "image/jpeg"))])
    assert fake.status_code == 400
    assert c.get("/api/garments").json()["garments"] == []
    assert not s.originals_dir.exists() or not any(s.originals_dir.iterdir())


def test_corrections_win_over_ai_and_survive_relabel(app_client, fakes):
    c, app, _ = app_client
    upload(c, "a.jpg")
    run_jobs(app)
    r = c.patch("/api/garments/a", json={"fields": {"name": "Grandma's jumper", "material": "wool", "comfort": 5}})
    g = r.json()
    assert r.status_code == 200 and g["name"] == "Grandma's jumper" and g["reviewed"] is True
    assert g["user_set"] == ["comfort", "material", "name"]

    c.post("/api/garments/a/reprocess", params={"stage": "label"})
    run_jobs(app)
    assert fakes["label"][-1] == ("a", True)
    g = c.get("/api/garments/a").json()
    assert g["name"] == "Grandma's jumper" and g["category"] == "top"

    # null hands the field back to the AI
    g = c.patch("/api/garments/a", json={"fields": {"name": None}}).json()
    assert g["name"] == "Red wool jumper" and "name" not in g["user_set"]


@pytest.mark.parametrize("fields", [
    {"category": "hat"}, {"formality": 9}, {"formality": True}, {"styles": ["goth"]},
    {"name": ""}, {"image": "x.webp"}, {"seasons": "winter"},
])
def test_bad_corrections_are_rejected(app_client, fakes, fields):
    c, app, _ = app_client
    upload(c, "a.jpg")
    run_jobs(app)
    assert c.patch("/api/garments/a", json={"fields": fields}).status_code == 422


def test_quarter_turn_is_instant_and_can_be_restored(app_client, fakes):
    c, app, s = app_client
    upload(c, "a.jpg")
    run_jobs(app)
    before = c.get("/api/garments/a").json()["image"]
    cutouts, labels = len(fakes["cutout"]), len(fakes["label"])

    g = c.patch("/api/garments/a", json={"image_settings": {"rotate": -90}}).json()
    assert g["status"] == "ready" and g["image_settings"]["rotate"] == 270 and g["rotate_home"] == 0
    assert c.get(f"/{g['image']}").status_code == 200
    g = c.patch("/api/garments/a", json={"image_settings": {"rotate": g["rotate_home"]}}).json()
    assert g["image_settings"]["rotate"] == 0 and c.get(f"/{g['image']}").status_code == 200
    # No new cut-out or labels, and only the current image is left on disk.
    assert run_jobs(app) == 0
    assert (len(fakes["cutout"]), len(fakes["label"])) == (cutouts, labels)
    assert len(list(s.images_dir.glob("a.*.webp"))) == 2
    assert g["image"] == before or c.get(f"/{before}").status_code == 404
    assert c.patch("/api/garments/a", json={"image_settings": {"spin": 1}}).status_code == 422


def test_tilted_rotation_makes_a_new_cutout_without_relabelling(app_client, fakes):
    c, app, s = app_client
    upload(c, "a.jpg")
    run_jobs(app)
    labels = len(fakes["label"])
    g = c.patch("/api/garments/a", json={"image_settings": {"rotate": 30}}).json()
    assert g["status"] == "processing"
    # A quarter turn while that is waiting joins it.
    assert c.patch("/api/garments/a", json={"image_settings": {"rotate": 120}}).json()["status"] == "processing"
    assert run_jobs(app) == 1
    assert fakes["cutout"][-1][1] == 120.0
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["rotate_home"] == 0 and len(fakes["label"]) == labels


def test_replace_photo_processes_and_labels_again(app_client, fakes):
    c, app, s = app_client
    upload(c, "a.jpg")
    run_jobs(app)
    c.patch("/api/garments/a", json={"reviewed": True})
    r = c.put("/api/garments/a/photo", files={"photo": ("new.jpg", jpeg((10, 200, 10)), "image/jpeg")})
    assert r.status_code == 200 and r.json()["reviewed"] is False
    run_jobs(app)
    assert [n for n, *_ in fakes["cutout"]][-1] != fakes["cutout"][0][0]
    assert len(fakes["label"]) == 2
    assert len(list((s.originals_dir / "a").iterdir())) == 2  # the old original is kept


def test_failures_show_on_the_piece_and_can_be_retried(app_client, fakes, monkeypatch):
    c, app, _ = app_client
    monkeypatch.setattr(process, "cutout", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no garment detected")))
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "failed" and "no garment" in g["error"]

    monkeypatch.setattr(process, "cutout", lambda src, opts=None, rotate=0: (Image.open(src).convert("RGBA"), None))
    monkeypatch.setattr(classify, "classify_image", lambda gid, img, force=False, choice=None, rules=None: ({"name": "Tee"}, False))
    c.post("/api/garments/a/reprocess", params={"stage": "image"})
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["error"] is None and g["name"] == "Tee"  # labelled since it never was


def test_without_a_labelling_model_pieces_wait_for_you(app_client, fakes, monkeypatch):
    c, app, _ = app_client
    monkeypatch.setattr(ai_settings, "llm_choice", lambda session, settings, task: None)
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["image"] and "Not labelled" in g["error"]
    assert fakes["label"] == []


def test_delete_removes_files_looks_and_queued_jobs(tmp_path, fakes):  # noqa: F811
    s = Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "none")
    seed_wardrobe(s, tmp_path)
    app = create_app(s, start_worker=False)
    with TestClient(app) as c:
        c.patch("/api/garments/img-0001", json={"image_settings": {"rotate": 45}})  # queues a job
        r = c.delete("/api/garments/img-0001")
        assert r.status_code == 200 and sorted(r.json()["outfits_removed"]) == ["easy", "solo"]
        assert c.get("/api/garments/img-0001").status_code == 404
        assert c.get("/api/outfits").json()["outfits"] == []
        assert c.get("/api/analysis").json()["stale"] is True
        assert not list(s.images_dir.glob("img-0001.*"))
        assert not (s.originals_dir / "img-0001").exists()
        assert run_jobs(app) == 0
        assert c.delete("/api/garments/img-0001").status_code == 404


def test_reprocess_uses_the_stored_photo_and_keeps_labels(tmp_path, fakes):  # noqa: F811
    s = Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "none")
    seed_wardrobe(s, tmp_path)
    app = create_app(s, start_worker=False)
    with TestClient(app) as c:
        old = c.get("/api/garments/img-0002").json()["image"]
        c.post("/api/garments/img-0002/reprocess", params={"stage": "image"})
        run_jobs(app)
        assert fakes["cutout"][-1][0].endswith(".jpg")  # the original photo it was uploaded with
        assert fakes["cutout"][-1][1] == 10.0  # its rotation carried over
        assert fakes["label"] == []  # it already had labels
        g = c.get("/api/garments/img-0002").json()
        assert g["image"] != old and g["name"] == "Jeans"


def test_waiting_photos_can_be_paused_and_resumed(app_client, fakes):
    c, app = app_client[:2]
    ids = [g["id"] for g in upload(c, "a.jpg", "b.jpg", "c.jpg").json()["garments"]]
    status = lambda: [c.get(f"/api/garments/{i}").json()["status"] for i in ids]  # noqa: E731
    assert c.post("/api/jobs/pause").json() == {"paused": 3}
    assert run_jobs(app) == 0 and status() == ["paused"] * 3 and fakes["cutout"] == []

    c.post(f"/api/garments/{ids[1]}/reprocess")  # start just one: processed once and labelled
    run_jobs(app)
    assert status() == ["paused", "ready", "paused"] and len(fakes["cutout"]) == 1
    assert c.get(f"/api/garments/{ids[1]}").json()["name"] == "Red wool jumper"

    c.delete(f"/api/garments/{ids[2]}")
    assert c.post("/api/jobs/resume").json() == {"resumed": 1}
    run_jobs(app)
    assert c.get(f"/api/garments/{ids[0]}").json()["status"] == "ready" and len(fakes["cutout"]) == 2


def test_sideways_photo_is_turned_before_labelling(app_client, fakes):
    c, app, s = app_client
    fakes["turn"] = 90
    upload(c, "a.jpg")  # 64 x 48
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["image_settings"]["rotate"] == 90 and g["rotate_home"] == 0
    size = lambda g: Image.open(io.BytesIO(c.get(f"/{g['image']}").content)).size  # noqa: E731
    assert size(g)[0] < size(g)[1]  # stands up now
    assert fakes["label_size"][0] < fakes["label_size"][1]  # and the labels came from the turned picture
    assert len(fakes["cutout"]) == 1 and len(list((s.images_dir).glob("a.*"))) == 2  # no old images left

    c.patch("/api/garments/a", json={"image_settings": {"rotate": 0}})  # undone by the user: stays undone
    c.post("/api/garments/a/reprocess", params={"stage": "label"})
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["image_settings"]["rotate"] == 0 and size(g)[0] > size(g)[1] and fakes["upright"] == ["a"]

    c.put("/api/garments/a/photo", files={"photo": ("n.jpg", jpeg((1, 90, 1)), "image/jpeg")})  # new photo: checked again
    run_jobs(app)
    assert c.get("/api/garments/a").json()["image_settings"]["rotate"] == 90 and len(fakes["upright"]) == 2


def test_labels_still_come_when_the_upright_check_fails(app_client, fakes):
    c, app, _ = app_client
    fakes["turn"] = RuntimeError("offline")
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["name"] == "Red wool jumper" and not g["image_settings"].get("rotate")
    fakes["turn"] = 180
    c.post("/api/garments/a/reprocess", params={"stage": "label"})  # checked next time
    run_jobs(app)
    assert c.get("/api/garments/a").json()["image_settings"]["rotate"] == 180


def test_turning_while_labelling_keeps_the_users_turn(app_client, fakes, monkeypatch):
    c, app, _ = app_client

    def user_turns(gid, img, choice):
        c.patch(f"/api/garments/{gid}", json={"image_settings": {"rotate": 180}})
        return 90

    monkeypatch.setattr(orient, "upright_turn", user_turns)
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["image_settings"]["rotate"] == 180


@pytest.mark.parametrize("kind,picks,turn", [
    ("clothing", (90, 90), 90), ("clothing", (90, 270), 0), ("clothing", (0,), 0), ("shoes", (90,), 0),
    ("clothing", (None,), 0),
])
def test_upright_check(tmp_path, monkeypatch, kind, picks, turn):
    """The real check; only the model's answers are faked."""
    import pipeline.common as common
    from pipeline import llm

    monkeypatch.setattr(common, "CACHE_DIR", tmp_path)
    img = tmp_path / "a.webp"
    Image.new("RGBA", (40, 20), (20, 20, 200, 255)).save(img)
    asked = []

    def answer(**kw):
        shown = kw["cache_parts"][-1]
        pick = picks[len(asked)]
        asked.append(shown)
        return {"kind": kind, "upright": "unclear" if pick is None else "ABCD"[shown.index(pick // 90)]}, False

    monkeypatch.setattr(llm, "call_json", answer)
    assert REAL_UPRIGHT("a", img, LLMChoice("lumen", "m", "k")) == turn
    assert len(asked) == len(picks) and (len(asked) < 2 or asked[0] != asked[1])


def test_own_edits_go_before_waiting_uploads(app_client, fakes):
    c, app, _ = app_client
    upload(c, "done.jpg")
    run_jobs(app)
    upload(c, "b1.jpg", "b2.jpg", "b3.jpg")
    c.patch("/api/garments/done", json={"image_settings": {"light": "yellow"}})
    c.post("/api/jobs/pause")
    c.post("/api/jobs/resume")
    c.post("/api/garments/b3/reprocess")  # started by hand
    fakes["cutout"].clear()
    order = []
    while app.state.worker.run_next(("process",)):
        order.append(next(i for i in ("done", "b1", "b2", "b3") if i not in order
                          and c.get(f"/api/garments/{i}").json()["status"] != "processing"))
    assert set(order[:2]) == {"done", "b3"} and order[2:] == ["b1", "b2"]
