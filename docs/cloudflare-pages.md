# Persiapan deploy Co-Dash ke Cloudflare Pages

Catatan ini persiapan saja. Belum ada deploy, DNS, atau perubahan
akun yang dilakukan dari repo ini.

## Pengaturan build

- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: kosong, repo ini akarnya.
- `public/_redirects` berisi fallback SPA `/* /index.html 200`
  supaya alamat bersih seperti `/settings` tetap membuka aplikasi
  saat refresh atau dibuka langsung. Aset statis dan musik yang
  memang ada di output tetap dilayani sebagai file.
- `public/_routes.json` membatasi Pages Function hanya ke `/api/*`.
- Proxy chat produksi: `functions/api/chat.js` di alamat `/api/chat`.

## Environment variable yang dipasang di Cloudflare Pages

Nama saja, nilai dipasang manual di dashboard Cloudflare dan tidak
pernah ditulis ke repo.

Publik untuk klien, ikut bundle dan memang dirancang begitu:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID`
- `VITE_WEATHER_API_URL`
- `VITE_GEO_API_URL`

Rahasia server, hanya dibaca Pages Function:

- `NVIDIA_API_KEY`

Jangan pasang `VITE_NVIDIA_API_KEY` di Cloudflare. Awalan `VITE_`
berarti nilainya ikut masuk bundle klien. Nama lama itu hanya masih
diterima proxy dev lokal di `vite.config.js` supaya `.env` lokal
yang sudah ada tetap jalan. Di lokal, nama yang dianjurkan juga
`NVIDIA_API_KEY`.

## Jalur lama Netlify

`netlify/functions/chat-proxy.js` dan `netlify.toml` sengaja belum
dihapus. Keduanya jalur lama yang pensiun sesudah deploy Cloudflare
terbukti: alamat bersih, refresh tiap menu, chat lewat `/api/chat`,
dan domain kustom semuanya jalan. Sesudah terbukti, hapus keduanya
di commit terpisah.

## Urutan deploy nanti, sesudah disetujui

1. Commit dan push perubahan routing ini.
2. Buat atau hubungkan project Cloudflare Pages ke repo, isi
   pengaturan build dan environment variable di atas.
3. Deploy pratinjau, uji alamat bersih, refresh, hash lama, chat,
   login Google, dan cuaca di alamat pratinjau.
4. Tambahkan domain kustom `productivity.iamdane.me` di Cloudflare
   Pages dan pindahkan DNS-nya dari Netlify.
5. Daftarkan domain baru itu sebagai authorized domain Firebase
   Authentication bila belum ada.
6. Sesudah terbukti, pensiunkan Netlify dan hapus jalur lamanya.
