<!-- Admin: antrean usulan kata kunci kategori rak (dari input pengguna landing). Disetujui → masuk intents.json backend. -->
<script>
  import { onMount } from "svelte";
  import { fetchSuggestions, decideSuggestion } from "../rack/intents/planner.js";
  import { backendUrl } from "../audit/backend.js";

  let { onBack = () => {} } = $props();

  const TOKEN_KEY = "neatops-admin-token";
  let token = $state("");
  let version = $state(null);
  let items = $state([]);
  let filter = $state("pending");
  let loading = $state(false);
  let msg = $state("");
  let err = $state("");
  const hasBackend = !!backendUrl();
  const shown = $derived(items.filter((s) => filter === "all" || s.status === filter));
  const counts = $derived(items.reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {}));

  async function load() {
    err = "";
    msg = "";
    if (!token) return (err = "Isi token admin dulu.");
    loading = true;
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
      const data = await fetchSuggestions(token);
      version = data.version;
      items = data.suggestions ?? [];
    } catch (e) {
      items = [];
      err = e?.status === 403 ? "Token salah, atau ADMIN_TOKEN belum diisi di .env backend." : `Gagal memuat: ${e?.message ?? e}`;
    } finally {
      loading = false;
    }
  }

  async function decide(s, action) {
    err = "";
    try {
      const r = await decideSuggestion(token, s.id, action);
      version = r.version;
      items = items.map((x) => (x.id === s.id ? r.suggestion : x));
      msg =
        action === "approve"
          ? `"${s.phrase}" ditambahkan sebagai kata kunci ${s.category}. Konfigurasi versi ${r.version}.`
          : `"${s.phrase}" ditolak.`;
    } catch (e) {
      err = `Gagal: ${e?.message ?? e}`;
    }
  }

  onMount(() => {
    try {
      token = sessionStorage.getItem(TOKEN_KEY) ?? "";
    } catch {
      token = "";
    }
    if (token && hasBackend) load();
  });
</script>

<main class="adm">
  <header class="adm-head">
    <div>
      <h1>Usulan kata kunci</h1>
      <p>Frasa dari input pengguna yang berulang (min. 3 contoh) untuk kategori yang tidak tertangkap kata kunci. Setujui supaya kalimat serupa langsung dikenali tanpa AI.</p>
    </div>
    <button class="btn-small btn-ghost" onclick={onBack}>← Beranda</button>
  </header>

  {#if !hasBackend}
    <p class="adm-err" role="alert">Backend tidak dikonfigurasi (VITE_API_URL kosong).</p>
  {:else}
    <form class="adm-token" onsubmit={(e) => (e.preventDefault(), load())}>
      <label for="adm-token">Token admin</label>
      <input id="adm-token" type="password" bind:value={token} autocomplete="off" placeholder="ADMIN_TOKEN" />
      <button class="btn" type="submit" disabled={loading}>{loading ? "Memuat…" : "Muat"}</button>
      {#if version != null}<span class="adm-ver">Konfigurasi v{version}</span>{/if}
    </form>

    {#if err}<p class="adm-err" role="alert">{err}</p>{/if}
    {#if msg}<p class="adm-ok" role="status">{msg}</p>{/if}

    {#if version != null}
      <div class="adm-tabs" role="tablist">
        {#each [["pending", "Menunggu"], ["approved", "Disetujui"], ["rejected", "Ditolak"], ["all", "Semua"]] as [id, label]}
          <button role="tab" aria-selected={filter === id} class:on={filter === id} onclick={() => (filter = id)}>
            {label}{#if id !== "all"} · {counts[id] ?? 0}{/if}
          </button>
        {/each}
      </div>

      {#if !shown.length}
        <p class="adm-none">Belum ada usulan di sini.</p>
      {:else}
        <ul class="adm-list">
          {#each shown as s (s.id)}
            <li>
              <div class="adm-main">
                <b>"{s.phrase}"</b> → <span class="adm-cat">{s.category}</span>
                <small>{s.count ?? 0} contoh · {s.status}</small>
                {#if s.examples?.length}
                  <ul class="adm-ex">
                    {#each s.examples as ex}<li>{ex}</li>{/each}
                  </ul>
                {/if}
              </div>
              {#if s.status === "pending"}
                <div class="adm-act">
                  <button class="btn btn-primary" onclick={() => decide(s, "approve")}>Setujui</button>
                  <button class="btn btn-ghost" onclick={() => decide(s, "reject")}>Tolak</button>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/if}
</main>

<style>
  .adm { max-width: 900px; margin: 0 auto; padding: 32px 20px 60px; }
  .adm-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; margin-bottom: 20px; }
  .adm-head h1 { margin: 0 0 6px; font-size: 26px; }
  .adm-head p { margin: 0; color: var(--muted); font-size: 14px; line-height: 1.55; max-width: 620px; }
  .adm-token { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
  .adm-token label { font-size: 13px; font-weight: 600; color: var(--muted); }
  .adm-token input { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--input-bg); color: var(--text); min-width: 240px; }
  :global(.adm .btn-primary) { width: auto; }
  .adm-ver { font-family: var(--mono); font-size: 12px; color: var(--amber); }
  .adm-err { color: var(--bad); font-weight: 600; font-size: 13.5px; }
  .adm-ok { color: var(--ok); font-weight: 600; font-size: 13.5px; }
  .adm-tabs { display: flex; gap: 6px; margin: 8px 0 14px; flex-wrap: wrap; }
  .adm-tabs button { border-radius: 999px; font-size: 13px; padding: 6px 12px; }
  .adm-tabs button.on { border-color: var(--amber); color: var(--amber); font-weight: 700; }
  .adm-none { color: var(--muted); font-size: 14px; }
  .adm-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
  .adm-list > li { display: flex; justify-content: space-between; gap: 14px; align-items: flex-start; padding: 14px 16px; border-radius: 12px; border: 1px solid var(--line-soft); background: var(--panel); }
  .adm-main { min-width: 0; font-size: 14px; }
  .adm-cat { font-family: var(--mono); color: var(--amber); }
  .adm-main small { display: block; margin-top: 2px; color: var(--faint); font-size: 12px; }
  .adm-ex { margin: 8px 0 0; padding-left: 18px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
  .adm-act { display: flex; gap: 8px; flex: none; }
</style>
