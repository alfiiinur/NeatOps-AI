// Evaluator rumus jumlah yang aman (tanpa eval): qty, angka, ceil/max/min, + - * / dan kurung.
// Sama persis dengan infra/app/intents/formula.py.

const FUNCS = new Set(["ceil", "max", "min"]);

export class FormulaError extends Error {}

function tokens(src) {
  const out = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([a-z]+)|(\S))/gy;
  const s = src.trim();
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < s.length && (m = re.exec(s))) {
    if (m[1] != null) out.push(["num", m[1]]);
    else if (m[2] != null) {
      if (m[2] !== "qty" && !FUNCS.has(m[2])) throw new FormulaError(`Nama tidak dikenal di rumus: ${m[2]}`);
      out.push(["name", m[2]]);
    } else if ("+-*/(),".includes(m[3])) out.push(["op", m[3]]);
    else throw new FormulaError(`Karakter tidak diizinkan di rumus: ${m[3]}`);
  }
  if (re.lastIndex < s.length) throw new FormulaError(`Rumus tidak valid: ${src}`);
  return out;
}

/** Angka atau string rumus → angka. Melempar FormulaError bila tidak valid. */
export function evaluate(expr, qty = 1) {
  if (typeof expr === "number" && Number.isFinite(expr)) return expr;
  if (typeof expr !== "string" || expr.length > 80) throw new FormulaError("Rumus harus angka atau teks pendek.");
  const toks = tokens(expr);
  let i = 0;
  const peek = () => toks[i] ?? ["end", ""];
  const is = (k, v) => peek()[0] === k && peek()[1] === v;
  const take = (k, v) => {
    const t = peek();
    if ((k && t[0] !== k) || (v && t[1] !== v)) throw new FormulaError(`Rumus tidak valid: ${expr}`);
    i++;
    return t;
  };
  function primary() {
    const t = peek();
    if (is("op", "-")) {
      take();
      return -primary();
    }
    if (is("op", "(")) {
      take();
      const v = add();
      take("op", ")");
      return v;
    }
    if (t[0] === "num") {
      take();
      return Number(t[1]);
    }
    if (t[0] === "name") {
      take();
      if (t[1] === "qty") return Number(qty);
      take("op", "(");
      const args = [add()];
      while (is("op", ",")) {
        take();
        args.push(add());
      }
      take("op", ")");
      if (t[1] === "ceil" && args.length === 1) return Math.ceil(args[0] - 1e-9);
      if ((t[1] === "max" || t[1] === "min") && args.length >= 2) return Math[t[1]](...args);
      throw new FormulaError(`Jumlah argumen salah untuk ${t[1]}.`);
    }
    throw new FormulaError(`Rumus tidak valid: ${expr}`);
  }
  function mul() {
    let v = primary();
    while (is("op", "*") || is("op", "/")) {
      const op = take()[1];
      const r = primary();
      if (op === "/") {
        if (r === 0) throw new FormulaError("Pembagian dengan nol.");
        v /= r;
      } else v *= r;
    }
    return v;
  }
  function add() {
    let v = mul();
    while (is("op", "+") || is("op", "-")) {
      const op = take()[1];
      const r = mul();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  const v = add();
  if (peek()[0] !== "end") throw new FormulaError(`Rumus tidak valid: ${expr}`);
  return v;
}
