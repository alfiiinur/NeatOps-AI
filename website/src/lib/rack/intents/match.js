// Pencocokan kata kunci kategori (offline). Sama dengan match_intents di infra/app/intents/store.py.

const reCache = new Map();

/** Kata kunci (fragmen regex) dibatasi tepi kata: "ap" tidak cocok di "tampilan". */
export function keywordRegex(kw) {
  let re = reCache.get(kw);
  if (!re) {
    re = new RegExp(`(?<![a-z0-9])(?:${kw})(?![a-z0-9])`, "i");
    reCache.set(kw, re);
  }
  return re;
}

function qtyOf(cat, text) {
  const q = cat.qty;
  if (!q) return null;
  const m = new RegExp(q.pattern, "i").exec(text);
  if (!m) return null;
  const num = m.slice(1).find((g) => g);
  if (num == null) return null;
  return Math.max(q.min, Math.min(q.max, parseInt(num, 10)));
}

/** Teks → { rackU (null bila tidak disebut), matches: [{ id, qty, source: "keyword", hits }] }. */
export function matchIntents(text, config) {
  const t = String(text ?? "").toLowerCase();
  let rackU = null;
  const ru = config?.rackU;
  if (ru) {
    const m = new RegExp(ru.pattern, "i").exec(t);
    if (m) rackU = Math.max(ru.min ?? 4, Math.min(ru.max ?? 48, parseInt(m[1], 10)));
  }
  const matches = [];
  for (const c of config?.categories ?? []) {
    let hits;
    try {
      hits = (c.keywords ?? []).filter((k) => keywordRegex(k).test(t));
    } catch {
      continue; // kata kunci rusak di konfigurasi: lewati kategori, jangan gagalkan seluruh rencana
    }
    if (hits.length) matches.push({ id: c.id, qty: qtyOf(c, t), source: "keyword", hits });
  }
  return { rackU, matches };
}
