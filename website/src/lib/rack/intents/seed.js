// Rencana rak (buildRackPlan) → project Rakit Rak siap tampil di 3D:
// rak tersusun (planRacks), rencana VLAN, dan perangkat ujung (CCTV, AP, …) tersambung ke port switch.

import { planRacks } from "../rackMulti.js";
import { newRackProject } from "../rackProjects.js";
import {
  sanitizeNetwork,
  newVlanUid,
  DEFAULT_BLOCK,
  DEFAULT_GROWTH,
} from "../../network/vlan/vlanPlan.js";
import {
  bulkEndDevices,
  endDeviceCables,
  accessGroupOf,
  poeBudgetOf,
  typeOf,
} from "../cabling/endDevices.js";
import {
  autoDataCables,
  dataPortsOf,
  usedPorts,
  portRef,
} from "../cabling/manualCabling.js";
import { profileOf } from "../rackCabling.js";

/** Port akses yang masih bebas di satu switch. */
function freePorts(slots, manual, ends, key) {
  const s = slots.find((x) => x.key === key);
  const used = usedPorts([...manual, ...endDeviceCables(ends)]);
  return dataPortsOf(s).filter(
    (p) => p.group === accessGroupOf(s) && !used.has(portRef(key, p.id)),
  ).length;
}

/**
 * @param {ReturnType<import("./plan.js").buildRackPlan>} plan
 * @param {{ name?: string }} [opts]
 * @returns {{ project: object, warnings: string[] }}
 */
export function seedRackProject(plan, { name = "Rak dari landing" } = {}) {
  const warnings = [];
  const items = Object.entries(plan.items ?? {})
    .filter(([, q]) => q > 0)
    .map(([hwId, qty]) => ({ hwId, qty }));
  const { racks: planned, notes } = planRacks(plan.rackU, items);
  // Ilustrasi diambil dari katalog saat render (sama seperti stripIlu di RackBuilder).
  let racks = planned.map((r) => ({
    ...r,
    slots: r.slots.map(({ ilustrasi, ...s }) => s),
  }));

  const vlans = (plan.vlans ?? []).map((v) => ({
    uid: newVlanUid(),
    vid: v.vid,
    nama: v.nama,
    hosts: v.hosts,
    growthPct: DEFAULT_GROWTH,
  }));
  const vidOf = new Map(vlans.map((v) => [v.nama, v.vid]));
  const network = sanitizeNetwork({ block: DEFAULT_BLOCK, vlans, ports: {} });

  // Perangkat ujung: switch ber-PoE didahulukan untuk perangkat PoE (CCTV/AP/IP phone).
  racks = racks.map((r) => ({
    ...r,
    dataCabling: "auto",
    manualCables: [],
    endDevices: [],
  }));
  for (const g of plan.endDevices ?? []) {
    const t = typeOf(g.type);
    let left = g.count;
    for (const r of racks) {
      if (left <= 0) break;
      const switches = r.slots
        .filter((s) => !s.auto && profileOf(s).role === "switch")
        .sort((a, b) => (t.poe ? poeBudgetOf(b) - poeBudgetOf(a) : 0));
      if (!switches.length) continue;
      // Kabel data otomatis disalin sebagai dasar mode manual; patch panel dikosongkan untuk perangkat ujung.
      const manual =
        r.dataCabling === "manual"
          ? r.manualCables
          : autoDataCables(r.slots).filter(
              (c) => !/^Patch panel/.test(c.fungsi ?? ""),
            );
      let ends = r.endDevices;
      for (const sw of switches) {
        if (left <= 0) break;
        const n = Math.min(left, freePorts(r.slots, manual, ends, sw.key));
        if (n <= 0) continue;
        const res = bulkEndDevices(r.slots, manual, ends, {
          type: g.type,
          grup: g.vlan ? `${t.label} ${g.vlan}` : t.label,
          count: n,
          via: "direct",
          swKey: sw.key,
          swFrom: "",
          vlan: vidOf.get(g.vlan) ?? null,
          poe: t.poe,
          watt: t.watt,
          distM: 30,
        });
        if (!res.ok) continue;
        ends = [...ends, ...res.devices];
        left -= res.devices.length;
      }
      if (ends.length !== r.endDevices.length)
        Object.assign(r, {
          dataCabling: "manual",
          manualCables: manual,
          endDevices: ends,
        });
    }
    if (left > 0)
      warnings.push(
        `${left} ${t.label} belum tersambung: port switch tidak cukup. Tambah switch di Rakit Rak.`,
      );
  }

  const project = {
    ...newRackProject(name),
    step: 3,
    rackName: name,
    rackU: plan.rackU,
    selectedQty: { ...plan.items },
    racks,
    activeRack: 0,
    network,
    // Sekali pakai: RackBuilder membuka tab 3D lalu menghapus penanda ini.
    openTab: "3d",
  };
  return {
    project,
    warnings: [...warnings, ...notes.filter((n) => typeof n === "string")],
  };
}

/** Penanda tab sekali pakai: kembalikan tab awal dan project tanpa penanda. */
export function takeOpenTab(project) {
  const tab = project?.openTab === "3d" ? "3d" : "susunan";
  if (!project || !("openTab" in project)) return { tab, project };
  const { openTab, ...rest } = project;
  return { tab, project: rest };
}
