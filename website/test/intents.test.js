import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluate, FormulaError } from "../src/lib/rack/intents/formula.js";
import { matchIntents } from "../src/lib/rack/intents/match.js";
import { buildRackPlan, configHardwareIds } from "../src/lib/rack/intents/plan.js";
import { HARDWARE_CATALOG } from "../src/lib/rack/rackSimulator.js";

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const config = readJson("../src/lib/rack/intents/fallbackIntents.json");
const EXAMPLE = "halo buatkan rak 12 u yang nanti tujuanya buat cctv 16 titik, jaringan internet, vlan mikrotik";

describe("intents: konfigurasi", () => {
  it("cadangan frontend sama dengan konfigurasi backend (jalankan `npm run sync-intents` bila beda)", () => {
    assert.deepEqual(config, readJson("../../infra/knowledge/intents/intents.json"));
  });
  it("19 kategori, semua id hardware ada di katalog", () => {
    assert.equal(config.categories.length, 19);
    const ids = new Set(HARDWARE_CATALOG.map((h) => h.id));
    for (const id of configHardwareIds(config)) assert.ok(ids.has(id), `hardware ${id} tidak ada di katalog`);
  });
  it("semua kata kunci & pola bisa dikompilasi di JS", () => {
    for (const c of config.categories) {
      for (const k of c.keywords) new RegExp(`(?<![a-z0-9])(?:${k})(?![a-z0-9])`, "i");
      if (c.qty) new RegExp(c.qty.pattern, "i");
    }
  });
});

describe("intents: rumus aman", () => {
  it("menghitung", () => {
    assert.equal(evaluate("ceil(qty/22)", 16), 1);
    assert.equal(evaluate("ceil(qty/22)", 23), 2);
    assert.equal(evaluate("max(1, qty*2)-1", 3), 5);
    assert.equal(evaluate(4), 4);
  });
  it("menolak rumus berbahaya", () => {
    for (const bad of ["constructor", "qty**2", "alert(1)", "qty;1", "a+1", "this.x", "`x`"])
      assert.throws(() => evaluate(bad, 1), FormulaError, bad);
  });
});

describe("intents: kalimat contoh", () => {
  const m = matchIntents(EXAMPLE, config);
  it("kata kunci", () => {
    const ids = m.matches.map((x) => x.id);
    assert.equal(m.rackU, 12);
    for (const id of ["cctv", "internet", "vlan", "mikrotik"]) assert.ok(ids.includes(id), id);
    assert.equal(m.matches.find((x) => x.id === "cctv").qty, 16);
    assert.ok(!ids.includes("wifi"));
  });
  it("rencana rak", () => {
    const p = buildRackPlan({ rackU: m.rackU, categories: m.matches }, config);
    assert.equal(p.rackU, 12);
    for (const hw of ["tplink-vigi-nvr", "cisco-switch-24", "mikrotik-rb", "ups-apc-2u", "pdu-rack-1u"])
      assert.ok(p.items[hw] >= 1, hw);
    assert.equal(p.items["mikrotik-rb"], 1, "item digabung dengan nilai maksimum, bukan dijumlah");
    assert.deepEqual(p.endDevices.find((e) => e.type === "cctv"), { type: "cctv", vlan: "CCTV", count: 16, category: "cctv" });
    assert.deepEqual(p.vlans.map((v) => v.nama), ["DATA", "CCTV", "MGMT"]);
    assert.equal(p.estRacks, 1);
    assert.ok(p.usedU <= 12);
    assert.ok(p.categories.some((c) => c.id === "daya" && c.source === "always"));
    assert.deepEqual(p.warnings, []);
  });
  it("teks tanpa kebutuhan rak → kosong", () => {
    const x = matchIntents("tolong cek kerapian foto saya", config);
    const p = buildRackPlan({ categories: x.matches }, config);
    assert.equal(p.empty, true);
  });
});

describe("intents: koreksi pengguna", () => {
  const spec = { rackU: 12, categories: matchIntents(EXAMPLE, config).matches };
  it("hapus kategori", () => {
    const p = buildRackPlan(spec, config, { removed: ["cctv"] });
    assert.ok(!p.items["tplink-vigi-nvr"]);
    assert.ok(!p.endDevices.some((e) => e.type === "cctv"));
    assert.ok(!p.vlans.some((v) => v.nama === "CCTV"));
  });
  it("ubah jumlah perangkat (0 = hapus, dibatasi 10)", () => {
    const p = buildRackPlan(spec, config, { qty: { "server-2u-hpe": 2, "mikrotik-rb": 0, "cisco-switch-24": 99 } });
    assert.equal(p.items["server-2u-hpe"], 2);
    assert.ok(!("mikrotik-rb" in p.items));
    assert.equal(p.items["cisco-switch-24"], 10);
  });
  it("qty kategori dari AI dibatasi min/max", () => {
    const p = buildRackPlan({ categories: [{ id: "cctv", qty: 500, source: "ai" }] }, config);
    assert.equal(p.categories.find((c) => c.id === "cctv").qty, 64);
    assert.equal(p.items["cisco-switch-24"], 3);
  });
});
