import { describe, it } from "node:test";
import assert from "node:assert/strict";
import config from "../src/lib/rack/intents/fallbackIntents.json" with { type: "json" };
import { matchIntents } from "../src/lib/rack/intents/match.js";
import { emptyOverrides, planWith, removeCategory, adjustQty, deviceRows, stepRackU } from "../src/lib/rack/intents/card.js";

const m = matchIntents("rak 12U cctv 16 titik, internet, vlan mikrotik", config);
const spec = { rackU: m.rackU, categories: m.matches };

describe("kartu ringkasan", () => {
  it("hapus kategori menghapus perangkat & VLAN-nya", () => {
    const ov = removeCategory(emptyOverrides(), "cctv");
    const p = planWith(spec, config, ov);
    assert.ok(!p.items["tplink-vigi-nvr"]);
    assert.ok(!p.categories.some((c) => c.id === "cctv"));
    assert.equal(removeCategory(ov, "cctv"), ov);
  });
  it("+/− jumlah, 0 tetap tampil di daftar agar bisa ditambah lagi", () => {
    let ov = emptyOverrides();
    let p = planWith(spec, config, ov);
    ov = adjustQty(ov, p, "mikrotik-rb", -1);
    p = planWith(spec, config, ov);
    assert.ok(!("mikrotik-rb" in p.items));
    const row = deviceRows(spec, config, ov).find((r) => r.id === "mikrotik-rb");
    assert.equal(row.qty, 0);
    ov = adjustQty(ov, p, "mikrotik-rb", 1);
    assert.equal(planWith(spec, config, ov).items["mikrotik-rb"], 1);
    for (let i = 0; i < 20; i++) ov = adjustQty(ov, planWith(spec, config, ov), "mikrotik-rb", 1);
    assert.equal(planWith(spec, config, ov).items["mikrotik-rb"], 10);
  });
  it("hapus semua kategori → rencana kosong", () => {
    let ov = emptyOverrides();
    for (const c of spec.categories) ov = removeCategory(ov, c.id);
    assert.equal(planWith(spec, config, ov).empty, true);
  });
  it("ukuran rak standar", () => {
    assert.equal(stepRackU(12, 1), 15);
    assert.equal(stepRackU(12, -1), 9);
    assert.equal(stepRackU(48, 1), 48);
    assert.equal(planWith(spec, config, { ...emptyOverrides(), rackU: 24 }).rackU, 24);
  });
});
