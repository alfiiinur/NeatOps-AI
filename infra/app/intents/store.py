"""Konfigurasi kategori kebutuhan rak (intents.json): muat, validasi, simpan atomik, dan pencocokan kata kunci.

Pencocokan di sini harus sama dengan website/src/lib/rack/intents/match.js.
"""

import copy
import json
import os
import re
import shutil
import threading
from pathlib import Path

from .formula import FormulaError, evaluate

END_TYPES = {"cctv", "ap", "phone", "pc", "printer", "other"}
ID_RE = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")
HW_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
VLAN_RE = re.compile(r"^[A-Z0-9_]{1,16}$")
INTENTS_FILE = "intents.json"


class IntentConfigError(ValueError):
    pass


def keyword_regex(kw: str) -> re.Pattern:
    """Kata kunci (fragmen regex) dibatasi tepi kata: 'ap' tidak cocok di 'tampilan'."""
    return re.compile(rf"(?<![a-z0-9])(?:{kw})(?![a-z0-9])", re.IGNORECASE)


def _check_formula(where: str, expr) -> None:
    try:
        evaluate(expr, 1)
    except FormulaError as e:
        raise IntentConfigError(f"{where}: {e}") from e


def validate_config(cfg) -> dict:
    """Validasi struktur; mengembalikan cfg apa adanya atau melempar IntentConfigError."""
    if not isinstance(cfg, dict):
        raise IntentConfigError("Konfigurasi harus objek JSON.")
    if not isinstance(cfg.get("version"), int) or cfg["version"] < 1:
        raise IntentConfigError("version harus bilangan bulat >= 1.")
    ru = cfg.get("rackU")
    if ru is not None:
        try:
            re.compile(ru["pattern"])
        except (re.error, KeyError, TypeError) as e:
            raise IntentConfigError(f"rackU.pattern tidak valid: {e}") from e
    cats = cfg.get("categories")
    if not isinstance(cats, list) or not cats:
        raise IntentConfigError("categories harus daftar yang tidak kosong.")
    seen: set[str] = set()
    vlan_vid: dict[str, int] = {}
    for c in cats:
        cid = c.get("id") if isinstance(c, dict) else None
        if not isinstance(cid, str) or not ID_RE.match(cid):
            raise IntentConfigError(f"id kategori tidak valid: {cid!r}")
        if cid in seen:
            raise IntentConfigError(f"id kategori ganda: {cid}")
        seen.add(cid)
        label = c.get("label")
        if not isinstance(label, dict) or not all(isinstance(label.get(k), str) and label[k] for k in ("id", "en")):
            raise IntentConfigError(f"{cid}: label harus berisi teks id dan en.")
        kws = c.get("keywords", [])
        if not isinstance(kws, list) or not all(isinstance(k, str) and k for k in kws):
            raise IntentConfigError(f"{cid}: keywords harus daftar teks.")
        for k in kws:
            try:
                keyword_regex(k)
            except re.error as e:
                raise IntentConfigError(f"{cid}: kata kunci {k!r} bukan regex valid: {e}") from e
        q = c.get("qty")
        if q is not None:
            if not isinstance(q, dict):
                raise IntentConfigError(f"{cid}: qty harus objek.")
            try:
                pat = re.compile(q["pattern"], re.IGNORECASE)
            except (re.error, KeyError, TypeError) as e:
                raise IntentConfigError(f"{cid}: qty.pattern tidak valid: {e}") from e
            if pat.groups < 1:
                raise IntentConfigError(f"{cid}: qty.pattern butuh grup tangkap angka.")
            for k in ("default", "min", "max"):
                if not isinstance(q.get(k), int):
                    raise IntentConfigError(f"{cid}: qty.{k} harus bilangan bulat.")
            if not q["min"] <= q["default"] <= q["max"]:
                raise IntentConfigError(f"{cid}: qty.default harus di antara min dan max.")
        items = c.get("items", {})
        if not isinstance(items, dict):
            raise IntentConfigError(f"{cid}: items harus objek.")
        for hw, expr in items.items():
            if not HW_RE.match(hw):
                raise IntentConfigError(f"{cid}: id hardware tidak valid: {hw!r}")
            _check_formula(f"{cid}.items.{hw}", expr)
        for e in c.get("endDevices", []):
            if not isinstance(e, dict) or e.get("type") not in END_TYPES:
                raise IntentConfigError(f"{cid}: endDevices.type harus salah satu {sorted(END_TYPES)}.")
            _check_formula(f"{cid}.endDevices.count", e.get("count"))
            if e.get("vlan") is not None and not VLAN_RE.match(str(e["vlan"])):
                raise IntentConfigError(f"{cid}: nama VLAN perangkat ujung tidak valid.")
        for v in c.get("vlans", []):
            if not isinstance(v, dict) or not VLAN_RE.match(str(v.get("nama", ""))):
                raise IntentConfigError(f"{cid}: nama VLAN harus huruf besar/angka/underscore.")
            vid = v.get("vid")
            if not isinstance(vid, int) or not 1 <= vid <= 4094:
                raise IntentConfigError(f"{cid}: VLAN {v['nama']} vid harus 1-4094.")
            if vlan_vid.setdefault(v["nama"], vid) != vid:
                raise IntentConfigError(f"VLAN {v['nama']} dipakai dengan vid berbeda.")
            _check_formula(f"{cid}.vlans.{v['nama']}.hosts", v.get("hosts"))
        if "always" in c and not isinstance(c["always"], bool):
            raise IntentConfigError(f"{cid}: always harus boolean.")
    return cfg


def _qty_of(cat: dict, text: str) -> int | None:
    q = cat.get("qty")
    if not q:
        return None
    m = re.search(q["pattern"], text, re.IGNORECASE)
    if not m:
        return None
    num = next((g for g in m.groups() if g), None)
    if num is None:
        return None
    return max(q["min"], min(q["max"], int(num)))


def match_intents(text: str, cfg: dict) -> dict:
    """Kata kunci → {rackU, matches: [{id, qty, source:"keyword", hits:[...]}]}."""
    t = str(text or "").lower()
    rack_u = None
    ru = cfg.get("rackU")
    if ru:
        m = re.search(ru["pattern"], t, re.IGNORECASE)
        if m:
            rack_u = max(ru.get("min", 4), min(ru.get("max", 48), int(m.group(1))))
    matches = []
    for c in cfg["categories"]:
        hits = [k for k in c.get("keywords", []) if keyword_regex(k).search(t)]
        if hits:
            matches.append({"id": c["id"], "qty": _qty_of(c, t), "source": "keyword", "hits": hits})
    return {"rackU": rack_u, "matches": matches}


def write_json_atomic(path: Path, data, backup: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if backup and path.exists():
        shutil.copy2(path, path.with_suffix(path.suffix + ".bak"))
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return copy.deepcopy(default)
    except (OSError, ValueError):
        return copy.deepcopy(default)


class IntentStore:
    """intents.json di satu direktori (bersama learned.json & suggestions.json). Aman dipakai antar-thread."""

    def __init__(self, directory: Path):
        self.dir = Path(directory)
        self.lock = threading.RLock()
        self._cache: tuple[float, dict] | None = None

    @property
    def path(self) -> Path:
        return self.dir / INTENTS_FILE

    def load(self) -> dict:
        with self.lock:
            try:
                mtime = self.path.stat().st_mtime
            except FileNotFoundError as e:
                raise IntentConfigError(f"Konfigurasi kategori tidak ditemukan: {self.path}") from e
            if self._cache and self._cache[0] == mtime:
                return self._cache[1]
            try:
                cfg = json.loads(self.path.read_text(encoding="utf-8"))
            except ValueError as e:
                raise IntentConfigError(f"intents.json bukan JSON valid: {e}") from e
            validate_config(cfg)
            self._cache = (mtime, cfg)
            return cfg

    def save(self, cfg: dict) -> None:
        with self.lock:
            validate_config(cfg)
            write_json_atomic(self.path, cfg, backup=True)
            self._cache = None
