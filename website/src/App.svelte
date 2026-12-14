<script>
  import { onMount, untrack } from "svelte";
  import Navbar from "./lib/shared/Navbar.svelte";
  import Landing from "./lib/landing/Landing.svelte";
  import NotFound from "./lib/shared/NotFound.svelte";
  import AdminIntents from "./lib/admin/AdminIntents.svelte";
  import { currentRoute, navigate, initRouter } from "./lib/core/router.svelte.js";
  import { buildPath } from "./lib/core/router.js";
  import PhotoInput from "./lib/audit/PhotoInput.svelte";
  import Results from "./lib/audit/Results.svelte";
  import Chat from "./lib/audit/Chat.svelte";
  import Connectors from "./lib/audit/Connectors.svelte";
  import HistoryBar from "./lib/audit/HistoryBar.svelte";
  import CameraModal from "./lib/audit/CameraModal.svelte";
  import Hardware from "./lib/hardware/Hardware.svelte";
  import NetworkConfig from "./lib/network/NetworkConfig.svelte";
  import RackBuilder from "./lib/rack/RackBuilder.svelte";
  import Calculators from "./lib/calculator/Calculators.svelte";
  import VlanPlanner from "./lib/network/vlan/VlanPlanner.svelte";
  import { analyzePhoto, rebuildWithHardware, ANALYSIS_STEPS } from "./lib/audit/simulator.js";
  import { updateHardwareBox, addHardware, removeHardware } from "./lib/audit/manualEdit.js";
  import { analyzeWithBackend, backendUrl } from "./lib/audit/backend.js";
  import { fileToDataUrl, makeSamples, makeThumb } from "./lib/core/photos.js";
  import { loadHistory, saveHistoryEntry, clearHistory } from "./lib/audit/history.js";
  import SettingsModal from "./lib/shared/SettingsModal.svelte";
  import ShareModal from "./lib/shared/ShareModal.svelte";
  import { loadSettings, saveSettings, DEFAULT_SETTINGS } from "./lib/core/settings.js";
  import ProjectBar from "./lib/shared/ProjectBar.svelte";
  import { loadPrefs, prefs } from "./lib/core/prefs.svelte.js";
  import { startDomI18n, retranslateAll } from "./lib/core/domI18n.js";
  import { t } from "./lib/core/i18n.svelte.js";
  import { loadProjects, saveProjects, newProject, autoProjectName, validateProjectName } from "./lib/shared/projects.js";
  import { loadRackProjects, saveRackProjects } from "./lib/rack/rackProjects.js";
  import { seedRackProject } from "./lib/rack/intents/seed.js";

  // Halaman diturunkan dari URL: / (landing), /project/<id>[/<tab>], selain itu not found.
  const route = $derived(currentRoute());
  const page = $derived(route.view === "project" ? route.page : "home"); // "home" | "hardware" | "config" | "rakit" | "calculator"
  let ready = $state(false); // project dari localStorage sudah dimuat
  const notFound = $derived(
    route.view === "notfound" || (route.view === "project" && ready && !projects.some((p) => p.id === route.projectId)),
  );
  const hasProjects = $derived(ready && projects.some((p) => p.photo || p.result || p.brief));

  let photo = $state(null); // { name, dataUrl }
  let analyzing = $state(false);
  let stepIdx = $state(0);
  let progress = $state(0);
  let result = $state(null);
  // Foto yang tidak terdeteksi sebagai rak/perangkat jaringan: tidak ada skor, hanya penjelasan.
  let noRack = $state(null);
  let tab = $state("ringkasan");
  let highlight = $state(null);
  // Kotak hardware di foto: nomor "H1", "H2", ... dipakai juga oleh kartu & panah.
  // Mode simulasi: tidak ada kotak di atas foto asli (hasilnya contoh, bukan deteksi).
  const isSim = $derived(result?.meta?.deteksi === "simulasi");
  const hwBoxes = $derived(
    isSim ? [] : (result?.hardware ?? []).map((h, i) => ({ nomor: "H" + (i + 1), tingkat: "hw", bbox: h.bbox, id: h.id })),
  );
  // Hanya temuan yang punya lokasi di foto yang digambar.
  const findingBoxes = $derived(isSim ? [] : (result?.findings ?? []).filter((f) => f.bbox));
  // Sorot silang: temuan ↔ hardware lewat finding.unit_ids. `related` = nomor kotak lain yang ikut menyala.
  const activeHighlight = $derived.by(() => {
    if (!highlight || !result) return highlight;
    const hw = result.hardware ?? [];
    if (typeof highlight.nomor === "string") {
      const id = hw[Number(highlight.nomor.slice(1)) - 1]?.id;
      const related = id
        ? (result.findings ?? []).filter((f) => f.bbox && f.unit_ids?.includes(id)).map((f) => f.nomor)
        : [];
      return { ...highlight, related };
    }
    const f = (result.findings ?? []).find((x) => x.nomor === highlight.nomor);
    const related = (f?.unit_ids ?? [])
      .map((id) => hw.findIndex((h) => h.id === id))
      .filter((i) => i >= 0)
      .map((i) => "H" + (i + 1));
    return { ...highlight, related };
  });
  const activeBoxes = $derived.by(() => {
    const base = tab === "hardware" ? hwBoxes : findingBoxes;
    const rel = activeHighlight?.related ?? [];
    if (!rel.length) return base;
    const extra = (tab === "hardware" ? findingBoxes : hwBoxes).filter((b) => rel.includes(b.nomor));
    return [...base, ...extra];
  });
  let history = $state([]);
  let storageWarning = $state("");
  let showCamera = $state(false);
  let showSettings = $state(false);
  let showShare = $state(false);
  let settings = $state({ ...DEFAULT_SETTINGS });
  const _initialProjects = [newProject("Project 1")];
  let projects = $state(_initialProjects);
  let currentProjectId = $state(_initialProjects[0].id);
  let samples = $state(null);
  let runToken = 0;

  // Bahasa Inggris untuk halaman yang teksnya masih ditulis Indonesia (Rakit Rak, Hardware, Config, Kalkulator).
  $effect(() => {
    prefs.lang;
    untrack(retranslateAll);
  });

  onMount(() => {
    const stopRouter = initRouter();
    const stopI18n = startDomI18n();
    loadPrefs(localStorage);
    history = loadHistory(localStorage).items;
    settings = loadSettings(localStorage);
    const loaded = loadProjects(localStorage);
    projects = loaded.items;
    currentProjectId = loaded.currentId;
    const active = currentProject();
    photo = active.photo;
    result = active.result;
    ready = true;
    return () => {
      stopRouter();
      stopI18n();
    };
  });

  // URL → project aktif (refresh, back/forward, link langsung).
  $effect(() => {
    if (!ready || route.view !== "project") return;
    const id = route.projectId;
    untrack(() => {
      if (id === currentProjectId) return;
      const p = projects.find((x) => x.id === id);
      if (!p) return;
      if (analyzing) {
        runToken++; // batalkan analisis project sebelumnya
        analyzing = false;
      }
      currentProjectId = id;
      photo = p.photo;
      result = p.result;
      tab = "ringkasan";
      highlight = null; noRack = null;
      persistProjects();
    });
  });

  // Koreksi manual kotak hardware: hardware diperbarui, lalu temuan/denah/rute dihitung ulang.
  // Project tersimpan otomatis lewat $effect yang menyinkronkan `result` ke localStorage.
  function applyHardware(next) {
    if (!result) return;
    result = rebuildWithHardware(result, next);
    highlight = null; noRack = null;
  }
  function editBox(id, bbox) {
    applyHardware(updateHardwareBox(result.hardware ?? [], id, bbox, result.meta?.rack));
  }
  function addBox(bbox) {
    applyHardware(addHardware(result.hardware ?? [], bbox, result.meta?.rack));
  }
  function removeBox(id) {
    applyHardware(removeHardware(result.hardware ?? [], id));
  }

  function startFromLanding() {
    persistProjects();
    navigate(buildPath(currentProjectId));
  }

  // Kartu ringkasan landing → project Rakit Rak baru (rak, VLAN, perangkat ujung) lalu buka tab 3D.
  function buildRackFromLanding(plan, { text = "" } = {}) {
    const loaded = loadRackProjects(localStorage);
    const name = validateProjectName(loaded.items, null, `Rak ${plan.rackU}U · ${autoProjectName(loaded.items)}`).ok
      ? `Rak ${plan.rackU}U · ${autoProjectName(loaded.items)}`
      : autoProjectName(loaded.items);
    const { project, warnings } = seedRackProject(plan, { name });
    const r = saveRackProjects(localStorage, [...loaded.items, project], project.id);
    if (!r.ok) storageWarning = t("app.warnProject");
    else if (warnings.length) storageWarning = warnings.join(" ");
    // Catatan tujuan juga disimpan di project Analisis aktif (sebagai konteks).
    const cur = currentProject();
    if (text && !cur.brief) {
      projects = projects.map((p) => (p.id === cur.id ? { ...p, brief: text, updatedAt: new Date().toISOString() } : p));
    }
    persistProjects();
    navigate(buildPath(currentProjectId, "rakit"));
  }

  function exploreFromLanding(page = "hardware") {
    persistProjects();
    navigate(buildPath(currentProjectId, page));
  }

  // Form di landing: foto + tujuan jadi isi awal project (project aktif dipakai bila masih kosong).
  async function submitFromLanding({ file, brief }) {
    let ph = null;
    if (file) {
      try {
        ph = { name: file.name || "foto-rak.jpg", dataUrl: await fileToDataUrl(file) };
      } catch {
        storageWarning = t("app.warnProject");
      }
    }
    const cur = currentProject();
    const reuse = !cur.photo && !cur.result && !cur.brief;
    const target = reuse ? cur : newProject(autoProjectName(projects));
    const now = new Date().toISOString();
    const filled = { ...target, photo: ph, brief, updatedAt: now };
    projects = reuse ? projects.map((p) => (p.id === target.id ? filled : p)) : [...projects, filled];
    currentProjectId = filled.id;
    photo = ph;
    resetAnalysis();
    persistProjects();
    navigate(buildPath(filled.id));
  }

  // Tulis balik foto & hasil sesi ke project aktif + persist otomatis.
  $effect(() => {
    const i = projects.findIndex((x) => x.id === currentProjectId);
    if (i < 0) return;
    const p = projects[i];
    if (p.photo === photo && p.result === result) return;
    projects = projects.map((x, k) => (k === i ? { ...x, photo, result, updatedAt: new Date().toISOString() } : x));
    persistProjects();
  });

  function currentProject() {
    return projects.find((p) => p.id === currentProjectId) ?? projects[0];
  }

  function persistProjects() {
    const r = saveProjects(localStorage, projects, currentProjectId);
    if (!r.ok) {
      storageWarning = t("app.warnProject");
    }
  }

  function resetAnalysis() {
    result = null;
    tab = "ringkasan";
    highlight = null; noRack = null;
  }

  function selectProject(id) {
    if (analyzing || id === currentProjectId) return;
    if (!projects.some((x) => x.id === id)) return;
    navigate(buildPath(id)); // state project dimuat oleh $effect URL → project
  }

  function createProject() {
    if (analyzing) return;
    const p = newProject(autoProjectName(projects));
    projects = [...projects, p];
    currentProjectId = p.id;
    photo = null;
    resetAnalysis();
    persistProjects();
    navigate(buildPath(p.id));
  }

  function renameProject(id, name) {
    const v = validateProjectName(projects, id, name);
    if (!v.ok) return;
    const now = new Date().toISOString();
    projects = projects.map((p) => (p.id === id ? { ...p, name: v.name, updatedAt: now } : p));
    persistProjects();
  }

  function deleteProject(id) {
    if (analyzing || projects.length <= 1) return;
    const i = projects.findIndex((p) => p.id === id);
    if (i < 0) return;
    const next = projects.filter((p) => p.id !== id);
    projects = next;
    if (id === currentProjectId) {
      const fallback = next[Math.min(i, next.length - 1)];
      currentProjectId = fallback.id;
      photo = fallback.photo;
      result = fallback.result;
      tab = "ringkasan";
      highlight = null; noRack = null;
      navigate(buildPath(fallback.id), { replace: true });
    }
    persistProjects();
  }

  async function pickFile(file) {
    if (!file || analyzing) return;
    photo = { name: file.name || "foto-rak.jpg", dataUrl: await fileToDataUrl(file) };
    resetAnalysis();
  }

  function useSample(i) {
    if (analyzing) return;
    samples ??= makeSamples();
    const s = samples[i];
    photo = { name: s.name, dataUrl: s.dataUrl };
    resetAnalysis();
  }

  function captureFromCamera(dataUrl) {
    showCamera = false;
    photo = {
      name: `foto-kamera-${new Date().toISOString().slice(11, 19).replaceAll(":", "")}.jpg`,
      dataUrl,
    };
    resetAnalysis();
  }

  function clearPhoto() {
    if (analyzing) return;
    photo = null;
    resetAnalysis();
  }

  async function runAnalysis() {
    if (!photo || analyzing) return;
    analyzing = true;
    resetAnalysis();
    const token = ++runToken;
    const totalMs = 2400;
    const per = totalMs / ANALYSIS_STEPS.length;

    // Backend deteksi (opsional, VITE_API_URL). Jalan paralel dengan animasi langkah; kegagalan → simulasi.
    const apiUrl = backendUrl();
    const backendCall = apiUrl
      ? analyzeWithBackend(photo, { apiUrl }).then(
          (data) => ({ data }),
          (error) => ({ error }),
        )
      : null;

    for (let i = 0; i < ANALYSIS_STEPS.length; i++) {
      if (token !== runToken) return;
      stepIdx = i;
      progress = i / ANALYSIS_STEPS.length;
      await new Promise((r) => setTimeout(r, per));
    }
    if (token !== runToken) return;

    // Analisis nyata bisa lebih lama dari animasi: tahan di langkah terakhir sampai backend menjawab.
    let backend = null;
    let backendWarning = "";
    if (backendCall) {
      progress = 0.95;
      const outcome = await backendCall;
      if (token !== runToken) return;
      if (outcome.error) backendWarning = t("app.warnBackend", { reason: outcome.error.message });
      else backend = outcome.data;
    }
    progress = 1;

    // Backend menjawab tetapi tidak menemukan rak: jangan beri skor (foto orang/ruangan jangan "Aman 98").
    if (backend && (backend.rack_detected === false || backend.hardware.length === 0)) {
      noRack = { photoName: photo.name };
      storageWarning = "";
      analyzing = false;
      return;
    }

    const key = `${photo.name}::${photo.dataUrl.length}::${photo.dataUrl.slice(-2048)}`;
    result = analyzePhoto(key, photo.name, backend);
    storageWarning = backendWarning;
    analyzing = false;

    // Simpan ke riwayat (browser). Gagal tulis → tampilkan peringatan.
    try {
      const thumb = await makeThumb(photo.dataUrl);
      const entry = {
        id: `${Date.now()}`,
        ts: result.meta.analyzedAt,
        name: photo.name,
        projectId: currentProjectId,
        projectName: currentProject().name,
        thumb,
        score: result.score,
        statusKey: result.status.key,
        photo,
        result,
      };
      const saved = saveHistoryEntry(localStorage, entry);
      history = saved.items;
      storageWarning = saved.ok ? backendWarning : t("app.warnHistory");
    } catch {
      storageWarning = t("app.warnHistoryNA");
    }
  }

  function openHistory(h) {
    if (analyzing || !h.photo || !h.result) return;
    if (h.projectId && h.projectId !== currentProjectId && projects.some((p) => p.id === h.projectId)) {
      currentProjectId = h.projectId;
      persistProjects();
      navigate(buildPath(h.projectId));
    }
    photo = h.photo;
    result = h.result;
    tab = "ringkasan";
    highlight = null; noRack = null;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function clearAllHistory() {
    const r = clearHistory(localStorage);
    if (r.ok) history = [];
    else storageWarning = t("app.warnClear");
  }
</script>

{#if route.view === "landing"}
  <Landing
    {hasProjects}
    onStart={startFromLanding}
    onSubmit={submitFromLanding}
    onExplore={exploreFromLanding}
    onBuildRack={buildRackFromLanding}
  />
{:else if route.view === "admin"}
  <AdminIntents onBack={() => navigate("/")} />
{:else if notFound}
  <NotFound onBack={() => navigate("/")} />
{:else if route.view === "project" && ready}
<Navbar
  {page}
  onNav={(p) => navigate(buildPath(currentProjectId, p))}
  onHome={() => navigate("/")}
  onSettings={() => (showSettings = true)}
/>

{#if page === "home"}
  <main class="shell">
    {#if storageWarning}
      <div class="warn-banner" role="alert">
        {storageWarning}
        <button class="btn-small btn-ghost" style="margin-left:10px" onclick={() => (storageWarning = "")}>
          {t("app.close")}
        </button>
      </div>
    {/if}

    <ProjectBar
      {projects}
      currentId={currentProjectId}
      {analyzing}
      onSelect={selectProject}
      onCreate={createProject}
      onRename={renameProject}
      onDelete={deleteProject}
      onShare={() => (showShare = true)}
    />

    {#if currentProject().brief}
      <div class="panel brief-note">
        <b>{t("app.briefLabel")}:</b>
        {currentProject().brief}
      </div>
    {/if}

    <div class="workspace">
      <Chat
        {photo}
        {result}
        {analyzing}
        onAnalyze={runAnalysis}
        onTab={(t) => (tab = t)}
        onHighlight={(f) => (highlight = f)}
      />
      <PhotoInput
        {photo}
        {analyzing}
        {stepIdx}
        {progress}
        boxes={activeBoxes}
        highlight={activeHighlight}
        editable={!!result && !isSim && !analyzing && tab === "hardware"}
        onEditBox={editBox}
        onAddBox={addBox}
        onRemoveBox={removeBox}
        onPick={pickFile}
        onCamera={() => (showCamera = true)}
        onSample={useSample}
        onAnalyze={runAnalysis}
        onClear={clearPhoto}
      />
      <Results
        {photo}
        {result}
        {noRack}
        {tab}
        onTab={(t) => (tab = t)}
        onHighlight={(f) => (highlight = f)}
        onDownload={() => (showShare = true)}
      />
      <Connectors
        active={!!result && (tab === "temuan" || tab === "hardware")}
        items={activeBoxes}
        highlight={activeHighlight}
      />
    </div>

    <HistoryBar items={history} onOpen={openHistory} onClear={clearAllHistory} />

    <div class="footer-note">
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html t("app.footer")}
    </div>
  </main>
{:else if page === "hardware"}
  <Hardware />
{:else if page === "rakit"}
  <RackBuilder />
{:else if page === "config"}
  <NetworkConfig />
{:else if page === "vlan"}
  <VlanPlanner />
{:else if page === "calculator"}
  <Calculators />
{/if}
{/if}

{#if showSettings}
  <SettingsModal
    {settings}
    onSave={(next) => {
      settings = next;
      saveSettings(localStorage, next);
      showSettings = false;
    }}
    onClose={() => (showSettings = false)}
  />
{/if}

{#if showShare}
  <ShareModal
    {photo}
    {result}
    {settings}
    projectName={currentProject().name}
    onOpenSettings={() => {
      showShare = false;
      showSettings = true;
    }}
    onClose={() => (showShare = false)}
  />
{/if}

{#if showCamera}
  <CameraModal onCapture={captureFromCamera} onClose={() => (showCamera = false)} />
{/if}
