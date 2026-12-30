"""AI providers and keys, model choice per task, and AI enhancement.

No network: model lists, the image model and rembg are replaced with fakes.
"""

from __future__ import annotations

import sqlite3

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import pipeline.llm as llm
import pipeline.process_images as process
import pipeline.retouch as retouch
from backend import storage
from backend.app import create_app
from backend.settings import Settings
from tests.test_intake import fakes, jpeg, run_jobs, upload  # noqa: F401  (fixture + helpers)

FAKE_KEY = "fake-" + "x" * 16 + "WXYZ"  # made up; ends in WXYZ so the masked hint is predictable


@pytest.fixture()
def models_ok(monkeypatch):
    seen = []

    def fake_list(choice, timeout=20):
        seen.append(choice)
        if choice.api_key == "bad":
            raise llm.LLMError("the provider rejected this key")
        return ["gpt-image-2.6-sunburst", "gpt-5", "dall-e-3"] if choice.provider == "openai" else ["model-a", "model-b"]

    monkeypatch.setattr(llm, "list_models", fake_list)
    return seen


@pytest.fixture()
def make_client(tmp_path):
    s = Settings(data_dir=tmp_path / "data", web_dist=tmp_path / "none")
    clients = []

    def start():
        app = create_app(s, start_worker=False)
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        return c, app, s

    yield start
    for c in clients:
        c.__exit__(None, None, None)


REAL_RETOUCH = retouch.retouch


@pytest.fixture()
def enhance_fake(monkeypatch):
    calls = []

    def fake_retouch(rgba, choice, note=None, force=False, colour_lock=1.0, transparent=False, used=None, rules=None, hint=None):
        if used is not None:
            priced = choice.provider == "gemini"
            used.append({"provider": choice.provider, "model": choice.model, "input_tokens": 1500, "output_tokens": 1120,
                         "cost": 0.034 if priced else None, "estimated": not priced})
        calls.append({"note": note, "provider": choice.provider, "model": choice.model,
                      "quality": choice.quality, "transparent": transparent, "force": force, "rules": rules, "hint": hint})
        if choice.provider == "openai" and transparent:
            out = Image.new("RGBA", (40, 40), (0, 0, 0, 0))
            out.paste(Image.new("RGBA", (20, 20), (200, 30, 30, 255)), (10, 10))
            return out, False
        return Image.new("RGB", (40, 40), (255, 255, 255)), False  # Gemini: white background

    def fake_remove_bg(img, session):
        out = img.convert("RGBA")
        out.paste(Image.new("RGBA", (10, 10), (0, 0, 255, 255)), (5, 5))
        alpha = Image.new("L", out.size, 0)
        alpha.paste(255, (5, 5, 15, 15))
        out.putalpha(alpha)
        calls.append({"rembg": True})
        return out

    monkeypatch.setattr(retouch, "retouch", fake_retouch)
    monkeypatch.setattr(process, "remove_background", fake_remove_bg)
    monkeypatch.setattr(process, "get_session", lambda model: None)
    return calls


def add_key(c, name, key=FAKE_KEY, **kw):
    return c.put(f"/api/providers/{name}", json={"api_key": key, **kw})


def test_env_keys_are_imported_once_and_never_shown(make_client, monkeypatch, models_ok):
    monkeypatch.setenv("LUMEN_API_KEY", FAKE_KEY)
    c, app, s = make_client()
    v = c.get("/api/settings").json()
    lumen = next(p for p in v["providers"] if p["name"] == "lumen")
    assert lumen["has_key"] and lumen["key_hint"] == "WXYZ" and lumen["ready"]
    assert v["ai"]["labelling"] == {"provider": "lumen", "model": llm.LUMEN_VISION_MODEL}
    assert v["ai"]["looks"] == {"provider": "lumen", "model": llm.LUMEN_MODEL}
    assert v["ai"]["enhance"]["enabled"] is False
    assert FAKE_KEY not in c.get("/api/settings").text
    assert FAKE_KEY not in c.get("/api/wardrobe").text
    raw = sqlite3.connect(s.db_path).execute("select key_encrypted from providers").fetchone()[0]
    assert FAKE_KEY not in raw  # encrypted at rest
    assert models_ok == []  # importing from .env doesn't call out

    # Removing it sticks: .env is not imported again on the next start.
    c.delete("/api/providers/lumen")
    c.__exit__(None, None, None)
    c2, _, _ = make_client()
    v2 = c2.get("/api/settings").json()
    assert not next(p for p in v2["providers"] if p["name"] == "lumen")["has_key"]
    assert v2["ai"]["labelling"] is None


def test_keys_are_tested_before_saving(make_client, models_ok):
    c, _, _ = make_client()
    bad = add_key(c, "openai", "bad")
    assert bad.status_code == 400 and "rejected" in bad.json()["detail"]
    assert not next(p for p in c.get("/api/settings").json()["providers"] if p["name"] == "openai")["has_key"]
    good = add_key(c, "openai")
    assert good.status_code == 200
    openai = next(p for p in good.json()["providers"] if p["name"] == "openai")
    assert openai["has_key"] and openai["tested_at"] and openai["key_hint"] == "WXYZ"
    assert c.get("/api/providers/openai/models", params={"task": "enhance"}).json()["models"] == ["gpt-image-2.6-sunburst"]
    assert c.get("/api/providers/gemini/models").status_code == 409
    assert add_key(c, "nope").status_code == 404
    assert add_key(c, "openai", "  ").status_code == 400


def test_custom_provider_needs_a_url(make_client, models_ok):
    c, _, _ = make_client()
    assert c.put("/api/providers/custom", json={"api_key": "x" * 10}).status_code == 400
    assert c.put("/api/providers/custom", json={"base_url": "ftp://box"}).status_code == 400
    r = c.put("/api/providers/custom", json={"base_url": "http://localhost:11434/v1/"})
    assert r.status_code == 200
    custom = next(p for p in r.json()["providers"] if p["name"] == "custom")
    assert custom["ready"] and custom["base_url"] == "http://localhost:11434/v1"
    assert models_ok[-1].url == "http://localhost:11434/v1"
    ok = c.patch("/api/settings", json={"labelling": {"provider": "custom", "model": "qwen2.5vl"}})
    assert ok.status_code == 200 and ok.json()["ai"]["labelling"]["provider"] == "custom"


@pytest.mark.parametrize("patch", [
    {"labelling": {"provider": "claude", "model": "x"}},  # no key yet
    {"labelling": {"provider": "openai", "model": ""}},
    {"labelling": {"provider": "skynet", "model": "x"}},
    {"enhance": {"enabled": True, "provider": "lumen"}},  # Lumen can't make images
    {"enhance": {"enabled": True, "provider": "gemini"}},  # no Gemini key
    {"enhance": {"quality": "ultra"}},
    {"colour": "blue"},
])
def test_bad_settings_are_rejected(make_client, models_ok, patch):
    c, _, _ = make_client()
    add_key(c, "openai")
    assert c.patch("/api/settings", json=patch).status_code == 422


def test_labelling_uses_the_chosen_model(make_client, models_ok, fakes, monkeypatch):  # noqa: F811
    from backend import ai_settings

    monkeypatch.undo()  # use the real Settings-based choice instead of the fixture's
    import pipeline.classify_garments as classify

    seen = []
    monkeypatch.setattr(process, "cutout", lambda src, opts=None, rotate=0: (Image.open(src).convert("RGBA"), None))
    monkeypatch.setattr(classify, "classify_image",
                        lambda gid, img, force=False, choice=None, rules=None: (seen.append(choice) or {"name": "Tee"}, False))
    monkeypatch.setattr(llm, "list_models", lambda choice, timeout=20: ["m"])
    c, app, _ = make_client()
    add_key(c, "openai")
    c.patch("/api/settings", json={"labelling": {"provider": "openai", "model": "gpt-5"}})
    upload(c, "a.jpg")
    run_jobs(app)
    assert seen[0].provider == "openai" and seen[0].model == "gpt-5" and seen[0].api_key == FAKE_KEY
    assert c.get("/api/garments/a").json()["name"] == "Tee"
    assert ai_settings.CATALOG["openai"]["label"] == "OpenAI"


def enable_enhance(c, provider="openai", **extra):
    add_key(c, provider)
    r = c.patch("/api/settings", json={"enhance": {"enabled": True, "auto": True, "provider": provider, **extra}})
    assert r.status_code == 200, r.text
    return r.json()["ai"]["enhance"]


def test_enhancement_with_openai_returns_a_cutout(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, s = make_client()
    e = enable_enhance(c, quality="high")
    assert e["model"] == "gpt-image-2.6-sunburst"  # default filled in
    upload(c, "a.jpg")
    run_jobs(app)  # process, label, enhance
    g = c.get("/api/garments/a").json()
    assert g["enhanced"] and g["enhance_status"] == "done" and ".ai.webp" in g["image"]
    assert ".ai." not in g["basic_image"] and c.get(f"/{g['basic_image']}").status_code == 200  # kept, to compare
    call = enhance_fake[-1]
    assert call["provider"] == "openai" and call["transparent"] and call["quality"] == "high"
    assert not any(x.get("rembg") for x in enhance_fake)  # transparent output needs no rembg
    with Image.open(s.images_dir / g["image"].split("/")[-1]) as im:
        assert im.mode == "RGBA" and im.getchannel("A").getextrema()[0] == 0  # background is transparent

    # Off for this piece: the basic cut-out shows again, nothing is redone.
    g = c.patch("/api/garments/a", json={"image_settings": {"enhance": False}}).json()
    assert not g["enhanced"] and ".ai." not in g["image"]
    assert run_jobs(app) == 0
    g = c.patch("/api/garments/a", json={"image_settings": {"enhance": True}}).json()
    assert g["enhanced"] and run_jobs(app) == 0

    # Off for everything: same, instantly.
    c.patch("/api/settings", json={"enhance": {"enabled": False}})
    assert ".ai." not in c.get("/api/garments/a").json()["image"]


def test_enhancement_with_gemini_cuts_out_the_white(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    enable_enhance(c, "gemini")
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["enhanced"] and any(x.get("rembg") for x in enhance_fake)
    assert enhance_fake[0]["model"] == "gemini-3.1-flash-lite-image"


def test_hint_redoes_the_enhancement_but_rotate_only_turns_it(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    monkeypatch.setattr(process, "cutout",
                        lambda src, opts=None, rotate=0: (Image.open(src).convert("RGBA").rotate(-rotate, expand=True),
                                                          None))
    c, app, s = make_client()
    enable_enhance(c)
    upload(c, "a.jpg")
    run_jobs(app)

    c.patch("/api/garments/a", json={"image_settings": {"enhance_note": "the hem is frayed on purpose"}})
    assert c.get("/api/garments/a").json()["enhance_status"] == "queued"
    run_jobs(app)
    assert enhance_fake[-1]["note"] == "Item: top." and enhance_fake[-1]["hint"] == "the hem is frayed on purpose"

    calls = len(enhance_fake)
    turns = []
    turn = storage.turn_image
    monkeypatch.setattr(storage, "turn_image",
                        lambda *a, enhanced=False: turns.append((a[-1], enhanced)) or turn(*a, enhanced=enhanced))
    c.patch("/api/garments/a", json={"image_settings": {"rotate": 90}})
    assert run_jobs(app) == 0  # both saved images are turned at once: no new cut-out, no AI call
    g = c.get("/api/garments/a").json()
    assert g["enhanced"] and len(enhance_fake) == calls
    assert turns == [(90, False), (90, True)] and c.get(f"/{g['image']}").status_code == 200
    assert set(g["image_settings"]) <= {"rotate", "no_clean", "enhance", "enhance_note"}
    assert len(list(s.images_dir.glob("a.*.ai.webp"))) == 1  # old enhanced files cleaned up
    assert len([p for p in s.images_dir.glob("a.*.webp") if ".ai." not in p.name and ".480." not in p.name]) == 1


def test_enhancement_failure_keeps_the_basic_cutout(make_client, models_ok, fakes, monkeypatch):  # noqa: F811
    def boom(*a, **k):
        raise retouch.RetouchError("openai rejected the API key (401)")

    monkeypatch.setattr(retouch, "retouch", boom)
    c, app, _ = make_client()
    enable_enhance(c)
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["image"] and not g["enhanced"]
    assert g["enhance_status"] == "failed" and "401" in g["enhance_error"]
    assert c.post("/api/garments/a/reprocess", params={"stage": "enhance"}).json()["enhance_status"] == "queued"


def test_backfill_counts_first_then_queues(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    assert c.post("/api/enhancement/backfill", params={"dry_run": True}).status_code == 409
    upload(c, "a.jpg", "b.jpg", "c.jpg")
    run_jobs(app)  # enhancement off: nothing enhanced
    c.patch("/api/garments/c", json={"image_settings": {"enhance": False}})
    enable_enhance(c)
    dry = c.post("/api/enhancement/backfill", params={"dry_run": True}).json()
    assert dry["count"] == 2 and dry["queued"] == 0 and dry["pricing"].startswith("https://")
    assert run_jobs(app) == 0
    assert c.post("/api/enhancement/backfill").json()["queued"] == 2
    assert run_jobs(app) == 2
    assert c.post("/api/enhancement/backfill", params={"dry_run": True}).json()["count"] == 0


def test_removing_a_provider_switches_its_tasks_off(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    enable_enhance(c)
    c.patch("/api/settings", json={"labelling": {"provider": "openai", "model": "gpt-5"}})
    v = c.delete("/api/providers/openai").json()
    assert v["ai"]["labelling"] is None and v["ai"]["enhance"]["enabled"] is False
    assert c.post("/api/garments", files=[("photos", ("x.jpg", jpeg(), "image/jpeg"))]).status_code == 201


@pytest.mark.parametrize("model, fidelity", [("gpt-image-2.6-sunburst", None), ("gpt-image-1.5", "high")])
def test_openai_edit_sends_input_fidelity_only_to_older_models(monkeypatch, model, fidelity):
    import base64

    from pipeline import retouch

    sent = {}

    def post(url, label, **kw):
        sent.update(kw["data"])
        return {"data": [{"b64_json": base64.b64encode(b"img").decode()}]}

    monkeypatch.setattr(retouch, "_post", post)
    choice = retouch.RetouchChoice("openai", "test", model)
    assert retouch._openai(b"png", "tidy", (1024, 1024), choice, True) == b"img"
    assert sent["model"] == model
    assert sent["background"] == "transparent"
    assert sent.get("input_fidelity") == fidelity


def test_image_models_include_nano_banana():
    ids = ["gemini-4-argon", "gemini-3.1-flash-lite-image", "gemini-nano-banana-3"]
    assert retouch.image_models(ids) == ids[1:]
    assert retouch.image_models(["a", "b"]) == ["a", "b"]


def test_settings_give_a_price_for_the_default_gemini_model(make_client):
    c, _, _ = make_client()
    v = c.get("/api/settings").json()
    gemini = next(p for p in v["providers"] if p["name"] == "gemini")
    assert v["image_prices"][gemini["defaults"]["enhance"]] > 0


def test_rotating_never_enhances_a_basic_piece(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    upload(c, "a.jpg")
    run_jobs(app)
    enable_enhance(c)
    c.patch("/api/garments/a", json={"image_settings": {"rotate": 90}})
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and not g["enhanced"] and g["enhance_status"] == "none"
    assert enhance_fake == []


def test_new_photo_still_enhances_when_also_rotated(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    enable_enhance(c)
    upload(c, "a.jpg")
    c.patch("/api/garments/a", json={"image_settings": {"rotate": 90}})  # before it was processed
    run_jobs(app)
    assert c.get("/api/garments/a").json()["enhanced"]


def test_turn_image_rotates_the_saved_image(make_client):
    _, _, s = make_client()
    img = Image.new("RGBA", (200, 100), (0, 0, 0, 0))
    img.paste((200, 0, 0, 255), (10, 10, 100, 90))  # left half red, right half blue
    img.paste((0, 0, 200, 255), (100, 10, 190, 90))
    old = storage.save_processed(s, "a", img, enhanced=True)
    new = storage.turn_image(s, "a", old, 90, enhanced=True)  # counter-clockwise: the right side ends up on top
    with Image.open(storage.image_files(s, "a", new, enhanced=True)[0]) as im:
        im = im.convert("RGBA")
        w, h = im.size
        assert h > w
        assert im.getpixel((w // 2, h // 4))[2] > 150 and im.getpixel((w // 2, h * 3 // 4))[0] > 150


def test_saving_while_enhancing_keeps_the_edits_and_the_enhanced_image(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, _ = make_client()
    enable_enhance(c)
    upload(c, "a.jpg")
    enhance, during = retouch.retouch, []

    def edited_meanwhile(*a, **k):  # the user corrects a label and presses Done mid-enhancement
        during.append(c.get("/api/garments/a").json()["enhance_status"])
        r = c.patch("/api/garments/a", json={"reviewed": True, "fields": {"name": "My tee", "warmth": 4}})
        assert r.status_code == 200
        return enhance(*a, **k)

    monkeypatch.setattr(retouch, "retouch", edited_meanwhile)
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert during == ["running"] and len(enhance_fake) == 1  # not paid for twice
    assert g["name"] == "My tee" and g["warmth"] == 4 and g["reviewed"]
    assert g["enhanced"] and g["enhance_status"] == "done"


def test_photo_light_recolours_without_ai(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, s = make_client()
    enable_enhance(c)
    import io

    warm, buf = Image.linear_gradient("L").resize((64, 48)), io.BytesIO()  # lit by a yellow bulb
    Image.merge("RGB", [warm.point(lambda v, k=k: int(v * k)) for k in (0.9, 0.8, 0.6)]).save(buf, "JPEG")
    upload(c, "a.jpg", "b.jpg", data=buf.getvalue())
    c.patch("/api/garments/b", json={"image_settings": {"enhance": False}})
    run_jobs(app)
    before, calls = c.get("/api/garments/a").json(), len(enhance_fake)
    for p in s.originals_dir.rglob("*.jpg"):
        p.unlink()  # the photo isn't needed

    def blue_over_red():
        with Image.open(s.data_dir / "images" / c.get("/api/garments/a").json()["basic_image"].split("/")[-1]) as im:
            r, _, b = im.convert("RGB").resize((1, 1)).getpixel((0, 0))
        return b / max(r, 1)

    auto = blue_over_red()
    tints = {}
    assert c.patch("/api/garments/a", json={"image_settings": {"light": "disco"}}).status_code == 422
    for light in ("yellow", "off"):
        assert c.patch("/api/garments/a", json={"image_settings": {"light": light}}).status_code == 200
        assert run_jobs(app) == 1
        tints[light] = blue_over_red()
    g = c.get("/api/garments/a").json()
    assert len(enhance_fake) == calls  # no AI
    assert tints["off"] < auto < tints["yellow"]
    assert g["status"] == "ready" and not any(k.startswith("_") for k in g["image_settings"])
    assert g["enhanced"] and g["enhance_status"] == "done" and g["basic_image"] != before["basic_image"]
    assert c.get(f"/{g['image']}").status_code == 200 and g["image_settings"]["light"] == "off"
    c.patch("/api/garments/a", json={"image_settings": {"rotate": 30}})  # a tilt works without the photo too
    run_jobs(app)
    c.patch("/api/garments/a", json={"image_settings": {"rotate": 0, "light": "auto"}})
    run_jobs(app)
    assert c.get("/api/garments/a").json()["status"] == "ready" and abs(blue_over_red() - auto) < 0.02
    assert len(list(s.images_dir.glob("a.*.ai.webp"))) == 1

    c.patch("/api/garments/b", json={"image_settings": {"light": "yellow"}})
    run_jobs(app)
    assert not c.get("/api/garments/b").json()["enhanced"] and len(enhance_fake) == calls

    c.post("/api/garments/a/reprocess", params={"stage": "enhance"})
    assert c.patch("/api/garments/a", json={"image_settings": {"light": "yellow"}}).status_code == 409


def test_colour_lock_corrects_each_colour_on_its_own():
    def picture(body, patch):
        im = Image.new("RGB", (200, 200), (255, 255, 255))
        im.paste(body, (20, 20, 180, 180))
        im.paste(patch, (70, 70, 130, 130))
        return im

    ref = picture((225, 25, 35), (70, 190, 210))
    out = retouch.lock_colour(picture((180, 60, 70), (70, 190, 210)), ref)
    r, g, b = out.getpixel((30, 30))
    assert r > 185 and g < 50  # the dull red is richer again
    r, g, b = out.getpixel((100, 100))
    assert b > 195 and r < 85  # and the turquoise patch isn't dragged towards red
    assert out.getpixel((2, 2)) == (255, 255, 255)


def test_new_photos_are_not_enhanced_unless_auto_is_on(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    assert c.get("/api/settings").json()["ai"]["enhance"]["auto"] is False
    enable_enhance(c, auto=False)
    upload(c, "a.jpg")
    run_jobs(app)
    g = c.get("/api/garments/a").json()
    assert g["status"] == "ready" and g["enhance_status"] == "none" and enhance_fake == []  # nothing paid
    c.post("/api/garments/a/reprocess", params={"stage": "enhance"})  # asked for
    run_jobs(app)
    assert c.get("/api/garments/a").json()["enhanced"]


def test_labelling_reaches_the_model(tmp_path, monkeypatch):
    """Runs the real labelling code; only the request itself is faked."""
    from pipeline import common, llm
    from pipeline.classify_garments import classify_image

    asked = []
    monkeypatch.setattr(common, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(llm, "_openai_compat_json",
                        lambda *a, **k: asked.append(a) or {"name": "Blue tee", "category": "top"})
    img = tmp_path / "a.webp"
    Image.new("RGB", (20, 20), (20, 20, 200)).save(img)
    labels, hit = classify_image("a", img, choice=llm.LLMChoice("lumen", "vision-model", "k"), force=True)
    assert len(asked) == 1 and not hit and labels["name"] == "Blue tee" and labels["category"] == "top"


def test_enhancement_spending_adds_up(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, _ = make_client()
    spent = lambda: c.get("/api/settings").json()["enhance_spending"]  # noqa: E731
    assert spent()["requests"] == 0
    enable_enhance(c, "gemini")
    upload(c, "a.jpg", "b.jpg")
    run_jobs(app)
    assert spent() == {"requests": 2, "cost": 0.068, "estimated": 0, "unpriced": 0}
    c.delete("/api/garments/b")
    assert spent()["cost"] == 0.068  # it was still paid for

    def charged_but_no_picture(rgba, choice, used=None, **k):
        used.append({"provider": "gemini", "model": choice.model, "cost": 0.001, "estimated": False})
        raise retouch.RetouchError("gemini: no image in response")

    monkeypatch.setattr(retouch, "retouch", charged_but_no_picture)
    c.post("/api/garments/a/reprocess", params={"stage": "enhance"})
    run_jobs(app)
    assert c.get("/api/garments/a").json()["enhance_status"] == "failed" and spent()["cost"] == 0.069


def test_gemini_cost_from_the_tokens_used():
    meta = {"promptTokenCount": 2000, "candidatesTokenCount": 1130, "thoughtsTokenCount": 100,
            "candidatesTokensDetails": [{"modality": "IMAGE", "tokenCount": 1120}, {"modality": "TEXT", "tokenCount": 10}]}
    u = retouch.gemini_usage("gemini-3.1-flash-lite-image", meta)
    assert u["cost"] == pytest.approx(2000 * 0.25e-6 + 110 * 1.5e-6 + 1120 * 30e-6) and not u["estimated"]
    assert retouch.gemini_usage("gemini-3.1-flash-lite-image", {})["cost"] == 0.0336  # no counts: price per picture
    assert retouch.gemini_usage("some-new-model", meta)["cost"] is None


def test_one_stop_goes_from_photos_to_looks(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    from sqlmodel import Session, select

    from backend import jobs
    from backend.models import Job

    c, app, _ = make_client()

    def due(quiet=0):
        with Session(app.state.engine) as s:
            jobs.build_due_looks(s, quiet)
            s.commit()
            return len(s.exec(select(Job).where(Job.kind == "looks")).all())

    enable_enhance(c, "gemini", auto=False)
    assert c.get("/api/settings").json()["ai"]["one_stop"] is False
    assert c.patch("/api/settings", json={"one_stop": True}).status_code == 422  # no labelling or looks model yet
    pick = {"provider": "gemini", "model": "m"}
    c.patch("/api/settings", json={"labelling": pick, "looks": pick})
    upload(c, "off.jpg")
    run_jobs(app)
    assert due() == 0 and not any("model" in x for x in enhance_fake)  # off: nothing extra happens

    assert c.patch("/api/settings", json={"one_stop": True}).status_code == 200
    assert due() == 0  # switching it on builds nothing by itself
    upload(c, "a.jpg", "b.jpg")
    assert c.get("/api/looks/pending").json()["due"] and due() == 0  # photos still waiting
    c.post("/api/jobs/pause")
    assert due() == 0
    c.post("/api/jobs/resume")
    while app.state.worker.run_next(("process", "label")):
        pass
    assert due(quiet=60) == 0  # more photos may still be uploading
    assert due() == 1 and due() == 1  # one build for the whole batch
    assert not c.get("/api/looks/pending").json()["due"]
    while app.state.worker.run_next(("enhance",)):
        pass
    assert c.get("/api/garments/a").json()["enhanced"] and not c.get("/api/garments/off").json()["enhanced"]


def test_one_stop_switched_off_midway_builds_nothing(make_client, models_ok, fakes):  # noqa: F811
    from sqlmodel import Session

    from backend import jobs

    c, app, _ = make_client()
    add_key(c, "gemini")
    pick = {"provider": "gemini", "model": "m"}
    c.patch("/api/settings", json={"labelling": pick, "looks": pick, "one_stop": True})
    upload(c, "a.jpg")
    run_jobs(app)
    c.patch("/api/settings", json={"one_stop": False})
    with Session(app.state.engine) as s:
        assert jobs.build_due_looks(s, 0) is False
        s.commit()
    assert not c.get("/api/looks/pending").json()["due"]


def test_enhancement_gets_the_labels(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    enable_enhance(c, "gemini", auto=False)
    upload(c, "a.jpg")
    run_jobs(app)

    def enhance():
        c.post("/api/garments/a/reprocess", params={"stage": "enhance"})
        run_jobs(app)
        return [x for x in enhance_fake if "model" in x][-1]["note"]

    assert enhance().startswith("Item: top.")  # not checked yet: "Check me" is only a reminder
    assert c.get("/api/garments/a").json()["reviewed"] is False
    c.patch("/api/garments/a", json={"fields": {"subcategory": "sweater", "pattern": "striped"}})
    count = len(enhance_fake)
    run_jobs(app)
    assert len(enhance_fake) == count  # correcting a label never pays for a new picture
    note = enhance()
    assert note.startswith("Item: sweater (top). Pattern: striped.") and "red" not in note.lower()
    c.patch("/api/garments/a", json={"image_settings": {"enhance_note": "unfold the left sleeve"}})
    run_jobs(app)
    assert "Item: sweater" in enhance()
    assert [x for x in enhance_fake if "model" in x][-1]["hint"] == "unfold the left sleeve"


def test_own_rules_reach_every_prompt(tmp_path, monkeypatch, make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    """Saved in Settings, then the real prompt code of each step; only the requests are faked."""
    import io

    from pipeline import analyze_wardrobe, generate_outfits, llm
    from pipeline.classify_garments import render_prompt
    from pipeline.common import with_user_rules

    clothes = [{"id": i, "name": i, "category": k, "wear_group": "tops", "colors": [], "styles": [], "seasons": [],
                "occasions": []} for i, k in (("t1", "top"), ("b1", "bottom"), ("s1", "shoes"))]
    c, app, _ = make_client()
    assert c.patch("/api/settings", json={"rules": {"shoes": "x"}}).status_code == 422
    assert c.patch("/api/settings", json={"rules": {"looks": "x" * 2001}}).status_code == 422
    c.patch("/api/settings", json={"rules": {"labelling": "LABEL-RULE", "enhance": "ENHANCE-RULE"}})
    ai = c.patch("/api/settings", json={"rules": {"looks": " LOOKS-RULE "}}).json()["ai"]
    assert ai["rules"] == {"persona": "", "labelling": "LABEL-RULE", "looks": "LOOKS-RULE", "analysis": "", "enhance": "ENHANCE-RULE"}
    enable_enhance(c, "gemini")
    upload(c, "a.jpg")
    run_jobs(app)
    assert fakes["rules"] == "LABEL-RULE" and enhance_fake[0]["rules"] == "ENHANCE-RULE"

    plain = render_prompt(["classic"], {})
    assert with_user_rules(plain, " ") == plain and with_user_rules(plain, "R1").endswith("R1\n")
    systems = {}

    def call_json(**kw):
        systems[kw["label"].split()[0]] = kw["system"]
        return {}, False

    monkeypatch.setattr(llm, "call_json", call_json)
    choice = llm.LLMChoice("lumen", "m", "k")
    generate_outfits.generate(clothes, [["t1"]], choice=choice, rules="LOOKS-RULE")
    assert "LOOKS-RULE" in systems["batch"]
    try:
        analyze_wardrobe.analyze(clothes, [], analyze_wardrobe.analysis_args(choice, rules="ANALYSIS-RULE"))
    except Exception:  # the empty fake answer; only the prompt matters here
        pass
    assert "ANALYSIS-RULE" in systems["analysis"]

    prompts = []
    png = io.BytesIO()
    Image.new("RGB", (1024, 1024), "white").save(png, "PNG")
    monkeypatch.setattr(retouch, "_gemini", lambda png_in, prompt, *a: prompts.append(prompt) or png.getvalue())
    REAL_RETOUCH(Image.new("RGBA", (50, 50), (90, 20, 20, 255)), retouch.RetouchChoice("gemini", "k", "m"),
                 note="Item: top.", rules="ENHANCE-RULE", hint="a hint", colour_lock=0)
    assert "ENHANCE-RULE" in prompts[0] and prompts[0].endswith("a hint")


def test_new_looks_need_outerwear_in_the_cold():
    from pipeline.validate_outfits import validate_all

    def g(i, cat, layer="base"):
        return {"id": i, "name": i, "category": cat, "layer": layer, "colors": [{"name": "x", "hex": "#112233", "share": 1}]}

    wardrobe = [g("tee", "top"), g("cardi", "top", "mid"), g("hood", "top", "mid"), g("jeans", "bottom"),
                g("coat", "outerwear", "outer"), g("boots", "shoes")]

    def check(pieces, temp, occasion="errands", layering=True):
        o = {"id": "l", "name": "L", "garments": pieces, "temp_c": temp, "facets": {"occasion": [occasion]}}
        kept, _ = validate_all([o], wardrobe, layering=layering)
        return (kept[0]["temp_c"], kept[0]["facets"]["temperature"]) if kept else None

    layered = ["tee", "cardi", "jeans", "boots"]
    assert check(layered, [2, 12]) == ([7, 12], ["chilly"])  # fine, just not for the cold
    assert check(layered, [-5, 5]) is None
    assert check([*layered, "coat"], [-5, 5]) == ([-5, 5], ["freezing", "cold"])
    assert check(layered, [-5, 5], "home") is not None
    assert check([*layered, "hood"], [8, 12]) is None  # three tops
    assert check(layered, [-5, 5], layering=False) is not None  # looks you already have are kept


def test_builtin_instructions_can_be_read(make_client):
    c, _, _ = make_client()
    p = c.get("/api/prompts").json()
    assert set(p) == {"persona", "labelling", "upright", "looks", "analysis", "enhance"}
    assert all(len(v) > 100 and "{{" not in v for v in p.values())  # filled in, as sent


def test_out_of_credit_stops_the_batch(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, _ = make_client()
    upload(c, "a.jpg", "b.jpg", "c.jpg", "d.jpg")
    run_jobs(app)
    enable_enhance(c)
    works, asked = retouch.retouch, []

    def one_then_broke(*a, **kw):
        asked.append(1)
        if len(asked) > 1:
            raise retouch.StopBatch("Out of Gemini credit")
        return works(*a, **kw)

    monkeypatch.setattr(retouch, "retouch", one_then_broke)
    assert c.post("/api/enhancement/backfill").json()["queued"] == 4
    run_jobs(app)
    assert len(asked) == 2  # the other two were never sent
    w = c.get("/api/garments").json()
    assert w["enhance_stopped"] == {"reason": "Out of Gemini credit", "left": 3}
    assert sorted(g["enhance_status"] for g in w["garments"]) == ["done", "failed", "none", "none"]
    assert all(g["status"] == "ready" for g in w["garments"])

    monkeypatch.setattr(retouch, "retouch", works)  # topped up: only the rest is done
    assert c.post("/api/enhancement/backfill").json()["queued"] == 3
    assert c.get("/api/wardrobe").json()["enhance_stopped"] is None
    assert run_jobs(app) == 3


def test_an_unreadable_key_fails_the_job_and_shows_in_settings(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, s = make_client()
    upload(c, "a.jpg", "b.jpg")
    run_jobs(app)
    monkeypatch.undo()  # the real choice from Settings; the keys are read from it
    monkeypatch.setattr(llm, "list_models", lambda choice, timeout=20: ["model-a"])
    enable_enhance(c)
    pick = {"provider": "openai", "model": "model-a"}
    assert c.patch("/api/settings", json={"labelling": pick, "looks": pick}).status_code == 200
    (s.data_dir / "secret.key").unlink()  # as after restoring only the database

    says = "The saved OpenAI key can't be read any more. Enter it again in Settings."
    openai = next(p for p in c.get("/api/settings").json()["providers"] if p["name"] == "openai")
    assert openai["has_key"] and openai["key_unreadable"] and not openai["ready"]
    r = c.get("/api/providers/openai/models")
    assert r.status_code == 409 and r.json()["detail"] == says
    r = c.put("/api/providers/openai", json={"base_url": ""})  # no new key given
    assert r.status_code == 400 and r.json()["detail"] == says

    assert c.post("/api/enhancement/backfill").json()["queued"] == 2
    assert run_jobs(app) == 1  # one try stops the batch; before, it was tried forever
    w = c.get("/api/garments").json()
    assert w["enhance_stopped"] == {"reason": says, "left": 2}
    assert all(g["status"] == "ready" and g["image"] for g in w["garments"])

    c.post("/api/garments/a/reprocess?stage=label")
    assert run_jobs(app) == 1
    g = c.get("/api/garments/a").json()
    assert g["status"] == "failed" and g["error"] == says and g["name"]
    assert c.post("/api/analysis/refresh").status_code == 202
    assert run_jobs(app) == 1
    assert c.get("/api/jobs").json()["jobs"] == []

    add_key(c, "openai")  # entered again: works
    openai = next(p for p in c.get("/api/settings").json()["providers"] if p["name"] == "openai")
    assert openai["ready"] and not openai["key_unreadable"]


def test_stop_notice_can_be_dismissed_or_goes_when_it_works(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, _ = make_client()
    upload(c, "a.jpg")
    run_jobs(app)
    enable_enhance(c)
    works = retouch.retouch

    def broke(*a, **kw):
        raise retouch.StopBatch("Out of Gemini credit")

    def enhance(fn):
        monkeypatch.setattr(retouch, "retouch", fn)
        c.post("/api/garments/a/reprocess", params={"stage": "enhance"})
        run_jobs(app)
        return c.get("/api/garments").json()["enhance_stopped"]

    assert enhance(broke)["left"] == 1
    assert c.delete("/api/enhancement/notice").json() == {"dismissed": True}
    assert c.get("/api/garments").json()["enhance_stopped"] is None
    assert enhance(broke) and enhance(works) is None


@pytest.mark.parametrize("status, text, tries, message", [
    (402, "", 1, "Out of Gemini credit"),
    (403, "", 1, "Gemini rejected the API key"),
    (429, "RESOURCE_EXHAUSTED", 4, "limit reached"),
])
def test_which_answers_stop_a_batch(monkeypatch, status, text, tries, message):
    import requests

    sent, waits = [], []

    class Answer:
        status_code = status

    Answer.text = text
    monkeypatch.setattr(requests, "post", lambda url, **kw: sent.append(url) or Answer())
    monkeypatch.setattr(retouch.time, "sleep", waits.append)
    with pytest.raises(retouch.StopBatch, match=message):
        retouch._post("https://example.test", "gemini-3.1-flash-lite-image")
    assert len(sent) == tries and (status != 429 or sum(waits) > 60)


def test_a_server_error_does_not_stop_a_batch(monkeypatch):
    import requests

    class Answer:
        status_code, text = 503, "busy"

    monkeypatch.setattr(requests, "post", lambda url, **kw: Answer())
    monkeypatch.setattr(retouch.time, "sleep", lambda s: None)
    with pytest.raises(retouch.RetouchError) as e:
        retouch._post("https://example.test", "gemini-x")
    assert not isinstance(e.value, retouch.StopBatch)


def test_colours_can_be_corrected_and_undone(make_client, fakes):  # noqa: F811
    c, app, _ = make_client()
    upload(c, "a.jpg")
    run_jobs(app)
    before = c.get("/api/garments/a").json()["colors"]
    g = c.patch("/api/garments/a", json={"fields": {"colors": [
        {"name": "Dark green", "hex": "#24382C", "share": 0.95}, {"name": "white", "hex": "#FFFFFF", "share": 0.05}]}}).json()
    assert [x["name"] for x in g["colors"]] == ["dark green", "white"] and "colors" in g["user_set"]
    assert c.patch("/api/garments/a", json={"fields": {"colors": None}}).json()["colors"] == before


def test_one_pause_stops_every_step(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    step = app.state.worker.run_next
    piece = lambda i: c.get(f"/api/garments/{i}").json()  # noqa: E731
    shown = lambda: [(piece(i)["status"], piece(i)["enhance_status"]) for i in "abc"]  # noqa: E731
    enable_enhance(c, auto=True)
    upload(c, "a.jpg", "b.jpg", "c.jpg")
    assert step(("process",)) and step(("label",)) and step(("process",))  # a waits to be enhanced, b to be labelled
    assert c.post("/api/jobs/pause").json() == {"paused": 3}
    assert shown() == [("ready", "paused"), ("paused", "none"), ("paused", "none")]
    assert c.get("/api/wardrobe").json()["paused"] and run_jobs(app) == 0
    upload(c, "d.jpg")  # new photos wait too
    assert piece("d")["status"] == "paused" and run_jobs(app) == 0

    c.post("/api/garments/c/reprocess")  # started by hand, then paused again: stops as well
    c.post("/api/jobs/pause")
    assert run_jobs(app) == 0 and piece("c")["status"] == "paused"
    c.post("/api/garments/c/reprocess")  # just this one, through all its steps
    assert run_jobs(app) == 3 and shown()[2] == ("ready", "done") and shown()[1] == ("paused", "none")

    assert c.post("/api/jobs/resume").json() == {"resumed": 3}
    assert not c.get("/api/garments").json()["paused"]
    run_jobs(app)
    assert shown() == [("ready", "done")] * 3 and piece("d")["enhance_status"] == "done"


def test_the_step_after_a_running_one_waits_when_paused(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    from backend import jobs

    c, app, _ = make_client()
    enable_enhance(c)
    upload(c, "a.jpg")
    cut = jobs.TASKS["process"]
    monkeypatch.setitem(jobs.TASKS, "process", lambda *a: (c.post("/api/jobs/pause"), cut(*a))[1])  # pressed meanwhile
    assert run_jobs(app) == 1
    g = c.get("/api/garments/a").json()
    assert g["status"] == "paused" and g["image"]
    app.state.worker.recover()  # still paused after a restart
    assert run_jobs(app) == 0
    c.post("/api/enhancement/backfill")  # asking for a batch continues
    run_jobs(app)
    assert c.get("/api/garments/a").json()["status"] == "ready"


def test_looks_from_settings_and_per_piece(make_client, models_ok, fakes, enhance_fake, monkeypatch):  # noqa: F811
    c, app, _ = make_client()
    upload(c, "a.jpg")
    run_jobs(app)
    enable_enhance(c)
    seen, fake = [], retouch.retouch
    monkeypatch.setattr(retouch, "retouch", lambda rgba, choice, **kw: seen.append(choice.look) or fake(rgba, choice, **kw))
    assert "Freshly ironed" in c.get("/api/prompts").json()["enhance"]
    assert c.patch("/api/settings", json={"enhance": {"look": ["shiny"]}}).status_code == 422
    assert c.patch("/api/settings", json={"enhance": {"look": ["crisp"]}}).json()["ai"]["enhance"]["look"] == ["crisp"]
    assert "Freshly ironed" not in c.get("/api/prompts").json()["enhance"]
    c.post("/api/garments/a/reprocess", params={"stage": "enhance"})
    run_jobs(app)
    assert c.patch("/api/garments/a", json={"image_settings": {"enhance_look": ["x"]}}).status_code == 422
    g = c.patch("/api/garments/a", json={"image_settings": {"enhance_look": ["neat", "ironed"]}}).json()
    assert g["enhance_status"] == "queued" and g["image_settings"]["enhance_look"] == ["ironed", "neat"]
    run_jobs(app)
    assert seen == [("crisp",), ("ironed", "neat")]
    assert retouch.with_looks("P", []) == "P"


def test_progress_of_a_batch(make_client, models_ok, fakes, enhance_fake):  # noqa: F811
    c, app, _ = make_client()
    step = app.state.worker.run_next
    progress = lambda: c.get("/api/garments").json()["progress"]  # noqa: E731
    assert progress() is None
    upload(c, "old.jpg")
    run_jobs(app)
    assert progress() is None
    upload(c, "a.jpg", "b.jpg", "c.jpg")  # a new batch: the earlier photo isn't counted
    step(("process",))
    assert progress()["done"] == 0  # a still needs its labels
    step(("label",))
    c.post("/api/jobs/pause")
    assert progress() == {"total": 3, "done": 1, "now": [], "next": {"id": "b", "kind": "process"}}
    c.delete("/api/garments/c")
    assert progress()["total"] == 2
    c.post("/api/jobs/resume")
    run_jobs(app)
    assert progress() is None


def test_what_the_user_wrote_comes_last_and_wins():
    p = retouch.build_prompt(("neat",), "Item: jeans.", "Keep hems frayed.", "Make the legs slim.")
    order = [p.index(x) for x in ("DO NOT CHANGE", "Laid out neatly", "Item: jeans.", "Keep hems frayed.", "Make the legs slim.")]
    assert order == sorted(order) and p.endswith("Make the legs slim.")
    assert "It overrides everything above" in p
    assert "OWNER" not in retouch.build_prompt((), "Item: jeans.", " ", "")


def test_relight_undoes_and_applies_the_measured_light():
    im = Image.new("RGBA", (40, 40), (150, 140, 120, 200))
    light = [0.8, 1.0, 1.4]
    off, yellow = process.relight(im, "auto", "off", light), process.relight(im, "auto", "yellow", light)
    assert off.getpixel((5, 5))[2] < 120 < yellow.getpixel((5, 5))[2]
    assert off.getpixel((5, 5))[0] > 150 > yellow.getpixel((5, 5))[0]
    back = process.relight(off, "off", "auto", light).getpixel((5, 5))
    assert all(abs(a - b) <= 2 for a, b in zip(back, (150, 140, 120, 200)))


class FakeReply:
    def __init__(self, body, status=200):
        self.body, self.status_code, self.text = body, status, str(body)

    def json(self):
        return self.body


def test_local_models_need_no_key_and_labelling_lists_those_that_see(make_client, monkeypatch):
    import requests

    asked = []

    def fake_get(url, timeout=0, **kw):
        asked.append(url)
        return FakeReply({"models": [
            {"name": "see:8b", "capabilities": ["completion", "vision"]},
            {"name": "text:20b", "capabilities": ["completion", "tools"]},
            {"name": "embed", "capabilities": ["embedding"]},
            {"name": "old"},  # an older Ollama doesn't say what it can do
        ]})

    monkeypatch.setattr(requests, "get", fake_get)
    c, _, _ = make_client()
    r = c.put("/api/providers/local", json={"base_url": "http://localhost:11434/v1/"})
    assert r.status_code == 200
    local = next(p for p in r.json()["providers"] if p["name"] == "local")
    assert local["ready"] and local["local"] and local["base_url"] == "http://localhost:11434"
    assert asked == ["http://localhost:11434/api/tags"]
    assert c.get("/api/providers/local/models", params={"task": "labelling"}).json()["models"] == ["old", "see:8b"]
    assert c.get("/api/providers/local/models", params={"task": "looks"}).json()["models"] == ["old", "see:8b", "text:20b"]
    ok = c.patch("/api/settings", json={"labelling": {"provider": "local", "model": "see:8b"}})
    assert ok.status_code == 200 and ok.json()["ai"]["labelling"] == {"provider": "local", "model": "see:8b"}


def ask_local(content, monkeypatch, reply, max_tokens=8000, model="see:8b"):
    import requests

    sent = []
    monkeypatch.setattr(requests, "post", lambda url, json, timeout: sent.append((url, json)) or reply)
    cache = type("NoCache", (), {"get": lambda *a: None, "set": lambda *a: None})()
    out = llm.call_json(system="s", content=content, schema={"type": "object"}, cache=cache, cache_parts=[],
                        choice=llm.LLMChoice("local", model, "", "http://localhost:11434"), max_tokens=max_tokens)
    return out[0], sent


def test_local_request_sends_the_photo_and_enough_context(monkeypatch):
    import base64
    import io

    buf = io.BytesIO()
    Image.new("RGBA", (8, 8), (0, 0, 0, 0)).save(buf, "WEBP")
    reply = FakeReply({"message": {"content": '{"a": 1}'}, "done_reason": "stop"})
    out, sent = ask_local([llm.image_block(buf.getvalue()), llm.text_block("x")], monkeypatch, reply)
    url, body = sent[0]
    assert out == {"a": 1} and url == "http://localhost:11434/api/chat"
    assert body["options"]["num_ctx"] == 16384 and body["truncate"] is False
    img = Image.open(io.BytesIO(base64.b64decode(body["messages"][1]["images"][0])))
    assert img.format == "JPEG" and min(img.getpixel((4, 4))) > 250  # see-through became white, not black
    _, sent = ask_local([llm.text_block("x" * 90_000)], monkeypatch, reply, max_tokens=32000)
    assert sent[0][1]["options"]["num_ctx"] == 65536


@pytest.mark.parametrize("reply, says", [
    (FakeReply({"error": "model not found"}, 404), "ollama pull see:8b"),
    (FakeReply({"message": {"content": '{"a"'}, "done_reason": "length"}), "didn't finish"),
])
def test_local_errors_say_what_to_do(monkeypatch, reply, says):
    with pytest.raises(llm.LLMError, match=says):
        ask_local([llm.text_block("x")], monkeypatch, reply)


def test_local_qwen3_skips_its_thinking(monkeypatch):
    reply = FakeReply({"message": {"content": "{}"}, "done_reason": "stop"})
    _, sent = ask_local([llm.text_block("x")], monkeypatch, reply, model="qwen3-vl:8b")
    assert sent[0][1]["messages"][-1] == {"role": "assistant", "content": "<think>\n\n</think>\n\n"}
    _, sent = ask_local([llm.text_block("x")], monkeypatch, reply)
    assert sent[0][1]["messages"][-1]["role"] == "user"
