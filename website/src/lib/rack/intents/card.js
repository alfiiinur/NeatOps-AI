// Logika kartu ringkasan di landing (murni, bisa diuji): koreksi pengguna → overrides untuk buildRackPlan.

import { HARDWARE_CATALOG } from "../rackSimulator.js";
import { MAX_PER_HW, buildRackPlan } from "./plan.js";

export const RACK_SIZES = [6, 9, 12, 15, 18, 20, 22, 24, 27, 32, 36, 42, 45, 48];

export const emptyOverrides = () => ({ removed: [], qty: {}, rackU: null });

/** Ukuran rak berikutnya/sebelumnya di daftar ukuran standar. */
export function stepRackU(current, dir) {
  if (dir > 0) return RACK_SIZES.find((u) => u > current) ?? RACK_SIZES[RACK_SIZES.length - 1];
  return [...RACK_SIZES].reverse().find((u) => u < current) ?? RACK_SIZES[0];
}

/** Hitung rencana dari spec + koreksi (termasuk ukuran rak). */
export function planWith(spec, config, ov) {
  const s = ov.rackU ? { ...spec, rackU: ov.rackU } : spec;
  return buildRackPlan(s, config, ov);
}

export function removeCategory(ov, id) {
  return ov.removed.includes(id) ? ov : { ...ov, removed: [...ov.removed, id] };
}

/** Ubah jumlah satu perangkat (0..MAX_PER_HW). */
export function adjustQty(ov, plan, hwId, delta) {
  const cur = plan.items[hwId] ?? 0;
  const next = Math.max(0, Math.min(MAX_PER_HW, cur + delta));
  return { ...ov, qty: { ...ov.qty, [hwId]: next } };
}

/**
 * Baris perangkat untuk kartu: semua perangkat yang direkomendasikan kategori aktif (meski jumlahnya
 * diubah ke 0, supaya bisa ditambah lagi), urut sesuai rekomendasi.
 */
export function deviceRows(spec, config, ov) {
  const base = buildRackPlan(ov.rackU ? { ...spec, rackU: ov.rackU } : spec, config, { removed: ov.removed });
  const plan = planWith(spec, config, ov);
  const ids = [...new Set([...Object.keys(base.items), ...Object.keys(plan.items)])];
  return ids.map((id) => {
    const hw = HARDWARE_CATALOG.find((h) => h.id === id);
    return { id, nama: hw?.nama ?? id, unitHeight: hw?.unitHeight ?? 1, qty: plan.items[id] ?? 0 };
  });
}
