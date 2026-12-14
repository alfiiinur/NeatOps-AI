// Klien perencana rak dari teks bebas (landing page) + feedback belajar + API admin usulan kata kunci.
// Backend (infra/app/api/plan.py) opsional: tanpa backend, konfigurasi cadangan & kata kunci lokal tetap jalan.

import { backendUrl } from "../../audit/backend.js";
import fallbackIntents from "./fallbackIntents.json" with { type: "json" };
import { matchIntents } from "./match.js";
import { buildRackPlan } from "./plan.js";

let cache = null; // { config, source, apiUrl }

const isConfig = (c) => c && Number.isInteger(c.version) && Array.isArray(c.categories) && c.categories.length > 0;

async function fetchJson(url, { fetchImpl = fetch, timeoutMs = 8000, ...init } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      const err = new Error(`status ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function clearIntentsCache() {
  cache = null;
}

/** Konfigurasi kategori: dari backend (GET /plan/intents) bila ada, selain itu salinan cadangan. */
export async function loadIntents({ apiUrl = backendUrl(), fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  if (cache && cache.apiUrl === apiUrl) return cache;
  let config = fallbackIntents;
  let source = "fallback";
  if (apiUrl) {
    try {
      const data = await fetchJson(`${apiUrl}/plan/intents`, { fetchImpl, timeoutMs });
      if (isConfig(data)) {
        config = data;
        source = "backend";
      }
    } catch {
      /* backend mati: pakai cadangan */
    }
  }
  cache = { config, source, apiUrl };
  return cache;
}

/** Gabungkan kategori lokal (kata kunci) dengan hasil backend (kata kunci server + AI). */
export function mergeSpecs(local, remote) {
  const byId = new Map(local.matches.map((m) => [m.id, { id: m.id, qty: m.qty, source: m.source }]));
  for (const r of remote?.categories ?? []) {
    if (!r?.id) continue;
    const cur = byId.get(r.id);
    if (cur) {
      if (cur.qty == null && r.qty != null) cur.qty = r.qty;
    } else byId.set(r.id, { id: r.id, qty: r.qty ?? null, source: r.source ?? "ai" });
  }
  return { rackU: local.rackU ?? remote?.rackU ?? null, categories: [...byId.values()] };
}

/**
 * Teks → { spec, plan, config, ai, source }. `spec` disimpan untuk menghitung ulang rencana saat pengguna
 * mengoreksi kartu (buildRackPlan(spec, config, overrides)).
 */
export async function planFromBrief(text, { lang = "id", apiUrl = backendUrl(), fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const { config, source } = await loadIntents({ apiUrl, fetchImpl });
  const local = matchIntents(text, config);
  let remote = null;
  if (apiUrl) {
    try {
      remote = await fetchJson(`${apiUrl}/plan`, {
        fetchImpl,
        timeoutMs,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: String(text).slice(0, 600), lang }),
      });
    } catch {
      remote = null;
    }
  }
  const spec = mergeSpecs(local, remote);
  return { spec, plan: buildRackPlan(spec, config), config, ai: !!remote?.ai, source: remote ? "backend" : "local" };
}

/** Kirim pilihan akhir pengguna sebagai bahan belajar. Tidak pernah melempar. */
export async function sendFeedback({ text, spec, plan }, { apiUrl = backendUrl(), fetchImpl = fetch } = {}) {
  if (!apiUrl) return false;
  try {
    await fetchJson(`${apiUrl}/plan/feedback`, {
      fetchImpl,
      timeoutMs: 6000,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: String(text).slice(0, 600),
        detected: (spec?.categories ?? []).map((c) => ({ id: c.id, source: c.source })),
        final: {
          categories: (plan?.categories ?? []).filter((c) => !c.always).map((c) => c.id),
          qty: plan?.items ?? {},
        },
      }),
    });
    return true;
  } catch {
    return false;
  }
}

// ── Admin: antrean usulan kata kunci ────────────────────────────────

export async function fetchSuggestions(token, { apiUrl = backendUrl(), fetchImpl = fetch } = {}) {
  if (!apiUrl) throw new Error("Backend tidak dikonfigurasi (VITE_API_URL kosong).");
  return fetchJson(`${apiUrl}/plan/intents/suggestions`, { fetchImpl, headers: { "X-Admin-Token": token } });
}

export async function decideSuggestion(token, id, action, { apiUrl = backendUrl(), fetchImpl = fetch } = {}) {
  if (!apiUrl) throw new Error("Backend tidak dikonfigurasi (VITE_API_URL kosong).");
  const out = await fetchJson(`${apiUrl}/plan/intents/suggestions/${encodeURIComponent(id)}`, {
    fetchImpl,
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": token },
    body: JSON.stringify({ action }),
  });
  if (action === "approve") clearIntentsCache();
  return out;
}
