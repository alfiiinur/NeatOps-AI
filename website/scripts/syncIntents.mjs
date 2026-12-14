// Salin konfigurasi kategori backend (infra/knowledge/intents/intents.json) ke cadangan frontend.
// Jalankan setelah admin menyetujui kata kunci baru: `npm run sync-intents`.
import { copyFileSync } from "node:fs";

const src = new URL("../../infra/knowledge/intents/intents.json", import.meta.url);
const dst = new URL("../src/lib/rack/intents/fallbackIntents.json", import.meta.url);
copyFileSync(src, dst);
console.log("fallbackIntents.json diperbarui dari infra/knowledge/intents/intents.json");
