"""Evaluator rumus jumlah yang aman (tanpa eval): qty, angka, ceil/max/min, + - * / dan kurung.

Sama persis dengan website/src/lib/rack/intents/formula.js.
"""

import math
import re

_TOKEN = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|([a-z]+)|(.))")
_FUNCS = {"ceil": 1, "max": 2, "min": 2}


class FormulaError(ValueError):
    pass


def _tokens(src: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    pos = 0
    src = src.strip()
    while pos < len(src):
        m = _TOKEN.match(src, pos)
        if not m or m.end() == pos:
            raise FormulaError(f"Rumus tidak valid: {src!r}")
        num, name, op = m.groups()
        if num is not None:
            out.append(("num", num))
        elif name is not None:
            if name != "qty" and name not in _FUNCS:
                raise FormulaError(f"Nama tidak dikenal di rumus: {name!r}")
            out.append(("name", name))
        elif op in "+-*/(),":
            out.append(("op", op))
        elif not op.isspace():
            raise FormulaError(f"Karakter tidak diizinkan di rumus: {op!r}")
        pos = m.end()
    return out


def evaluate(expr, qty: float = 1) -> float:
    """Angka atau string rumus → angka. Melempar FormulaError bila tidak valid."""
    if isinstance(expr, bool):
        raise FormulaError("Rumus tidak boleh boolean.")
    if isinstance(expr, (int, float)):
        return float(expr)
    if not isinstance(expr, str) or len(expr) > 80:
        raise FormulaError("Rumus harus angka atau teks pendek.")
    toks = _tokens(expr)
    i = 0

    def peek():
        return toks[i] if i < len(toks) else ("end", "")

    def take(kind=None, val=None):
        nonlocal i
        t = peek()
        if (kind and t[0] != kind) or (val and t[1] != val):
            raise FormulaError(f"Rumus tidak valid: {expr!r}")
        i += 1
        return t

    def primary():
        t = peek()
        if t == ("op", "-"):
            take()
            return -primary()
        if t == ("op", "("):
            take()
            v = add()
            take("op", ")")
            return v
        if t[0] == "num":
            take()
            return float(t[1])
        if t[0] == "name":
            take()
            if t[1] == "qty":
                return float(qty)
            take("op", "(")
            args = [add()]
            while peek() == ("op", ","):
                take()
                args.append(add())
            take("op", ")")
            if t[1] == "ceil" and len(args) == 1:
                return float(math.ceil(args[0] - 1e-9))
            if t[1] in ("max", "min") and len(args) >= 2:
                return float(max(args) if t[1] == "max" else min(args))
            raise FormulaError(f"Jumlah argumen salah untuk {t[1]}.")
        raise FormulaError(f"Rumus tidak valid: {expr!r}")

    def mul():
        v = primary()
        while peek() in (("op", "*"), ("op", "/")):
            op = take()[1]
            r = primary()
            if op == "/":
                if r == 0:
                    raise FormulaError("Pembagian dengan nol.")
                v = v / r
            else:
                v = v * r
        return v

    def add():
        v = mul()
        while peek() in (("op", "+"), ("op", "-")):
            op = take()[1]
            r = mul()
            v = v + r if op == "+" else v - r
        return v

    v = add()
    if peek()[0] != "end":
        raise FormulaError(f"Rumus tidak valid: {expr!r}")
    return v
