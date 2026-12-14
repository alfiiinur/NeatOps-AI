# Kategori kebutuhan rak (`intents.json`)

Teks bebas di landing page (mis. "rak 12U untuk CCTV 16 titik, internet, VLAN MikroTik") dibaca menjadi
**kategori**, lalu tiap kategori dipetakan ke hardware katalog, perangkat ujung, dan VLAN oleh aturan di file ini.
AI hanya memilih id kategori dan angka; AI tidak pernah memilih id hardware.

## Format

```json
{
  "version": 1,
  "rackU": { "pattern": "(\\d{1,2})\\s*u\\b", "default": 12, "min": 4, "max": 48 },
  "categories": [
    {
      "id": "cctv",
      "label": { "id": "CCTV", "en": "CCTV" },
      "desc": "Teks singkat untuk prompt AI.",
      "keywords": ["cctv", "kamera", "ip ?cam"],
      "qty": { "pattern": "(\\d+)\\s*(?:kamera|cam)\\b", "default": 8, "min": 1, "max": 64 },
      "items": { "tplink-vigi-nvr": 1, "cisco-switch-24": "ceil(qty/22)" },
      "endDevices": [{ "type": "cctv", "count": "qty", "vlan": "CCTV" }],
      "vlans": [{ "nama": "CCTV", "vid": 20, "hosts": "qty" }],
      "always": false
    }
  ]
}
```

- `keywords`: fragmen regex, dicocokkan tanpa membedakan huruf besar dan dibatasi tepi kata.
  Contoh: `ap` tidak cocok di "tampilan".
- `qty.pattern`: grup tangkap angka pertama yang terisi dipakai sebagai jumlah, dibatasi `min` dan `max`.
- Rumus di `items`, `endDevices.count`, dan `vlans.hosts` hanya boleh memakai `qty`, angka, `ceil`, `max`,
  `min`, `+ - * /`, dan kurung. Rumus dievaluasi tanpa `eval` (`app/intents/formula.py` dan `formula.js`).
- `items`: id harus ada di `HARDWARE_CATALOG` (dicek tes frontend). Jumlah dari beberapa kategori tidak dijumlah;
  yang dipakai nilai terbesar per perangkat, dan dibatasi 0 sampai 10.
- `always: true`: kategori (daya) otomatis ikut bila ada kebutuhan rak lain.
- VLAN dengan nama yang sama harus memakai `vid` yang sama di semua kategori.
- `endDevices.type`: `cctv`, `ap`, `phone`, `pc`, `printer`, atau `other`.

## Alur belajar

1. `POST /plan`: kata kunci dicek di server. Bila AI tersedia (`ML_AI_*` atau `MODEL_API_KEY`), AI menambah
   kategori untuk kalimat bebas. Maksimal 5 contoh mirip dari `learned.json` ikut sebagai few-shot.
2. Saat pengguna menekan **Buat rak 3D**, frontend mengirim `POST /plan/feedback`. Isinya teks, kategori
   terdeteksi beserta sumbernya, dan pilihan akhir pengguna. Data disimpan ke `learned.json` (maksimal 500 contoh).
3. Frasa 1 sampai 3 kata yang muncul di 3 contoh atau lebih, untuk kategori yang **tidak** tertangkap kata kunci,
   masuk `suggestions.json` dengan status `pending`.
4. Admin membuka `/admin/intents` di frontend dengan `ADMIN_TOKEN`, lalu menyetujui atau menolak usulan.
   Persetujuan menambah kata kunci, menaikkan `version`, dan menyimpan backup `intents.json.bak`.
   Kata kunci tidak pernah berubah otomatis.

`learned.json`, `suggestions.json`, dan `*.bak` adalah data runtime dan diabaikan git.

## Cadangan di frontend

Frontend memakai `GET /plan/intents`. Bila backend mati, frontend memakai salinan
`website/src/lib/rack/intents/fallbackIntents.json`. Setelah `intents.json` berubah (diedit atau usulan disetujui),
samakan salinannya:

```powershell
cd website; npm run sync-intents
```

Tes `website/test/intents.test.js` gagal bila kedua file berbeda.
