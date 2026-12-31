# Deploy Co-Dash ke Cloudflare Pages

Co-Dash live di `productivity.iamdane.me` lewat project Cloudflare
Pages `co-dash`, terhubung ke repo ini branch `main`. Push ke `main`
men-deploy otomatis, jadi perubahan lokal baru live sesudah commit
dan push disetujui.

## Pengaturan build

- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: kosong, repo ini akarnya.
- `public/_redirects` berisi fallback SPA `/* /index.html 200`
  supaya alamat bersih seperti `/settings` tetap membuka aplikasi
  saat refresh atau dibuka langsung. Aset statis yang memang ada
  di output tetap dilayani sebagai file.
- Tidak ada Pages Function dan tidak ada rahasia server. Aplikasi
  ini murni klien plus Firebase.

## Environment variable di Cloudflare Pages

Nama saja, nilai dipasang manual di dashboard Cloudflare dan tidak
pernah ditulis ke repo. Semuanya publik untuk klien, ikut bundle
dan memang dirancang begitu:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID`

`vite.config.js` membatasi env yang boleh masuk klien hanya ke
awalan Firebase di atas, supaya kunci lama apa pun
yang masih ada di `.env` lokal tidak ikut terlayani ke browser dev.

## Catatan pensiun

Fitur Asisten AI, streak, dan lokasi beserta cuaca dicabut atas keputusan
Zidane pada 31 Desember 2026. Pemutar musik belajar sempat dicabut
lalu dikembalikan atas keputusan Zidane di hari yang sama. Proxy AI, fungsi server, dan jalur
hosting lama ikut dihapus dari repo. Data lama pengguna di
Firestore tidak dihapus dari sisi klien, dan hapus data di
Pengaturan tetap membersihkannya. Site hosting lama di luar repo
belum dipensiunkan, itu keputusan terpisah. Dua variabel env
cuaca dan geo yang sempat terpasang di dashboard Cloudflare
sudah tidak dipakai dan bisa dihapus dari sana sesudah deploy.

## Tangkap cepat

Tangkap cepat memakai koleksi Firestore `captures` dengan field
`text`, `userId`, dan `createdAt`. Aturan keamanan Firestore harus
mengizinkan pengguna terautentikasi membaca, membuat, dan menghapus
dokumen `captures` miliknya sendiri, pola yang sama dengan koleksi
tugas dan catatan. Bila aturan menolak koleksi baru ini, kotak masuk
gagal dimuat dan aplikasi menampilkan pesan yang menyebut koleksi
`captures`.
