"""Belajar dari input pengguna: contoh tersimpan (learned.json) dan antrean usulan kata kunci (suggestions.json).

- Setiap "Buat rak 3D" mengirim feedback: teks, kategori terdeteksi (beserta sumbernya), dan pilihan akhir pengguna.
- Contoh dipakai sebagai few-shot untuk AI (dicari dengan kemiripan Jaccard token).
- Frasa 1-3 kata yang berulang (>= SUGGEST_MIN contoh) untuk kategori yang TIDAK tertangkap kata kunci masuk antrean.
  Kata kunci hanya berubah lewat persetujuan admin.
"""

import copy
import hashlib
import re
from datetime import datetime, timezone

from .store import IntentStore, keyword_regex, read_json, write_json_atomic

LEARNED_FILE = "learned.json"
SUGGESTIONS_FILE = "suggestions.json"
MAX_LEARNED = 500
MAX_TEXT = 600
SUGGEST_MIN = 3

STOPWORDS = set(
    """
    a an and are as at be but by for from i in is it me my need of on or please the to want we with you your
    rack racks unit units point points
    ada agar aja akan aku anda atau bagi bisa buat buatkan butuh dan dari dengan di ini itu jadi juga kami
    kita ke kalau karena lalu mau minta mohon nanti nya pada perlu rak saja saya sebuah sekitar supaya
    tapi tentang terus titik tolong tujuan tujuannya tujuanya untuk yang halo hai ingin pakai buah sama
    """.split()
)
TOKEN_RE = re.compile(r"[a-z][a-z0-9-]*")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def tokens(text: str) -> list[str]:
    return TOKEN_RE.findall(str(text or "").lower())


def content_tokens(text: str) -> list[str]:
    return [t for t in tokens(text) if t not in STOPWORDS and len(t) >= 2]


def jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def phrases(text: str) -> set[str]:
    """n-gram 1-3 kata dari token isi (tanpa stopword & angka) yang bersebelahan."""
    toks = tokens(text)
    out: set[str] = set()
    run: list[str] = []
    for t in toks + [""]:
        if t and t not in STOPWORDS:
            run.append(t)
            continue
        for n in (1, 2, 3):
            for i in range(len(run) - n + 1):
                p = " ".join(run[i : i + n])
                if len(p) >= 4:
                    out.add(p)
        run = []
    return out


def _detected(items) -> list[dict]:
    """detected bisa daftar id atau daftar {id, source}."""
    out = []
    for d in items or []:
        if isinstance(d, str):
            out.append({"id": d, "source": "unknown"})
        elif isinstance(d, dict) and isinstance(d.get("id"), str):
            out.append({"id": d["id"], "source": str(d.get("source") or "unknown")})
    return out


class Learner:
    def __init__(self, store: IntentStore):
        self.store = store

    @property
    def learned_path(self):
        return self.store.dir / LEARNED_FILE

    @property
    def suggestions_path(self):
        return self.store.dir / SUGGESTIONS_FILE

    def examples(self) -> list[dict]:
        data = read_json(self.learned_path, [])
        return data if isinstance(data, list) else []

    def suggestions(self) -> list[dict]:
        data = read_json(self.suggestions_path, [])
        return data if isinstance(data, list) else []

    def similar(self, text: str, k: int = 5, min_score: float = 0.15) -> list[dict]:
        q = set(content_tokens(text))
        scored = [(jaccard(q, set(content_tokens(e.get("text", "")))), e) for e in self.examples()]
        scored = [(s, e) for s, e in scored if s >= min_score and e.get("final", {}).get("categories")]
        scored.sort(key=lambda x: -x[0])
        return [e for _, e in scored[:k]]

    def record(self, text: str, detected, final: dict) -> dict:
        """Simpan satu feedback lalu perbarui antrean usulan. Mengembalikan {stored, suggestions}."""
        cfg = self.store.load()
        ids = {c["id"] for c in cfg["categories"]}
        final_cats = [c for c in (final or {}).get("categories", []) if c in ids]
        qty = {k: int(v) for k, v in ((final or {}).get("qty") or {}).items() if isinstance(v, (int, float))}
        entry = {
            "ts": now_iso(),
            "text": str(text)[:MAX_TEXT],
            "detected": [d for d in _detected(detected) if d["id"] in ids],
            "final": {"categories": final_cats, "qty": qty},
        }
        with self.store.lock:
            items = self.examples()
            items.append(entry)
            items = items[-MAX_LEARNED:]
            write_json_atomic(self.learned_path, items)
            new = self._refresh_suggestions(cfg, items)
        return {"stored": True, "suggestions": new}

    def _refresh_suggestions(self, cfg: dict, items: list[dict]) -> int:
        """Hitung ulang (frasa, kategori) dari semua contoh. Mengembalikan jumlah usulan pending baru."""
        cats = {c["id"]: c for c in cfg["categories"]}
        counts: dict[tuple[str, str], list[str]] = {}
        for e in items:
            src = {d["id"]: d["source"] for d in _detected(e.get("detected"))}
            for cid in e.get("final", {}).get("categories", []):
                cat = cats.get(cid)
                # Hanya kategori yang tidak tertangkap kata kunci (dari AI / tidak diketahui) yang dipelajari.
                if not cat or src.get(cid) == "keyword":
                    continue
                regs = [keyword_regex(k) for k in cat.get("keywords", [])]
                for p in phrases(e.get("text", "")):
                    if any(r.search(p) for r in regs):
                        continue
                    counts.setdefault((p, cid), []).append(e.get("text", ""))
        current = self.suggestions()
        by_key = {(s["phrase"], s["category"]): s for s in current}
        added = 0
        for (p, cid), texts in counts.items():
            if len(texts) < SUGGEST_MIN:
                continue
            s = by_key.get((p, cid))
            if s is None:
                s = {
                    "id": hashlib.sha1(f"{p}|{cid}".encode()).hexdigest()[:10],
                    "phrase": p,
                    "category": cid,
                    "status": "pending",
                    "created": now_iso(),
                }
                current.append(s)
                by_key[(p, cid)] = s
                added += 1
            if s["status"] == "pending":
                s["count"] = len(texts)
                s["examples"] = texts[-3:]
        write_json_atomic(self.suggestions_path, current)
        return added

    def decide(self, sid: str, action: str) -> dict:
        """Setujui (tambah kata kunci, naikkan versi) atau tolak satu usulan."""
        with self.store.lock:
            items = self.suggestions()
            s = next((x for x in items if x.get("id") == sid), None)
            if s is None:
                raise KeyError(sid)
            if s["status"] != "pending":
                raise ValueError(f"Usulan sudah {s['status']}.")
            version = None
            if action == "approve":
                cfg = copy.deepcopy(self.store.load())
                cat = next((c for c in cfg["categories"] if c["id"] == s["category"]), None)
                if cat is None:
                    raise ValueError("Kategori usulan sudah tidak ada.")
                # Escape karakter regex saja (spasi dibiarkan) supaya terbaca sama di Python dan JS.
                kw = re.sub(r"([.^$*+?{}\[\]\\|()-])", r"\\\1", s["phrase"])
                if kw not in cat.setdefault("keywords", []):
                    cat["keywords"].append(kw)
                cfg["version"] = int(cfg["version"]) + 1
                self.store.save(cfg)
                version = cfg["version"]
                s["status"] = "approved"
            elif action == "reject":
                s["status"] = "rejected"
            else:
                raise ValueError("action harus approve atau reject.")
            s["decided"] = now_iso()
            write_json_atomic(self.suggestions_path, items)
            return {"suggestion": s, "version": version or self.store.load()["version"]}
