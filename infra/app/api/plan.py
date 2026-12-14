"""Endpoint perencanaan rak dari teks bebas (landing page) + pembelajaran kategori.

GET  /plan/intents                     konfigurasi kategori (dipakai frontend; ada salinan cadangan di frontend)
POST /plan                             teks → kategori (kata kunci + AI few-shot)
POST /plan/feedback                    simpan contoh dari pilihan akhir pengguna
GET  /plan/intents/suggestions         [admin] antrean usulan kata kunci
POST /plan/intents/suggestions/{id}    [admin] approve / reject
"""

import hmac
import json
import logging
from functools import lru_cache
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from openai import AsyncOpenAI
from pydantic import BaseModel, Field, ValidationError

from ..clients.meta_client import MetaApiError, MetaClient
from ..core.config import get_settings
from ..intents.learn import MAX_TEXT, Learner
from ..intents.store import IntentConfigError, IntentStore, match_intents

log = logging.getLogger(__name__)
settings = get_settings()
router = APIRouter()


@lru_cache(maxsize=4)
def _store_for(path: str) -> IntentStore:
    return IntentStore(path)


def get_intent_store() -> IntentStore:
    return _store_for(str(settings.intents_dir))


def get_admin_token() -> str:
    return settings.admin_token


def get_plan_ai() -> tuple[Any, str | None] | None:
    """(klien dengan chat_json_text, model) atau None bila tidak ada provider AI."""
    try:
        if settings.ml_ai_api_key and settings.ml_ai_base_url and settings.ml_ai_chat_model:
            client = AsyncOpenAI(base_url=settings.ml_ai_base_url, api_key=settings.ml_ai_api_key)
            return MetaClient(settings=settings, client=client), settings.ml_ai_chat_model
        if settings.model_api_key:
            return MetaClient(settings=settings), None
    except MetaApiError:
        return None
    return None


def require_admin(
    x_admin_token: str = Header(default=""),
    token: str = Depends(get_admin_token),
) -> None:
    if not token or not x_admin_token or not hmac.compare_digest(x_admin_token, token):
        raise HTTPException(status_code=403, detail="Akses admin ditolak.")


def _config(store: IntentStore) -> dict:
    try:
        return store.load()
    except IntentConfigError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


class PlanRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT)
    lang: Literal["id", "en"] = "id"


class FeedbackFinal(BaseModel):
    categories: list[str] = Field(default_factory=list, max_length=40)
    qty: dict[str, float] = Field(default_factory=dict)


class FeedbackRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT)
    detected: list[Any] = Field(default_factory=list, max_length=40)
    final: FeedbackFinal = Field(default_factory=FeedbackFinal)


class DecisionRequest(BaseModel):
    action: Literal["approve", "reject"]


async def _body(request: Request) -> dict:
    """JSON atau form."""
    ctype = request.headers.get("content-type", "")
    if "application/json" in ctype:
        try:
            data = await request.json()
        except ValueError as e:
            raise HTTPException(status_code=422, detail="JSON tidak valid.") from e
        return data if isinstance(data, dict) else {}
    form = await request.form()
    return dict(form)


@router.get("/plan/intents")
def plan_intents(store: IntentStore = Depends(get_intent_store)) -> dict:
    return _config(store)


def _schema(cfg: dict) -> dict:
    ids = [c["id"] for c in cfg["categories"]]
    return {
        "type": "object",
        "properties": {
            "rackU": {"type": ["integer", "null"]},
            "categories": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"id": {"type": "string", "enum": ids}, "qty": {"type": ["integer", "null"]}},
                    "required": ["id", "qty"],
                    "additionalProperties": False,
                },
            },
        },
        "required": ["rackU", "categories"],
        "additionalProperties": False,
    }


def _system(cfg: dict, examples: list[dict], lang: str) -> str:
    lines = [
        "Kamu memetakan permintaan pengguna tentang rak server ke daftar KATEGORI kebutuhan.",
        "Pilih hanya kategori yang benar-benar diminta atau jelas tersirat. Jangan menebak berlebihan.",
        "qty hanya diisi bila pengguna menyebut jumlah untuk kategori itu (mis. jumlah kamera, AP, telepon, PC, server);",
        "selain itu null. rackU hanya diisi bila pengguna menyebut ukuran rak (mis. 12U), selain itu null.",
        "Jangan pernah menyebut merek/tipe hardware; cukup id kategori.",
        f"Bahasa pengguna: {lang}.",
        "",
        "KATEGORI:",
    ]
    for c in cfg["categories"]:
        q = " (punya qty)" if c.get("qty") else ""
        kws = ", ".join(c.get("keywords", [])[:6])
        lines.append(f"- {c['id']}: {c['label']['id']} — {c.get('desc', '')}{q}. Contoh kata: {kws}")
    if examples:
        lines += ["", "CONTOH DARI PENGGUNA SEBELUMNYA (teks → kategori akhir yang dipilih):"]
        for e in examples:
            fin = e.get("final", {})
            lines.append(f"- {json.dumps(e.get('text', ''), ensure_ascii=False)} → {json.dumps(fin.get('categories', []))}")
    return "\n".join(lines)


def _clamp_qty(cat: dict, qty) -> int | None:
    q = cat.get("qty")
    if not q or not isinstance(qty, (int, float)) or isinstance(qty, bool):
        return None
    return max(q["min"], min(q["max"], int(qty)))


@router.post("/plan")
async def plan(
    request: Request,
    store: IntentStore = Depends(get_intent_store),
    ai: tuple[Any, str | None] | None = Depends(get_plan_ai),
) -> dict:
    try:
        req = PlanRequest(**(await _body(request)))
    except (ValidationError, TypeError) as e:
        raise HTTPException(status_code=422, detail=f"Permintaan tidak valid: {e}") from e
    cfg = _config(store)
    cats = {c["id"]: c for c in cfg["categories"]}
    kw = match_intents(req.text, cfg)
    result = {c["id"]: {"id": c["id"], "qty": c["qty"], "source": "keyword"} for c in kw["matches"]}
    rack_u = kw["rackU"]
    used_ai = False
    if ai is not None:
        client, model = ai
        examples = Learner(store).similar(req.text)
        try:
            data = await client.chat_json_text(
                system=_system(cfg, examples, req.lang),
                user_text=req.text,
                schema_name="rack_plan",
                schema=_schema(cfg),
                model=model,
            )
            used_ai = True
            for item in data.get("categories") or []:
                cid = item.get("id") if isinstance(item, dict) else None
                if cid not in cats:
                    continue  # AI hanya boleh memilih id kategori yang ada
                qty = _clamp_qty(cats[cid], item.get("qty"))
                if cid in result:
                    if result[cid]["qty"] is None and qty is not None:
                        result[cid]["qty"] = qty
                else:
                    result[cid] = {"id": cid, "qty": qty, "source": "ai"}
            ru = data.get("rackU")
            if rack_u is None and isinstance(ru, int) and not isinstance(ru, bool):
                r = cfg.get("rackU", {})
                rack_u = max(r.get("min", 4), min(r.get("max", 48), ru))
        except (MetaApiError, AttributeError, TypeError, ValueError) as e:
            log.warning("AI /plan gagal, memakai kata kunci saja: %s", e)
    order = [c["id"] for c in cfg["categories"]]
    cats_out = sorted(result.values(), key=lambda x: order.index(x["id"]))
    return {"version": cfg["version"], "rackU": rack_u, "categories": cats_out, "ai": used_ai}


@router.post("/plan/feedback")
async def plan_feedback(request: Request, store: IntentStore = Depends(get_intent_store)) -> dict:
    try:
        data = await _body(request)
        for k in ("detected", "final"):
            if isinstance(data.get(k), str):
                data[k] = json.loads(data[k])
        req = FeedbackRequest(**data)
    except (ValidationError, TypeError, ValueError) as e:
        raise HTTPException(status_code=422, detail=f"Feedback tidak valid: {e}") from e
    _config(store)
    return Learner(store).record(req.text, req.detected, req.final.model_dump())


@router.get("/plan/intents/suggestions", dependencies=[Depends(require_admin)])
def plan_suggestions(store: IntentStore = Depends(get_intent_store)) -> dict:
    cfg = _config(store)
    return {"version": cfg["version"], "suggestions": Learner(store).suggestions()}


@router.post("/plan/intents/suggestions/{sid}", dependencies=[Depends(require_admin)])
def plan_decide(sid: str, body: DecisionRequest, store: IntentStore = Depends(get_intent_store)) -> dict:
    try:
        return Learner(store).decide(sid, body.action)
    except KeyError as e:
        raise HTTPException(status_code=404, detail="Usulan tidak ditemukan.") from e
    except (ValueError, IntentConfigError) as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
