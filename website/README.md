# NeatOps AI — Website (Frontend)

Frontend Svelte + Vite untuk NeatOps AI: audit kerapian & keamanan rak server
dan panel elektrikal dari foto.

**Tahap 1: simulasi murni di browser.** Belum ada backend. Hasil analisis
dihasilkan `src/lib/simulator.js` secara deterministik dari tiap foto
(foto yang sama → hasil yang sama), supaya alur UI bisa dipakai dan dinilai
sebelum model AI diintegrasikan.

## Menjalankan

```powershell
cd website
npm install
npm run dev
```

Buka http://localhost:5173/ di browser. Halaman awal adalah landing page; tombol **Mulai** membuka workspace.

## Rute

| URL                        | Isi                                                                 |
| -------------------------- | ------------------------------------------------------------------- |
| `/`                        | Landing page                                                        |
| `/project/<id>`            | Workspace, tab Analisis                                             |
| `/project/<id>/rakit`      | Rakit Rak                                                           |
| `/project/<id>/hardware`   | Hardware                                                            |
| `/project/<id>/config`     | Network Config                                                      |
| `/project/<id>/calculator` | Calculator                                                          |
| `/admin/intents`           | Admin: usulan kata kunci kategori rak (butuh `ADMIN_TOKEN` backend) |

### Teks landing → rak 3D otomatis

Kalimat di form landing yang menyebut kebutuhan rak dibaca menjadi kategori: CCTV, internet, VLAN, MikroTik,
server, dan 14 kategori lain. Contohnya "rak 12U untuk CCTV 16 titik, internet, VLAN MikroTik".
Hasilnya muncul sebagai kartu ringkasan. Di kartu itu pengguna bisa mengatur ukuran rak, menghapus kategori,
dan mengubah jumlah tiap perangkat. Tombol **Buat rak 3D** membuat project Rakit Rak baru berisi rak tersusun,
rencana VLAN, dan perangkat ujung yang tersambung ke port switch, lalu membuka tab 3D.

- Kode ada di `src/lib/rack/intents/`. `match.js` mencocokkan kata kunci, `plan.js` menyusun rencana,
  `planner.js` memanggil backend dengan cadangan offline, `card.js` menangani koreksi di kartu, dan
  `seed.js` membuat project.
- Konfigurasi kategori ada di backend: `infra/knowledge/intents/intents.json` (lihat README di folder itu).
  Salinan cadangannya `fallbackIntents.json`. Samakan dengan `npm run sync-intents`.
- Tanpa backend, kata kunci lokal tetap jalan. Dengan backend dan AI, kalimat bebas juga dikenali, dan
  pilihan pengguna dikirim sebagai bahan belajar.
- Teks dengan foto terlampir, atau tanpa kebutuhan rak, tetap memakai alur Analisis.

Project disimpan di localStorage, jadi link `/project/<id>` hanya terbuka di browser yang membuatnya; selain itu tampil "Project tidak ditemukan".

Routing memakai History API. Dev server Vite sudah mengarahkan semua path ke `index.html`. Di production, hosting harus meneruskan semua path ke `index.html` (SPA fallback), misalnya `/* /index.html 200` di Netlify (`public/_redirects`) atau `try_files $uri /index.html;` di Nginx.

Perintah lain:

```powershell
npm run build    # bundel produksi ke dist/
npm run preview  # sajikan hasil build
npm test         # uji unit (node:test)
npm run sync-intents  # salin infra/knowledge/intents/intents.json ke cadangan frontend
```

## Alur pakai

1. Masukkan foto: upload, ambil dari kamera, seret-atau-klik, atau pakai
   2 foto contoh prosedural (rak server / panel listrik).
2. Tekan **Analisis foto ini** → progres simulasi berjalan ±2,5 detik.
3. Baca hasil di 4 tab:
   - **Ringkasan** — vonis Aman / Perlu Perhatian / Berbahaya + skor 0–100
     - skor 6 kategori (Kabel, Daya, Ventilasi, Grounding, Label, Struktur).
   - **Temuan** — breakdown bernomor; arahkan/klik untuk menandai lokasinya
     di foto, klik lagi untuk langkah perbaikan + acuan standar.
   - **Visual rapi** — geser pembanding sebelum/sesudah (simulasi overlay
     rute kabel), denah rak ideal 12U, dan rencana perapian.
   - **Saran** — daftar prioritas + tombol unduh laporan Markdown.
4. Riwayat tersimpan otomatis di `localStorage` (maks 12). Klik kartu
   riwayat untuk membuka ulang hasilnya.

## Struktur

```text
website/
├── index.html
├── src/
│   ├── main.js            # titik masuk
│   ├── app.css            # tema (satu file gaya global)
│   ├── App.svelte         # orkestrasi state + tata letak
│   └── lib/
│       ├── simulator.js   # MESIN SIMULASI (kontrak output = kontrak API tahap 2)
│       ├── photos.js      # baca/perkecil foto + gambar contoh prosedural
│       ├── history.js     # baca/tulis riwayat localStorage (aman gagal)
│       ├── report.js      # bangun + unduh laporan Markdown
│       ├── PhotoInput.svelte
│       ├── CameraModal.svelte
│       ├── Results.svelte
│       └── HistoryBar.svelte
└── test/
    └── history.test.js    # uji riwayat, termasuk gagal-tulis (kuota penuh)
```

## Kontrak untuk backend (tahap 2)

`analyzePhoto(key, photoName)` mengembalikan bentuk yang nantinya dipenuhi
endpoint API, mis. `POST /api/analyze` → `{ score, status, categories,
findings, advice, tidy, meta }`. Saat backend siap, `App.svelte` cukup
mengganti pemanggilan `analyzePhoto` dengan `fetch`, tanpa mengubah
komponen hasil.
