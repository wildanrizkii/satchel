# Desain Proyek: `satchel`

**Status:** Siap ditinjau & disetujui pengguna  
**Tanggal:** 2026-12-29  
**Hubungan dengan `lantern`:** Proyek terpisah (repo, branding, port, dan user Linux terpisah). `lantern` hanya menautkan URL `satchel` melalui *Quick Link*.

---

## 1. Tujuan & Alasan (*Intent & Why*)

Membangun **`satchel`** sebagai **file manager web bergaya Google Drive yang ringan dan self-hosted**, untuk kebutuhan penyimpanan pribadi sekaligus berbagi file/folder dengan orang lain — tetap mampu berjalan ringan di server Linux spesifikasi kecil seperti ZTE B860H (AArch64) dan aman diakses dari luar jaringan melalui **Cloudflare Tunnel atau reverse proxy HTTPS**.

Dipisahkan dari `lantern` karena:
- `lantern` berjalan dengan hak akses tinggi (`docker`, `systemctl`, `smartctl`, backup env) dan hanya memakai model single-password/PIN global (`PANEL_PASSWORD`).
- `satchel` membutuhkan akun multi-user, izin per folder/link, dan eksposur internet (via HTTPS tunnel). Memisahkan keduanya menjaga *blast radius* keamanan tetap kecil: proses `satchel` berjalan sebagai user Linux non-root yang hanya bisa mengakses direktori datanya sendiri.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Pengalaman web ala Google Drive yang bersih dan responsif (desktop & mobile): **My Drive**, **Shared with me**, **Trash**, pencarian, toggle Grid/List, upload drag-and-drop, preview file aman, dan dialog Share.
- **File fisik disimpan sebagai file biasa di disk** (bukan *blob* di dalam database), sehingga mudah di-backup, di-`rsync`, atau diinspeksi lewat SSH.
- **Dua mode berbagi dalam satu model**:
  1. **Link bertoken** (opsional *passcode* dan masa berlaku, bisa dibuka tanpa akun).
  2. **Khusus user tertentu (wajib login)** — hanya akun terpilih yang bisa membuka link; meneruskan URL ke pihak lain tidak memberi akses.
- **Izin per share/user** yang bisa dipilih saat berbagi: `viewer`, `uploader`, dan `editor`.
- **Upload aman melewati limit reverse proxy/tunnel** (chunked upload ≤ 10 MB per request, aman di bawah batas 100 MB Cloudflare Tunnel).
- **Single static binary** (`CGO_ENABLED=0`, Linux ARM64 & AMD64) dengan frontend Vite + React 19 ter-embed.
- **Isolasi keamanan ketat**: user non-root, confinement path OS-level (`os.Root` Go 1.24), anti-XSS untuk preview file user, rate limit, CSRF check, dan audit log.

### Non-Goals (bukan cakupan v1)
- Sinkronisasi desktop client real-time (seperti Google Drive for Desktop / Syncthing) atau protokol WebDAV/S3.
- Editor dokumen kolaboratif real-time (Google Docs / OnlyOffice).
- Deteksi wajah / AI tagging foto atau transcoding video berat (`ffmpeg`) di STB.
- Akses ke Docker, systemd, SMART, atau metrik server (tetap menjadi tanggung jawab `lantern`).

### Anti-Goals (tetap dianggap gagal meski berjalan secara teknis)
- Akses file di luar root direktori penyimpanan yang dikonfigurasi (*path traversal* / *symlink escape*).
- Menjalankan HTML/SVG/JS yang diunggah pengguna di origin `satchel` (risiko stored XSS yang dapat mencuri sesi admin).
- Memuat seluruh isi file ke RAM saat upload/download (berpotensi OOM di B860H).
- Membuka akses ke file pribadi pengguna lain saat seseorang memakai link share bertoken atau share folder tertentu.

---

## 3. Batasan & Constraint Teknis

- **Hardware target**: ZTE B860H AArch64 (RAM & CPU terbatas), sekaligus harus bisa di-build untuk AMD64 VPS.
- **Toolchain**: Go `1.24+`, `CGO_ENABLED=0`, Vite + React 19 + TypeScript + Tailwind CSS v4 + Radix UI (selaras dengan stack `lantern`).
- **Reverse Proxy / Tunnel**: Harus siap di belakang Cloudflare Tunnel / Caddy / Nginx (`Secure` cookie saat HTTPS, `TrustedProxies` untuk resolusi IP asli klien dari `CF-Connecting-IP` / `X-Forwarded-For`, tanpa bergantung pada HTTP request body > 100 MB).
- **HTTP Timeouts**: Tidak boleh memotong streaming download/range request video/audio panjang (gunakan deadline per-request melalui `http.ResponseController`).
- **CSP Ketat**: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'`. *(Catatan: `frame-src 'self'` hanya untuk preview PDF yang sudah divalidasi magic bytes `%PDF-` dan dilindungi `X-Content-Type-Options: nosniff`; HTML/SVG/JS user tidak pernah dirender inline.)*
- **Aksesibilitas & UI**: Mengikuti standar WCAG 2.2 AA, layout mobile-first, dukungan light/dark mode, bahasa UI bersih tanpa jargon berlebihan atau dekorasi generik AI.

---

## 4. Pendekatan yang Dipertimbangkan (*Approaches*)

| Pendekatan | Kelebihan | Kekurangan | Keputusan |
| --- | --- | --- | --- |
| **A. Go + SQLite pure-Go (`modernc.org/sqlite`) + File di disk** | Tetap single binary `CGO_ENABLED=0`, tidak perlu server DB terpisah, aman untuk akses konkuren multi-user, query relasi share/search/trash rapi & cepat. | Menambah 1 dependency pure-Go (ukuran binary naik beberapa MB). | **Dipilih pengguna** |
| **B. Go stdlib murni (0 dependency) + File JSON** | Binary paling kecil, nol dependency eksternal (identik dengan `lantern`). | Lock tulis seluruh file JSON menjadi bottleneck untuk multi-user konkuren, relasi ACL/share, dan pencarian. | Ditolak |
| **C. Go + PostgreSQL + File di disk** | Paling skalabel untuk skala besar / banyak user. | Memerlukan instance PostgreSQL eksternal; melanggar sifat mandiri & ringan untuk B860H. | Ditolak |

---

## 5. Rancangan Arsitektur (`satchel`)

### 5.1 Lokasi & Struktur Repositori *(Usulan default)*
Repositori baru terpisah di **`E:\Projects\satchel`** (berdampingan dengan `E:\Projects\lantern`):

```text
satchel/
├── main.go                 # Bootstrap HTTP server, config env, embed SPA
├── go.mod                  # Go 1.24 + modernc.org/sqlite
├── internal/
│   ├── config/             # Parsing & validasi env var
│   ├── db/                 # SQLite pure-Go init, migrations, WAL mode
│   ├── auth/               # User auth, sessions, CSRF, TrustedProxies, rate limiter
│   ├── storage/            # Operasi file berbasis os.Root, chunked upload, ZIP, Trash
│   ├── shares/             # Logika share mode token & users, validasi izin & passcode
│   ├── audit/              # Pencatatan audit log (rolling / paginated query)
│   └── api/                # HTTP handlers & middleware
├── web/                    # Vite + React 19 + TypeScript + Tailwind v4 (embedded ke binary)
└── deploy/                 # Contoh systemd unit, env, dan panduan Cloudflare Tunnel
```

### 5.2 Tata Letak Penyimpanan di Disk
Semua data berada di bawah `SATCHEL_DATA_DIR` (misalnya `/mnt/storage/satchel`):

```text
/mnt/storage/satchel/
├── satchel.db              # Metadata SQLite (mode WAL, single writer pool)
├── files/
│   └── users/
│       └── <user_id>/      # Root pribadi tiap user (akses via os.Root)
├── uploads/                # Chunk sementara upload aktif (<upload_id>/chunk-0001...)
└── trash/                  # File/folder terhapus sementara (<trash_id>)
```

- **Source of truth byte file**: selalu langsung di disk (`files/users/<user_id>/...`).
- **Source of truth izin, akun, share, trash, audit**: SQLite (`satchel.db`).
- **Boundary keamanan**: setiap akses filesystem wajib melalui `os.Root` yang dibuka khusus pada direktori user pemilik (`files/users/<owner_id>`), menolak symlink yang keluar dari root dan menolak path absolut atau `..`.

### 5.3 Skema Metadata SQLite (Ringkas)
- **`users`**: `id`, `username` (unik, case-insensitive), `display_name`, `role` (`admin` | `user`), `password_kdf`, `password_salt`, `password_hash`, `quota_bytes` (`NULL` = ikut `default_quota_bytes` global, `-1` = unlimited, `0` = read-only/tanpa upload, `>0` = batas byte spesifik), `used_bytes`, `disabled`, `created_at`, `updated_at`.
- **`sessions`**: `token_hash` (SHA-256 hex dari cookie), `user_id`, `ip`, `user_agent`, `created_at`, `expires_at`, `last_seen_at`.
- **`shares`**: `id`, `token` (random 32-byte base64url unik), `owner_id`, `target_rel_path` (path relatif terhadap root owner), `target_kind` (`file` | `dir`), `mode` (`token` | `users`), `permission` (`viewer` | `uploader` | `editor`), `passcode_hash` (opsional, hanya untuk mode `token`), `expires_at` (opsional), `max_downloads` (opsional), `download_count`, `max_upload_bytes` (opsional; default global untuk mode `token` `uploader`/`editor` agar disk aman), `max_file_size_bytes` (opsional per file), `uploaded_bytes`, `revoked_at` (opsional), `label` (catatan opsional), `created_at`.
- **`share_users`**: `share_id`, `user_id`, `permission_override` (opsional: null = ikut default share, atau `viewer` | `uploader` | `editor`). PK `(share_id, user_id)`.
- **`upload_sessions`**: `id`, `owner_id`, `share_id` (opsional jika upload lewat share), `dest_rel_path`, `filename`, `total_size`, `chunk_size`, `total_chunks`, `received_chunks` (JSON bitmap/list), `expected_sha256` (opsional), `created_by_user_id` (opsional untuk mode token), `created_at`, `expires_at`.
- **`trash_items`**: `id`, `owner_id`, `original_rel_path`, `original_name`, `kind` (`file` | `dir`), `size_bytes`, `deleted_by_user_id` (opsional), `deleted_at`, `purge_after`.
- **`audit_logs`**: `id`, `time`, `actor_user_id` (nullable untuk akses token), `share_id` (nullable), `action`, `status` (`ok` | `fail` | `warn`), `ip`, `target_path`, `details`.
- **`settings`**: key-value untuk konfigurasi ringan (mis. `trash_retention_days`, `default_quota_bytes`, `registration_disabled`).

### 5.4 Autentikasi, Sesi & Keamanan
- **Bootstrap admin pertama**: jika tabel `users` kosong saat startup, admin dibuat dari env var `SATCHEL_ADMIN_USER` dan `SATCHEL_ADMIN_PASSWORD` (atau halaman setup pertama kali yang langsung terkunci setelah admin dibuat — pilihan kami: env var dulu agar aman saat server terhubung ke tunnel sejak menit pertama, dengan fallback halaman setup hanya jika `SATCHEL_ALLOW_SETUP=1`).
- **Manajemen user**: admin dapat membuat, menonaktifkan, mereset password, dan mengatur kuota user. Tidak ada registrasi publik terbuka secara default.
- **Password hashing**: `PBKDF2-SHA256` (100.000+ iterasi, salt acak 32 byte, `crypto/subtle.ConstantTimeCompare`), mengikuti standar Go stdlib di `lantern` (atau `scrypt`/`argon2` pure-Go; keputusan implementer).
- **Cookie sesi (HTTP LAN/Tailscale & HTTPS Tunnel sekaligus)**: `HttpOnly`, `SameSite=Lax`. Atribut `Secure` dikendalikan oleh `SATCHEL_COOKIE_SECURE` (`auto` | `1` | `0`, default **`auto`**): pada mode `auto`, flag `Secure` aktif otomatis ketika koneksi menggunakan TLS atau berasal dari `SATCHEL_TRUSTED_PROXIES` dengan header `X-Forwarded-Proto: https`. Dengan begitu login via `http://192.168.x.x:8096` / Tailscale HTTP tetap berjalan mulus sambil tetap `Secure` saat diakses melalui Cloudflare Tunnel HTTPS. Token mentah tidak pernah disimpan di DB (hanya SHA-256).
- **CSRF**: verifikasi `Origin` / `Referer` untuk semua request mutasi (`POST`, `PUT`, `PATCH`, `DELETE`) dengan mencocokkan *effective scheme + host* (memperhitungkan `X-Forwarded-Proto` / `Host` dari `TrustedProxies`) serta allowlist opsional `SATCHEL_ALLOWED_ORIGINS`.
- **Rate limit**: per-IP (diambil dengan aturan `TrustedProxies` dari `CF-Connecting-IP` / `X-Forwarded-For`) pada endpoint login, verifikasi passcode share, dan pembuatan chunk upload.
- **Batas upload pada share mode `token`**: untuk mencegah link anonim (`uploader`/`editor`) menghabiskan disk B860H, setiap share mendukung `max_upload_bytes` (default global dari `SATCHEL_SHARE_MAX_UPLOAD_GB`, misalnya `5 GB`) dan `max_file_size_bytes` (default `2 GB`).
- **Anti-XSS untuk file user**:
  - File berpotensi aktif (`.html`, `.htm`, `.xhtml`, `.svg`, `.xml`, `.js`, `.mjs`) **selalu** disajikan dengan `Content-Disposition: attachment` dan `X-Content-Type-Options: nosniff` (kecuali preview sebagai teks mentah `text/plain; charset=utf-8`).
  - Endpoint download memakai header `Content-Type` aman atau `application/octet-stream` jika tipe tidak dalam allowlist preview.

### 5.5 Perilaku Mode Berbagi & Izin
- **URL share**: `/s/<token>`.
- **Mode `token`**:
  - Siapa pun dengan URL valid (belum dicabut & belum kedaluwarsa) dapat mengakses.
  - Jika `passcode_hash` diset, pengunjung diminta memasukkan passcode terlebih dahulu (cookie sesi share terpisah yang hanya berlaku untuk `share_id` tersebut).
- **Mode `users`**:
  - Pengunjung wajib login. Jika belum login, diarahkan ke halaman login lalu kembali ke `/s/<token>`.
  - Backend memeriksa apakah `user_id` termasuk pemilik (`owner_id`) atau ada di `share_users`. User lain menerima `403 Forbidden`.
  - Folder/file yang dibagikan dengan mode `users` otomatis muncul di menu **Shared with me** user penerima.
  - **Autocomplete direktori user** *(disetujui pengguna)*: user yang login dapat mencari akun aktif melalui `GET /api/users/directory?q=...` yang hanya mengembalikan `{id, username, display_name}` (tanpa `role`, kuota, status audit, atau akun `disabled`).
- **Level izin**:
  - **`viewer`**: lihat daftar isi (jika folder), preview aman, unduh file atau ZIP folder.
  - **`uploader`**: unggah file baru (dan buat subfolder opsional) ke dalam folder share — **tidak dapat membaca/melihat daftar file milik orang lain** maupun mengubah/menghapus file yang sudah ada (cocok untuk *drop-box* penerimaan file). *(Keputusan desain kami untuk `uploader` — lihat bagian "Keputusan kami".)*
  - **`editor`**: semua izin `viewer` + unggah file, buat folder, ubah nama, pindah di dalam lingkup folder share, dan hapus ke **Trash** pemilik.

### 5.6 Sinkronisasi Path Share saat Rename / Move / Hapus
- Saat user **memindahkan atau me-rename** file/folder melalui UI/API `satchel`, backend memperbarui `target_rel_path` pada semua baris `shares` yang terdampak (baik target persis maupun subfolder di dalamnya) dalam satu transaksi SQLite.
- Saat file/folder dipindahkan ke **Trash**, share yang menunjuk ke item tersebut otomatis nonaktif selama item ada di Trash (mengembalikan `404`), dan aktif kembali jika item di-restore.
- Jika file/folder dihapus permanen (atau hilang karena modifikasi manual via SSH), endpoint mengembalikan `404` dan admin/pemilik diberi tanda *broken share* agar mudah dicabut.

### 5.7 Chunked Upload & Download Streaming
- **Chunked upload**:
  1. `POST /api/uploads` (atau `/api/s/<token>/uploads`): validasi izin, kuota, nama file, ukuran total -> kembalikan `upload_id`, `chunk_size` (default **8 MB**), `total_chunks`.
  2. `PUT /api/uploads/<id>/chunks/<index>`: streaming langsung ke file chunk sementara di `uploads/<upload_id>/chunk-<index>` (dibatasi `http.MaxBytesReader` sesuai `chunk_size`). Mendukung retry per-chunk.
  3. `POST /api/uploads/<id>/complete`: validasi seluruh chunk lengkap, gabungkan secara streaming ke file tujuan sementara, cek integritas/ukuran (dan SHA-256 jika dikirim klien), atomic `os.Rename` ke path final (atau tangani konflik nama dengan sufiks `(1)` / opsi overwrite eksplisit), perbarui `used_bytes`, hapus direktori chunk.
  4. Job cleanup berkala (tiap 1 jam) menghapus upload session kedaluwarsa (> 24 jam).
- **Download & hitungan `max_downloads`**:
  - Single file: `http.ServeContent` (mendukung HTTP `Range` untuk video/audio seeking dan resume download).
  - Multi-file / folder: streaming `archive/zip` langsung ke `http.ResponseWriter` (tanpa menulis file ZIP penuh ke disk/RAM).
  - **Penghitungan `shares.download_count`**: hanya bertambah saat aksi **Download** eksplisit (file utuh / `Content-Disposition: attachment` atau ZIP folder) — **bukan** saat preview streaming `Range` `206` berulang agar pemutaran video/audio tidak menghabiskan kuota `max_downloads`.
- **Pencarian file (v1)**:
  - Menggunakan *bounded live walk* di dalam `os.Root` user pemilik (maksimal `500` hasil atau timeout `5 detik` per request) sehingga perubahan manual lewat SSH/`rsync` langsung terbaca tanpa tabel index terpisah. Jika di kemudian hari koleksi melebihi puluhan ribu file, indeks SQLite bisa ditambahkan di iterasi berikutnya.

### 5.8 Antarmuka Web (Google Drive-like)
Navigasi utama (sidebar kiri di desktop, drawer di mobile):
- **My Drive**: browser folder pribadi (`breadcrumb`, drag-and-drop upload, multi-select, toggle Grid/List, sort nama/ukuran/tanggal).
- **Shared with me**: semua file/folder yang dibagikan ke user via mode `users`.
- **Shared by me**: daftar semua share link aktif (status, mode, jumlah unduh, tombol salin link, edit izin, cabut).
- **Trash**: daftar item terhapus sementara, *Restore*, *Hapus Permanen*, *Kosongkan Trash*.
- **Admin** (hanya role `admin`): manajemen user, kuota/penggunaan disk, pengaturan global (retensi Trash), dan *Audit Log*.
- **Bar atas**: kotak pencarian, tombol `+ Baru` (Upload file / Upload folder / Buat folder), indikator kapasitas kuota, toggle tema terang/gelap, menu profil/logout.
- **Preview Modal**: gambar, video/audio (range streaming), PDF (native same-origin `<iframe>` dengan validasi magic bytes `%PDF-`, `X-Content-Type-Options: nosniff`, `frame-src 'self'`, ditambah tombol fallback *Buka / Unduh PDF* untuk browser mobile), teks/kode (monospace viewer), plus info metadata & tombol Download/Share.
- **Share Dialog**: mirip Google Drive — tab/pilihan *Mode Akses* (`Khusus user tertentu` vs `Siapa pun dengan link bertoken`), pilih izin (`Viewer` / `Uploader` / `Editor`), passcode & masa berlaku opsional, tombol salin link.
- **Halaman Share (`/s/<token>`)**: antarmuka ringkas tanpa sidebar pribadi (langsung sesuai izin share — tampilan upload-only untuk `uploader`, grid/list + preview/download untuk `viewer`/`editor`).

### 5.9 Integrasi & Deployment
- **Integrasi `lantern`**: tidak ada dependency runtime maupun kode bersama; cukup tambahkan URL `satchel` di fitur *Quick Links* pada `lantern`.
- **User Linux non-root**: buat user sistem `satchel` dengan kepemilikan hanya pada `SATCHEL_DATA_DIR` (permission `0750`).
- **Environment Variables utama**:
  - `SATCHEL_ADDR` (default `:8096` agar tidak bentrok dengan `:8095` milik `lantern`)
  - `SATCHEL_DATA_DIR` (contoh `/mnt/storage/satchel`)
  - `SATCHEL_COOKIE_SECURE` (`auto` | `1` | `0`, default `auto` — otomatis `Secure` untuk HTTPS/tunnel dan tetap jalan di HTTP LAN/Tailscale)
  - `SATCHEL_TRUSTED_PROXIES` (IP/CIDR reverse proxy / `cloudflared` loopback `127.0.0.1,::1`)
  - `SATCHEL_ALLOWED_ORIGINS` (opsional, allowlist tambahan untuk validasi CSRF)
  - `SATCHEL_ADMIN_USER`, `SATCHEL_ADMIN_PASSWORD` (bootstrap awal)
  - `SATCHEL_BASE_URL` (opsional, untuk membuat URL share lengkap)
  - `SATCHEL_CHUNK_MB` (default `8`)
  - `SATCHEL_SHARE_MAX_UPLOAD_GB` (default `5` — batas default total upload pada share mode `token`)
  - `SATCHEL_TRASH_DAYS` (default `30`)

---

## 6. Keputusan Kami (*Defaults / Calls Made*)

1. **Lokasi repositori**: `E:\Projects\satchel` (berdampingan dengan `E:\Projects\lantern`).
2. **Default port**: `:8096` agar bisa berjalan paralel dengan `lantern` (`:8095`).
3. **Bootstrap admin pertama**: lewat env var (`SATCHEL_ADMIN_USER` / `SATCHEL_ADMIN_PASSWORD`) alih-alih halaman setup terbuka, supaya aman ketika sudah di belakang Cloudflare Tunnel.
4. **Perilaku izin `uploader`**: bersifat *drop-box* (hanya unggah file masuk, tidak bisa membaca/melihat daftar file orang lain di folder tersebut).
5. **Default chunk size**: `8 MB` — aman jauh di bawah limit 100 MB Cloudflare Tunnel sekaligus ringan untuk RAM B860H.
6. **Retensi Trash**: default `30 hari` sebelum auto-purge oleh background job.
7. **Single binary build**: sama seperti `lantern`, UI React di-embed lewat `//go:embed all:web/dist`.
8. **Pencarian v1**: *bounded live walk* dalam `os.Root` (maks `500` hasil / timeout `5s`) agar selalu sinkron dengan perubahan SSH/`rsync` tanpa duplikasi indeks DB.
9. **Preview PDF v1**: native same-origin `<iframe>` (validasi magic bytes `%PDF-`, `nosniff`, `frame-src 'self'`, `object-src 'none'`) + fallback tombol unduh untuk mobile — menghindari bobot bundle PDF.js.
10. **Semantik `quota_bytes` & batas share `token`**: `NULL` = ikut kuota global, `-1` = unlimited, `0` = tanpa upload (read-only), `>0` = batas spesifik. Share mode `token` punya default batas total upload `5 GB` (`SATCHEL_SHARE_MAX_UPLOAD_GB`) dan `2 GB` per file agar disk aman.
11. **Penghitungan `max_downloads`**: hanya menghitung aksi unduh eksplisit (file utuh / ZIP), tidak menghitung request `Range` `206` saat preview media.

---

## 7. Yang Diserahkan ke Implementer (*Left to the Builder*)

- Detail visual komponen UI (palet warna netral, spacing, ikon Lucide, micro-interactions, transisi modal) selama bebas AI-slop, mobile-first, dan WCAG 2.2 AA.
- Penentuan indeks SQLite, skema migrasi ringan (`user_version` pragma), dan detail struktur JSON response/error API.
- Apakah password hashing memakai `crypto/pbkdf2` (stdlib Go 1.24) atau `argon2id` (`golang.org/x/crypto/argon2`).
- Detail caching thumbnail gambar (apakah dibuat on-the-fly sederhana atau ditunda ke iterasi berikutnya — disarankan thumbnail dasar opsional / lazy-load dengan proteksi ukuran di v1 agar tidak membebani CPU B860H).
- Penanganan konkurensi perhitungan `used_bytes` (bisa diperbarui atomik per operasi + endpoint/button rekalkulasi admin jika ada perubahan manual lewat SSH).
- Strategi test unit & integrasi (confinement path, share mode `token` vs `users`, izin `viewer`/`uploader`/`editor`, chunked upload + resume/cleanup, rename sync share, XSS header check).
