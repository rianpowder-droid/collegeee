# Powder

Workspace mahasiswa (file, catatan, kalender, foto, video, grup) berbasis Firebase Auth + Firestore + Storage.
Murni statis (HTML + CSS + JS), tanpa server sendiri, dan **tanpa CDN saat runtime**.

## Struktur

```
index.html            Markup halaman
css/
  style.css           CSS kustom (glass UI, animasi)
  tailwind.css        Hasil build Tailwind (jangan edit manual)
  fonts.css           @font-face Inter (self-hosted)
js/
  app.js              Logika utama
  config.js           Konfigurasi Firebase, konstanta, hari libur
  utils.js            Escape HTML, validasi URL/upload, sanitasi state
  events.js           Event delegation (pengganti onclick inline)
  security.js         Anti-clickjacking (jalan sebelum render)
vendor/               Firebase SDK (bundle) + Lucide, versi dikunci
fonts/                Inter woff2
security/csp.txt      SATU sumber Content-Security-Policy
firestore.rules       Aturan keamanan Firestore
storage.rules         Aturan keamanan Storage
firebase.json, _headers   Header keamanan (Firebase Hosting / Netlify / Cloudflare Pages)
src/, scripts/        Sumber untuk build (bukan untuk di-deploy)
```

## Menjalankan lokal

Modul ES tidak jalan dari `file://`, jadi pakai server lokal:

```bash
npm install
npm run build     # bundle Firebase+Lucide, build Tailwind, sinkron CSP
npm run serve     # http://localhost:5173
```

Hasil build (`vendor/`, `css/tailwind.css`, `fonts/`) **sengaja di-commit** supaya GitHub Pages bisa langsung
menayangkan repo tanpa langkah build. Jalankan `npm run build` lagi hanya jika mengubah class Tailwind,
`security/csp.txt`, atau versi dependensi.

## Upload ke GitHub

Upload semua isi folder ini (`node_modules/` otomatis diabaikan oleh `.gitignore`). Untuk GitHub Pages:
**Settings → Pages → Deploy from a branch → `main` / root**.

## Langkah WAJIB setelah deploy (di luar kode)

Kode di repo ini tidak bisa mengamankan data sendirian; tiga hal berikut dilakukan di Firebase/Google Cloud:

1. **Pasang rules.** `firebase deploy --only firestore:rules,storage`, atau salin isi `firestore.rules` dan
   `storage.rules` ke Firebase Console (Firestore → Rules, Storage → Rules). Tanpa ini, keamanan data hanya sebatas
   rules bawaan project Anda.
2. **Authorized domains.** Firebase Console → Authentication → Settings → Authorized domains → tambahkan
   `USERNAME.github.io` (atau domain Anda), kalau tidak login Google akan error `auth/unauthorized-domain`.
3. **Batasi API key.** Google Cloud Console → APIs & Services → Credentials → pilih Browser key:
   *Application restrictions* = HTTP referrers (`https://USERNAME.github.io/*`), dan batasi *API restrictions*
   ke Identity Toolkit, Cloud Firestore, Cloud Storage, Token Service. (apiKey Firebase memang publik; pembatasan ini
   mencegah penyalahgunaan kuota dari situs lain.)

Opsional: aktifkan **Firebase App Check**, dan batasi akun yang boleh masuk dengan menambah
`&& request.auth.token.email.matches('.*@kampus\\.ac\\.id')` di `firestore.rules`.

## Apa yang sudah diperketat

- **CSP ketat**: `script-src 'self' https://apis.google.com` (apis.google.com dibutuhkan login popup Firebase),
  tanpa `unsafe-inline`/`unsafe-eval` untuk script maupun `<style>`; `object-src 'none'`, `base-uri 'none'`.
- **Nol inline script & handler**: 80 atribut `onclick/onchange/oninput/onsubmit` diganti event delegation
  dengan **whitelist aksi** (`ACTIONS` di `js/app.js`); tidak ada lagi fungsi global di `window`.
- **Tanpa CDN**: Tailwind (play CDN) di-build jadi CSS statis, `lucide@latest` diganti versi terkunci,
  Firebase di-bundle lokal, font Inter self-hosted. Tidak ada request ke pihak ketiga selain Firebase/Google.
- **Anti-XSS**: semua data dari Firestore/localStorage disanitasi (`sanitizeWorkspace`, kunci `__proto__` dibuang);
  setiap URL gambar/video/audio/tautan lewat allowlist (`safeMedia`/`safeLink`); semua atribut di-escape.
- **Validasi upload**: allowlist tipe file; SVG/HTML/skrip/executable ditolak; `Content-Type` Storage dipaksa aman;
  rules Storage menolak tipe aktif dan membatasi ukuran.
- **Rules default-deny**: hanya pemilik (`uid`) yang bisa baca/tulis datanya; bentuk dokumen divalidasi.
- **Embed YouTube** memakai `youtube-nocookie.com` + `sandbox`; tautan eksternal `noopener noreferrer`; tautan video hanya `https://`.
- **Dihapus**: mode "preview" yang masuk sebagai Guest saat Firebase gagal, serta override konfigurasi lewat
  variabel global `__firebase_config` / `__app_id`.
- **Sign out** mengirim perubahan terakhir lalu menghapus cache lokal akun tersebut (aman di komputer bersama).

## Batasan GitHub Pages

GitHub Pages tidak bisa mengirim header HTTP khusus. CSP tetap aktif lewat `<meta>`, tetapi `frame-ancestors`,
`X-Frame-Options`, HSTS, dan COOP tidak bisa dipasang. `js/security.js` menutup celah clickjacking secara parsial.
Untuk perlindungan penuh, host di **Firebase Hosting** (`firebase deploy --only hosting`, memakai `firebase.json`)
atau **Cloudflare Pages / Netlify** (memakai `_headers`). Header COOP diset `same-origin-allow-popups`
agar login Google tetap berfungsi.

## Catatan

- Jika ada yang tidak tampil/jalan, buka DevTools → Console dan cari pesan *"Refused to ..."*; itu pelanggaran CSP
  dan menunjukkan domain mana yang perlu Anda izinkan di `security/csp.txt` (lalu `npm run build`).
- Data grup/chat disimpan per akun di workspace masing-masing; sinkron langsung hanya antar-tab di browser yang sama
  (`BroadcastChannel`), bukan antar-pengguna.
