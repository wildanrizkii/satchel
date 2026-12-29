# Design: Kelola Profil, Email Login Unik, dan Ganti Password (`satchel`)

**Tanggal:** 2026-12-29
**Status:** Menunggu persetujuan

## Tujuan & Alasan
Memberi pengguna `satchel` kemampuan mengelola akun sendiri (nama tampilan, username, email, dan kata sandi) tanpa bergantung pada admin, sekaligus mendukung login dengan **username atau email** yang dijamin unik.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Tambah kolom `email` (nullable, unik case-insensitive saat terisi) di tabel `users` melalui migrasi SQLite `v2`.
  - Pengguna bisa login memakai `username` atau `email` (case-insensitive).
  - Halaman khusus `/profile` yang bisa diakses dari menu avatar di header `AppShell`.
  - Endpoint self-service untuk mengubah `display_name`, `username`, `email`, dan mengganti `password`.
  - Mengganti password mencabut **semua session lain** milik user, namun menjaga session perangkat yang sedang dipakai tetap aktif.
  - Mencatat audit log untuk perubahan profil dan penggantian password (tanpa pernah mencatat nilai password).
- **Non-Goals:**
  - Verifikasi email via SMTP / link konfirmasi email (tidak ada mail server).
  - Fitur lupa password / reset via email.
  - Upload avatar / foto profil.
  - Mengubah form CRUD `Admin → Pengguna` pada tahap ini (field `email` tetap akan muncul di tipe `User` JSON, namun form edit admin tidak diperluas di tugas ini).
- **Anti-Goals:**
  - Membocorkan `email` pengguna ke pengguna lain lewat `/api/users/directory` atau halaman/API share.
  - Mengizinkan perubahan `username`, `email`, atau `password` tanpa verifikasi `current_password`.
  - Mengizinkan `username` berisi `@` sehingga bisa bentrok/menyerupai `email` pengguna lain saat login.

## Kendala & Keamanan
- SQLite `modernc.org/sqlite`, `PRAGMA user_version` saat ini `1` → migrasi harus idempotent dan aman untuk data STB yang sudah berjalan.
- Password tetap memakai `PBKDF2-SHA256` 100k iterasi yang sudah ada di `internal/auth/password.go`.
- Rate limiting pada verifikasi `current_password` di endpoint profil/password untuk mencegah brute-force dari sesi yang sedang terbuka.
- Same-origin CSRF check otomatis berlaku karena endpoint memakai `PATCH`/`POST` di bawah `securityMiddleware`.
- Bahasa UI Indonesia, light & dark mode, responsif mobile-first (tap target min 44px di mobile).
- Mode `antislop`: **AFTER** (audit setelah implementasi selesai).

## Pendekatan yang Dipertimbangkan
1. **Halaman khusus `/profile` (DIPILIH):**
   - Ditautkan dari menu avatar `AppShell`, konsisten dengan pola `AdminView` dan `TrashView`.
   - Lega di mobile maupun desktop untuk dua form terpisah (**Info Profil** dan **Keamanan / Kata Sandi**) beserta validasi dan konfirmasi password.
2. **Modal dialog (`ProfileDialog`):**
   - Tidak menambah route baru, namun sempit di layar mobile untuk dua form lengkap.

Pengguna memilih **Opsi 1 (`/profile`)**.

## Rancangan Teknis

### 1. Skema & Migrasi DB (`internal/db/db.go`)
- Naikkan `PRAGMA user_version` ke `2` dengan migrasi `v1 → v2` (juga otomatis terpasang pada DB baru):
  ```sql
  ALTER TABLE users ADD COLUMN email TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique
    ON users(email COLLATE NOCASE)
    WHERE email IS NOT NULL AND email != '';
  ```
- Existing users mendapat `email = NULL` tanpa konflik; semua email non-kosong dijamin unik case-insensitive di level database.

### 2. Layer Auth (`internal/auth/users.go`, `internal/auth/sessions.go`)
- Tambah `Email *string` ke struct `auth.User` (`json:"email"`). Tidak ditambahkan ke `DirectoryEntry`.
- Update seluruh query `SELECT` user (`scanUser`, `Authenticate`, `GetByID`, `ListAll`, `SessionStore.Lookup`) untuk membaca kolom `email`.
- Validasi:
  - `username`: di-trim, tidak kosong, panjang 1–64 karakter, tidak boleh mengandung whitespace atau karakter `@`.
  - `email`: di-trim & dinormalisasi ke lowercase. String kosong `""` diperlakukan sebagai hapus email (`NULL`). Jika tidak kosong: panjang ≤ 254, valid via `net/mail.ParseAddress` dengan syarat `addr.Address == trimmed`, serta domain mengandung titik (`.`) dan tanpa spasi.
  - `display_name`: di-trim, tidak kosong, panjang 1–128 karakter.
  - `new_password` (self-service): minimal 8 karakter dan tidak kosong.
- `Authenticate(ctx, identifier, password)`:
  - Cocokkan `WHERE username = ? COLLATE NOCASE OR (email IS NOT NULL AND email != '' AND email = ? COLLATE NOCASE)` dengan parameter `(trimmed, trimmed)`.
  - Tetap verifikasi password sebelum menolak user `disabled` agar tidak membocorkan status akun.
- `VerifyUserPassword(ctx, userID, password)` — cek password saat ini (constant-time) untuk user yang sudah terautentikasi.
- `UpdateProfile(ctx, userID, patch)` — update `display_name`, `username`, `email` dalam transaksi; map `UNIQUE constraint failed` pada `username` ke `ErrDuplicateUsername` dan pada `email` ke `ErrDuplicateEmail`.
- `ChangePassword(ctx, userID, newPassword, keepSessionRawToken)` — update hash password + `DELETE FROM sessions WHERE user_id = ? AND token_hash != ?` (dalam 1 transaksi) agar sesi perangkat lain langsung dicabut sementara sesi saat ini tetap aktif.

### 3. API Endpoints (`internal/api/handlers_auth.go`)
- `POST /api/auth/login` (update):
  - Tetap menerima JSON `{ "username": "...", "password": "..." }` (boleh berisi username atau email).
  - Pesan error tetap generik `"invalid username or password"`.
- `PATCH /api/auth/profile`:
  - Auth wajib. Payload JSON: `{ "display_name"?: string, "username"?: string, "email"?: string | null, "current_password"?: string }`.
  - Jika `username` atau `email` berubah dari nilai saat ini, wajib mengirim `current_password` yang cocok (dilindungi rate limiter).
  - Return `409 Conflict` untuk bentrok username/email (`"username already exists"` / `"email already exists"`).
  - Return `400 Bad Request` untuk format tidak valid.
  - Return `403 Forbidden` atau `401 Unauthorized` jika `current_password` salah? Gunakan `401` (`"invalid current password"`)? **Keputusan saya:** gunakan `400 Bad Request` / `403 Forbidden`? Pakai `403 Forbidden` dengan pesan `"kata sandi saat ini salah"` (`"invalid current password"`) agar frontend interceptor global `401` di `web/src/lib/api.ts` **tidak salah mengira sesi kedaluwarsa lalu me-logout user!** *(Detail krusial.)*
  - Sukses: catat audit `auth.profile.update` (`ok`), kembalikan `authSessionResponse` terbaru.
- `POST /api/auth/password`:
  - Auth wajib. Payload JSON: `{ "current_password": string, "new_password": string }`.
  - Verifikasi `current_password` (dilindungi rate limiter); jika salah kembalikan `403 Forbidden` (`"invalid current password"`) agar tidak memicu auto-logout interceptor `401`.
  - Validasi `new_password` minimal 8 karakter; jika sama dengan password lama tetap ditolak atau diizinkan? **Keputusan saya:** ditolak bila `< 8` karakter; diizinkan atau ditolak jika sama — sederhana saja: tolak jika kosong/`< 8`.
  - Update hash password & cabut semua session lain kecuali session token pada cookie saat ini.
  - Sukses: catat audit `auth.password.change` (`ok`), kembalikan `{ "ok": true }`.

### 4. Frontend (`web/src/`)
- `web/src/types.ts`: tambah `email: string | null` di `User`, plus `UpdateProfileInput` dan `ChangePasswordInput`.
- `web/src/lib/api.ts`: tambah `updateProfile()` dan `changePassword()`.
- `web/src/components/views/LoginView.tsx`: ubah label & placeholder menjadi **Username atau email** (`autoComplete="username"`), dan pesan error menjadi `"Username/email atau kata sandi salah."`.
- `web/src/components/layout/AppShell.tsx`:
  - Tambah `profile` ke `AppRouteKey`.
  - Di menu avatar pojok kanan atas, tambahkan item **`Kelola Profil`** (mengarah ke `/profile`) di atas **`Keluar`**.
- `web/src/components/views/ProfileView.tsx` (baru):
  - Menampilkan ringkasan akun (inisial, peran, username, email, status kuota/terpakai).
  - Bagian 1 — **Info Profil**: form `Nama tampilan`, `Username` (validasi tanpa spasi & `@`), `Email` (opsional, unik). Kolom `Kata sandi saat ini` muncul/wajib diisi ketika `username` atau `email` berbeda dari nilai tersimpan. Tombol simpan memperbarui query cache `["auth", "me"]` + toast sukses.
  - Bagian 2 — **Ubah Kata Sandi**: form `Kata sandi saat ini`, `Kata sandi baru` (min 8 karakter, tombol tampil/sembunyikan), `Konfirmasi kata sandi baru`. Catatan jelas bahwa perangkat lain akan otomatis keluar sementara sesi ini tetap aktif.
  - Menggunakan state loading/error/validasi yang jelas dan komponen UI yang sudah ada (`Button`, `Input`, `Label`, `Badge`).
- `web/src/App.tsx`: tambah route `/profile` → `<ProfileView />`.
- `web/src/components/views/AdminView.tsx`: tambah opsi filter audit `auth.profile.update` dan `auth.password.change` (minimal 2 baris).

## Pengujian
- **Go unit/integration tests:**
  - Migrasi DB `v1 → v2` pada DB existing yang sudah berisi user (email menjadi `NULL`).
  - Unique constraint email case-insensitive (termasuk banyak user dengan `email = NULL` tetap diizinkan).
  - Tolak username berisi `@` atau spasi.
  - Login dengan `username` (mixed case) dan `email` (mixed case); tolak user `disabled`.
  - `PATCH /api/auth/profile`: ubah `display_name` tanpa password; ubah `username`/`email` tanpa `current_password` ditolak; password salah return `403`; duplikat username/email return `409`; email kosong menghapus email (`NULL`); `/api/users/directory` tidak mengekspos `email`.
  - `POST /api/auth/password`: password lama salah return `403`; `< 8` karakter return `400`; sukses menjaga session saat ini tetap aktif dan mencabut session perangkat lain; login dengan password lama gagal, password baru berhasil.
  - Rate limiting pada salah password berulang di endpoint profil/password.
- **Frontend:** `npm run typecheck && npm run build` 0 error.
- **Antislop Audit (`AFTER`):** daftar temuan bernomor setelah UI selesai dibuat.

## Keputusan Minor (Builder's Call)
- Salah `current_password` mengembalikan **`403 Forbidden`** (bukan `401`) agar interceptor auto-logout `401` di frontend tidak mengeluarkan user yang masih login.
- `username` menolak `@` dan whitespace; batas panjang 1–64 karakter.
- Panjang minimum `new_password` untuk ganti password sendiri: **8 karakter**.
- Form CRUD `Admin → Pengguna` tidak diperluas dulu (hanya 2 filter audit baru ditambahkan di `AUDIT_ACTION_OPTIONS`).
