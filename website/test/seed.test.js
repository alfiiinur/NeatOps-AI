import { describe, it } from "node:test";
import assert from "node:assert/strict";
import config from "../src/lib/rack/intents/fallbackIntents.json" with { type: "json" };
import { matchIntents } from "../src/lib/rack/intents/match.js";
import { buildRackPlan } from "../src/lib/rack/intents/plan.js";
import { seedRackProject, takeOpenTab } from "../src/lib/rack/intents/seed.js";
import { loadRackProjects, saveRackProjects } from "../src/lib/rack/rackProjects.js";

const EXAMPLE = "halo buatkan rak 12 u yang nanti tujuanya buat cctv 16 titik, jaringan internet, vlan mikrotik";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

describe("seedRackProject", () => {
  const m = matchIntents(EXAMPLE, config);
  const plan = buildRackPlan({ rackU: m.rackU, categories: m.matches }, config);
  const { project, warnings } = seedRackProject(plan, { name: "Rak CCTV" });

  it("rak terisi, VLAN, dan 16 CCTV di port switch", () => {
    assert.equal(project.step, 3);
    assert.equal(project.racks.length, 1);
    const ids = project.racks[0].slots.map((s) => s.id);
    for (const id of ["tplink-vigi-nvr", "cisco-switch-24", "mikrotik-rb", "ups-apc-2u"]) assert.ok(ids.includes(id), id);
    assert.ok(project.racks[0].slots.every((s) => !("ilustrasi" in s)));
    assert.deepEqual(project.network.vlans.map((v) => [v.nama, v.vid]), [["DATA", 10], ["CCTV", 20], ["MGMT", 99]]);
    const cams = project.racks[0].endDevices.filter((d) => d.type === "cctv");
    assert.equal(cams.length, 16);
    assert.ok(cams.every((d) => d.vlan === 20 && d.poe));
    const sw = project.racks[0].slots.find((s) => s.id === "cisco-switch-24");
    assert.ok(cams.every((d) => d.sw.key === sw.key));
    assert.equal(new Set(cams.map((d) => d.sw.port)).size, 16, "tiap kamera di port berbeda");
    assert.equal(project.racks[0].dataCabling, "manual");
    assert.deepEqual(warnings, []);
  });

  it("tersimpan dan dimuat ulang (normalize mempertahankan penanda 3D)", () => {
    const st = memStorage();
    saveRackProjects(st, [project], project.id);
    const loaded = loadRackProjects(st);
    const p = loaded.items[0];
    assert.equal(loaded.currentId, project.id);
    assert.equal(p.openTab, "3d");
    assert.equal(p.racks[0].endDevices.length, 16);
    assert.equal(p.network.vlans.length, 3);
  });

  it("penanda tab 3D hanya terpakai sekali", () => {
    const first = takeOpenTab(project);
    assert.equal(first.tab, "3d");
    assert.ok(!("openTab" in first.project));
    assert.equal(takeOpenTab(first.project).tab, "susunan");
  });

  it("port tidak cukup → peringatan, rak tetap dibuat", () => {
    const p = buildRackPlan({ categories: [{ id: "cctv", qty: 30 }] }, config, { qty: { "cisco-switch-24": 1 } });
    const r = seedRackProject(p);
    assert.ok(r.project.racks.length >= 1);
    assert.ok(r.warnings.some((w) => /belum tersambung/.test(w)));
  });
});
