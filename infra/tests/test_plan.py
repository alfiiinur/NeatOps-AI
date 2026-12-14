import copy
import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.main import app
from app.api.plan import get_admin_token, get_intent_store, get_plan_ai
from app.clients.meta_client import MetaApiError
from app.intents.formula import FormulaError, evaluate
from app.intents.learn import SUGGEST_MIN, phrases
from app.intents.store import IntentConfigError, IntentStore, match_intents, validate_config

SRC = Path(__file__).resolve().parents[1] / "knowledge" / "intents" / "intents.json"
EXAMPLE = "halo buatkan rak 12 u yang nanti tujuanya buat cctv 16 titik, jaringan internet, vlan mikrotik"


class FakeAI:
    def __init__(self, answer=None, error=None):
        self.answer = answer or {"rackU": None, "categories": []}
        self.error = error
        self.system = ""

    async def chat_json_text(self, *, system, user_text, schema_name, schema, model=None):
        self.system = system
        if self.error:
            raise self.error
        return self.answer


@pytest.fixture
def store(tmp_path):
    shutil.copy(SRC, tmp_path / "intents.json")
    s = IntentStore(tmp_path)
    app.dependency_overrides[get_intent_store] = lambda: s
    app.dependency_overrides[get_plan_ai] = lambda: None
    app.dependency_overrides[get_admin_token] = lambda: "rahasia"
    yield s
    app.dependency_overrides.clear()


def cfg():
    return json.loads(SRC.read_text(encoding="utf-8"))


# ── Task 1: konfigurasi ─────────────────────────────────────────────


def test_config_valid_and_has_19_categories():
    c = validate_config(cfg())
    assert len(c["categories"]) == 19
    assert any(x.get("always") for x in c["categories"])


def test_config_rejects_bad_regex_and_duplicate_id():
    bad = cfg()
    bad["categories"][0]["keywords"].append("(rusak")
    with pytest.raises(IntentConfigError):
        validate_config(bad)
    dup = cfg()
    dup["categories"].append(copy.deepcopy(dup["categories"][0]))
    with pytest.raises(IntentConfigError):
        validate_config(dup)


def test_formula_safe():
    assert evaluate("ceil(qty/22)", 16) == 1
    assert evaluate("max(1, qty*2)-1", 3) == 5
    for bad in ["__import__('os')", "qty**2", "open(1)", "qty; 1", "a+1"]:
        with pytest.raises(FormulaError):
            evaluate(bad, 1)
    c = cfg()
    c["categories"][0]["items"]["tplink-vigi-nvr"] = "__import__('os')"
    with pytest.raises(IntentConfigError):
        validate_config(c)


def test_get_intents(store):
    r = TestClient(app).get("/plan/intents")
    assert r.status_code == 200
    assert r.json()["version"] == 1
    assert {c["id"] for c in r.json()["categories"]} >= {"cctv", "vlan", "mikrotik", "daya"}


def test_keyword_matcher_example():
    m = match_intents(EXAMPLE, cfg())
    ids = {x["id"]: x for x in m["matches"]}
    assert m["rackU"] == 12
    assert {"cctv", "internet", "vlan", "mikrotik"} <= set(ids)
    assert ids["cctv"]["qty"] == 16
    assert "wifi" not in ids  # "ap" tidak boleh cocok di tengah kata


# ── Task 3: POST /plan ──────────────────────────────────────────────


def test_plan_without_ai_uses_keywords(store):
    r = TestClient(app).post("/plan", json={"text": EXAMPLE})
    assert r.status_code == 200
    body = r.json()
    assert body["ai"] is False and body["rackU"] == 12
    assert all(c["source"] == "keyword" for c in body["categories"])


def test_plan_ai_adds_valid_categories_and_drops_unknown(store):
    fake = FakeAI({"rackU": 24, "categories": [{"id": "cctv", "qty": 999}, {"id": "bogus", "qty": 1}, {"id": "backup", "qty": None}]})
    app.dependency_overrides[get_plan_ai] = lambda: (fake, None)
    r = TestClient(app).post("/plan", json={"text": "awasi gudang dan amankan data perusahaan"})
    body = r.json()
    ids = {c["id"]: c for c in body["categories"]}
    assert body["ai"] is True and body["rackU"] == 24
    assert "bogus" not in ids
    assert ids["cctv"] == {"id": "cctv", "qty": 64, "source": "ai"}  # dibatasi qty.max
    assert ids["backup"]["source"] == "ai"
    assert "cctv" in fake.system and "Jangan pernah menyebut merek" in fake.system


def test_plan_ai_failure_falls_back(store):
    app.dependency_overrides[get_plan_ai] = lambda: (FakeAI(error=MetaApiError("down")), None)
    r = TestClient(app).post("/plan", json={"text": EXAMPLE})
    assert r.status_code == 200 and r.json()["ai"] is False and r.json()["categories"]


def test_plan_rejects_long_text(store):
    r = TestClient(app).post("/plan", json={"text": "x" * 601})
    assert r.status_code == 422


# ── Task 7: feedback & usulan ───────────────────────────────────────


def send_feedback(client, text, cats=("cctv",), source="ai"):
    return client.post(
        "/plan/feedback",
        json={"text": text, "detected": [{"id": c, "source": source} for c in cats], "final": {"categories": list(cats), "qty": {}}},
    )


def test_feedback_stored_and_capped(store, monkeypatch):
    import app.intents.learn as learn

    monkeypatch.setattr(learn, "MAX_LEARNED", 3)
    c = TestClient(app)
    for i in range(5):
        assert send_feedback(c, f"contoh ke {i} pantau area").status_code == 200
    data = json.loads((store.dir / "learned.json").read_text(encoding="utf-8"))
    assert len(data) == 3 and data[-1]["text"].startswith("contoh ke 4")


def test_suggestion_after_three_examples_and_admin_approve(store):
    c = TestClient(app)
    for i in range(SUGGEST_MIN):
        send_feedback(c, f"tolong awasi gudang belakang malam {i}")
    # Tanpa / dengan token salah: 403
    assert c.get("/plan/intents/suggestions").status_code == 403
    assert c.get("/plan/intents/suggestions", headers={"X-Admin-Token": "salah"}).status_code == 403
    r = c.get("/plan/intents/suggestions", headers={"X-Admin-Token": "rahasia"})
    assert r.status_code == 200
    sug = {s["phrase"]: s for s in r.json()["suggestions"]}
    assert "awasi gudang" in sug and sug["awasi gudang"]["category"] == "cctv"
    assert sug["awasi gudang"]["count"] == SUGGEST_MIN
    # Approve → versi naik, kata kunci ada di GET /plan/intents
    sid = sug["awasi gudang"]["id"]
    r = c.post(f"/plan/intents/suggestions/{sid}", json={"action": "approve"}, headers={"X-Admin-Token": "rahasia"})
    assert r.status_code == 200 and r.json()["version"] == 2
    intents = c.get("/plan/intents").json()
    cctv = next(x for x in intents["categories"] if x["id"] == "cctv")
    assert "awasi gudang" in cctv["keywords"] and intents["version"] == 2
    assert (store.dir / "intents.json.bak").exists()
    # Kalimat itu sekarang tertangkap kata kunci tanpa AI.
    m = c.post("/plan", json={"text": "awasi gudang kami"}).json()
    assert any(x["id"] == "cctv" and x["source"] == "keyword" for x in m["categories"])
    # Sudah diputuskan → 409
    r = c.post(f"/plan/intents/suggestions/{sid}", json={"action": "reject"}, headers={"X-Admin-Token": "rahasia"})
    assert r.status_code == 409


def test_keyword_detected_categories_are_not_learned(store):
    c = TestClient(app)
    for i in range(SUGGEST_MIN + 1):
        send_feedback(c, f"pasang cctv gudang belakang {i}", source="keyword")
    r = c.get("/plan/intents/suggestions", headers={"X-Admin-Token": "rahasia"})
    assert r.json()["suggestions"] == []


def test_admin_disabled_when_token_empty(store):
    app.dependency_overrides[get_admin_token] = lambda: ""
    r = TestClient(app).get("/plan/intents/suggestions", headers={"X-Admin-Token": ""})
    assert r.status_code == 403


def test_phrases_skip_stopwords_and_numbers():
    p = phrases("tolong buatkan rak untuk awasi gudang 16 titik")
    assert "awasi gudang" in p and "tolong" not in p and not any(ch.isdigit() for x in p for ch in x)
