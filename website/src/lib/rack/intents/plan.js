// Kategori terdeteksi → rencana rak: hardware (dari katalog), perangkat ujung, VLAN, perkiraan U & jumlah rak.
// Hanya aturan di konfigurasi yang memilih hardware; AI cukup memilih id kategori + angka.

import { HARDWARE_CATALOG } from "../rackSimulator.js";
import { planBins, MAX_RACKS } from "../rackMulti.js";
import { evaluate } from "./formula.js";

export const MAX_PER_HW = 10;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const hwOf = (id) => HARDWARE_CATALOG.find((h) => h.id === id);

/** Jalankan rumus; nilai rusak dianggap 0 dan dicatat sebagai peringatan. */
function num(expr, qty, warnings, where) {
  try {
    const v = evaluate(expr, qty);
    return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  } catch (e) {
    warnings.push(`${where}: ${e.message}`);
    return 0;
  }
}

/**
 * @param {{ rackU?: number|null, categories: {id:string, qty?:number|null, source?:string}[] }} spec
 * @param {object} config isi intents.json
 * @param {{ removed?: string[], qty?: Record<string, number> }} [overrides] koreksi pengguna di kartu ringkasan
 */
export function buildRackPlan(spec, config, overrides = {}) {
  const warnings = [];
  const byId = new Map((config?.categories ?? []).map((c) => [c.id, c]));
  const removed = new Set(overrides.removed ?? []);
  const seen = new Map();
  for (const c of spec?.categories ?? []) {
    if (!byId.has(c.id) || removed.has(c.id) || seen.has(c.id)) continue;
    seen.set(c.id, { id: c.id, qty: c.qty ?? null, source: c.source ?? "keyword" });
  }
  // Kategori "always" (daya) hanya ikut bila ada kebutuhan rak lain.
  const hasNeed = [...seen.keys()].some((id) => !byId.get(id).always);
  if (hasNeed) {
    for (const c of byId.values())
      if (c.always && !seen.has(c.id) && !removed.has(c.id)) seen.set(c.id, { id: c.id, qty: null, source: "always" });
  }
  const r = config?.rackU ?? {};
  const rackU = clamp(Math.round(Number(spec?.rackU) || r.default || 12), r.min ?? 4, r.max ?? 48);
  if (!hasNeed) {
    return { rackU, items: {}, endDevices: [], vlans: [], categories: [], warnings, usedU: 0, estRacks: 0, empty: true };
  }

  const order = [...byId.keys()];
  const cats = [...seen.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const items = {};
  const ends = new Map();
  const vlans = new Map();
  const categories = [];
  for (const sel of cats) {
    const cat = byId.get(sel.id);
    const qty = cat.qty ? clamp(Math.round(sel.qty ?? cat.qty.default), cat.qty.min, cat.qty.max) : null;
    const q = qty ?? 1;
    categories.push({ id: cat.id, label: cat.label, qty, hasQty: !!cat.qty, source: sel.source, always: !!cat.always });
    for (const [hw, expr] of Object.entries(cat.items ?? {})) {
      const n = clamp(num(expr, q, warnings, `${cat.id}.${hw}`), 0, MAX_PER_HW);
      items[hw] = Math.max(items[hw] ?? 0, n);
    }
    for (const e of cat.endDevices ?? []) {
      const count = num(e.count, q, warnings, `${cat.id}.endDevices`);
      if (!count) continue;
      const key = `${e.type}|${e.vlan ?? ""}`;
      const prev = ends.get(key);
      ends.set(key, { type: e.type, vlan: e.vlan ?? null, count: Math.max(prev?.count ?? 0, count), category: cat.id });
    }
    for (const v of cat.vlans ?? []) {
      const hosts = Math.max(1, num(v.hosts, q, warnings, `${cat.id}.vlans`));
      const prev = vlans.get(v.nama);
      vlans.set(v.nama, { nama: v.nama, vid: v.vid, hosts: Math.max(prev?.hosts ?? 0, hosts) });
    }
  }

  // Koreksi jumlah per perangkat dari kartu (0 = dihapus).
  for (const [hw, n] of Object.entries(overrides.qty ?? {})) {
    if (!hwOf(hw)) continue;
    items[hw] = clamp(Math.round(Number(n) || 0), 0, MAX_PER_HW);
  }
  for (const hw of Object.keys(items)) {
    if (!hwOf(hw)) {
      warnings.push(`Hardware "${hw}" tidak ada di katalog dan dilewati.`);
      delete items[hw];
    } else if (!items[hw]) delete items[hw];
  }

  const list = Object.entries(items).map(([hwId, qty]) => ({ hwId, qty }));
  const usedU = list.reduce((s, it) => s + hwOf(it.hwId).unitHeight * it.qty, 0);
  const estRacks = list.length ? planBins(rackU, list).bins.length : 0;
  if (estRacks > MAX_RACKS) warnings.push(`Butuh ${estRacks} rak, melebihi batas ${MAX_RACKS}. Naikkan ukuran rak atau kurangi perangkat.`);

  // Perkiraan port: perangkat ujung vs port akses switch (24/16 port per switch).
  const ports = Object.entries(items).reduce((s, [id, q]) => {
    const h = hwOf(id);
    if (!h.tags?.includes("switch")) return s;
    return s + q * (/16/.test(id) ? 14 : 22);
  }, 0);
  const endTotal = [...ends.values()].reduce((s, e) => s + e.count, 0);
  if (endTotal > ports) warnings.push(`${endTotal} perangkat ujung butuh lebih banyak port switch (perkiraan ${ports} port).`);

  return {
    rackU,
    items,
    endDevices: [...ends.values()],
    vlans: [...vlans.values()].sort((a, b) => a.vid - b.vid),
    categories,
    warnings,
    usedU,
    estRacks,
    empty: false,
  };
}

/** Semua id hardware yang dirujuk konfigurasi (untuk validasi terhadap katalog). */
export function configHardwareIds(config) {
  const ids = new Set();
  for (const c of config?.categories ?? []) for (const id of Object.keys(c.items ?? {})) ids.add(id);
  return [...ids];
}
