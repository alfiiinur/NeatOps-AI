import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  planFromBrief,
  loadIntents,
  clearIntentsCache,
  sendFeedback,
  fetchSuggestions,
  decideSuggestion,
} from "../src/lib/rack/intents/planner.js";
import fallback from "../src/lib/rack/intents/fallbackIntents.json" with { type: "json" };

const API = "http://api.test";
const EXAMPLE = "rak 12U untuk cctv 16 titik, internet, vlan mikrotik";
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const key = `${init.method ?? "GET"} ${url.replace(API, "")}`;
    const r = routes[key];
    if (!r) throw new TypeError("fetch failed");
    return typeof r === "function" ? r(init) : r;
  };
  fn.calls = calls;
  return fn;
}

beforeEach(() => clearIntentsCache());

describe("planner", () => {
  it("backend mati → cadangan + kata kunci lokal", async () => {
    const f = fakeFetch({});
    const r = await planFromBrief(EXAMPLE, { apiUrl: API, fetchImpl: f });
    assert.equal(r.source, "local");
    assert.equal(r.ai, false);
    assert.ok(r.plan.items["tplink-vigi-nvr"]);
    assert.equal((await loadIntents({ apiUrl: API, fetchImpl: f })).source, "fallback");
  });

  it("tanpa VITE_API_URL tidak memanggil jaringan", async () => {
    const f = fakeFetch({});
    const r = await planFromBrief(EXAMPLE, { apiUrl: "", fetchImpl: f });
    assert.equal(f.calls.length, 0);
    assert.equal(r.plan.rackU, 12);
  });

  it("backend normal: konfigurasi dari backend dipakai", async () => {
    const cfg = structuredClone(fallback);
    cfg.version = 7;
    cfg.categories.find((c) => c.id === "cctv").keywords.push("awasi gudang");
    const f = fakeFetch({
      "GET /plan/intents": json(cfg),
      "POST /plan": json({ version: 7, rackU: null, categories: [], ai: false }),
    });
    const r = await planFromBrief("tolong awasi gudang", { apiUrl: API, fetchImpl: f });
    assert.equal(r.config.version, 7);
    assert.ok(r.spec.categories.some((c) => c.id === "cctv" && c.source === "keyword"));
  });

  it("AI menambah kategori dan mengisi qty yang kosong", async () => {
    const f = fakeFetch({
      "GET /plan/intents": json(fallback),
      "POST /plan": json({
        version: 1,
        rackU: 24,
        categories: [
          { id: "cctv", qty: 12, source: "ai" },
          { id: "backup", qty: null, source: "ai" },
        ],
        ai: true,
      }),
    });
    const r = await planFromBrief("amankan data dan pantau kamera", { apiUrl: API, fetchImpl: f });
    const ids = Object.fromEntries(r.spec.categories.map((c) => [c.id, c]));
    assert.equal(r.ai, true);
    assert.equal(r.spec.rackU, 24);
    assert.equal(ids.cctv.source, "keyword"); // "kamera" kata kunci lokal
    assert.equal(ids.cctv.qty, 12);
    assert.equal(ids.backup.source, "ai");
    assert.ok(r.plan.items["nas-synology"]);
  });

  it("feedback mengirim sumber deteksi & pilihan akhir, gagal tidak melempar", async () => {
    let body = null;
    const f = fakeFetch({ "POST /plan/feedback": (init) => ((body = JSON.parse(init.body)), json({ stored: true })) });
    const r = await planFromBrief(EXAMPLE, { apiUrl: "", fetchImpl: f });
    assert.equal(await sendFeedback({ text: EXAMPLE, spec: r.spec, plan: r.plan }, { apiUrl: API, fetchImpl: f }), true);
    assert.ok(body.detected.some((d) => d.id === "cctv" && d.source === "keyword"));
    assert.ok(!body.final.categories.includes("daya"));
    assert.equal(await sendFeedback({ text: "x" }, { apiUrl: API, fetchImpl: fakeFetch({}) }), false);
  });

  it("admin: header token & approve membuang cache konfigurasi", async () => {
    const f = fakeFetch({
      "GET /plan/intents": json(fallback),
      "GET /plan/intents/suggestions": (init) =>
        init.headers["X-Admin-Token"] === "t" ? json({ version: 1, suggestions: [] }) : json({ detail: "x" }, 403),
      "POST /plan/intents/suggestions/ab12": json({ version: 2 }),
    });
    assert.deepEqual(await fetchSuggestions("t", { apiUrl: API, fetchImpl: f }), { version: 1, suggestions: [] });
    await assert.rejects(fetchSuggestions("salah", { apiUrl: API, fetchImpl: f }), (e) => e.status === 403);
    await loadIntents({ apiUrl: API, fetchImpl: f });
    const before = f.calls.filter((c) => c.url.endsWith("/plan/intents")).length;
    await decideSuggestion("t", "ab12", "approve", { apiUrl: API, fetchImpl: f });
    await loadIntents({ apiUrl: API, fetchImpl: f });
    assert.equal(f.calls.filter((c) => c.url.endsWith("/plan/intents")).length, before + 1);
  });
});
