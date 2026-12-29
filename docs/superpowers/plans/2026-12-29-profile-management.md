# Kelola Profil, Email Login Unik, dan Ganti Password — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menambahkan halaman `/profile` di `satchel`, kolom `email` unik (case-insensitive) yang bisa dipakai login bersama `username`, serta endpoint self-service untuk mengubah profil dan mengganti kata sandi tanpa memutus sesi perangkat saat ini.

**Architecture:** Tambah migrasi SQLite `v1 → v2` (`users.email` nullable + partial unique index `COLLATE NOCASE`), perluas `internal/auth` dengan validasi username/email/password, login identifier (`username` atau `email`), `UpdateProfile`, dan `ChangePassword` (cabut sesi lain, pertahankan sesi aktif). Tambahkan `PATCH /api/auth/profile` dan `POST /api/auth/password` dengan rate limiter password saat ini dan status `403` jika password saat ini salah. Di frontend, tambahkan halaman `/profile`, tautan **Kelola Profil** di menu avatar `AppShell`, dan ubah `LoginView` agar menerima username atau email.

**Tech Stack:** Go 1.24, SQLite (`modernc.org/sqlite`), React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, Radix UI, Lucide React.

**Spec:** [2026-12-29-profile-management-design.md](file:///e:/Project/satchel/docs/superpowers/specs/2026-12-29-profile-management-design.md)

## Global Constraints
- Bahasa UI Indonesia, light & dark mode, responsif mobile-first (tap target min 44px di mobile).
- `email` bersifat nullable (`NULL` saat kosong/akun lama), unik case-insensitive saat tidak kosong, dan tidak pernah dikembalikan di `/api/users/directory` atau endpoint share.
- `username` tidak boleh kosong, panjang 1–64, tidak boleh mengandung whitespace atau karakter `@`.
- `new_password` self-service minimal 8 karakter.
- Salah `current_password` pada `PATCH /api/auth/profile` dan `POST /api/auth/password` mengembalikan `403 Forbidden` (bukan `401`) agar interceptor auto-logout `401` di `web/src/lib/api.ts` tidak memutus sesi.
- Audit log mencatat `auth.profile.update` dan `auth.password.change` tanpa pernah mencatat nilai password.
- Form CRUD `Admin → Pengguna` tidak diperluas; hanya menambahkan 2 opsi filter audit baru di `AdminView.tsx`.
- Mode `antislop`: `AFTER` (audit dijalankan setelah UI selesai).

## Review Focus
1. **User mengubah `username` ke alamat email milik user lain** (`victim@example.com`): ditolak karena `username` menolak karakter `@`.
2. **User mengubah `email` menjadi string dengan spasi atau format `"Nama <a@b.com>"`**: ditolak validasi (`net/mail.ParseAddress` wajib sama persis dengan input setelah di-trim dan lowercase, serta domain wajib memuat `.`).
3. **User menyimpan profil tanpa mengubah `username` maupun `email` (hanya ganti `display_name`)**: tidak mewajibkan `current_password` dan tidak memakan kuota rate limiter password.
4. **Salah `current_password` berulang kali pada `/api/auth/profile` atau `/api/auth/password`**: menghasilkan `403` (bukan `401` yang memicu logout paksa di UI) dan kena rate limit `429`.
5. **User yang punya 2 sesi aktif (desktop & HP) mengganti password dari desktop**: sesi HP langsung tidak valid (`401`), sesi desktop tetap valid dan tidak perlu login ulang.

---

### Task 1: Migrasi DB `v2` (kolom `email` + partial unique index)

**Files:**
- Modify: `internal/db/db.go`
- Test: `internal/db/db_test.go`

**Interfaces:**
- Produces: kolom `users.email TEXT` (nullable), index `idx_users_email_unique` (`COLLATE NOCASE WHERE email IS NOT NULL AND email != ''`), `PRAGMA user_version = 2`.

- [ ] **Step 1: Update `internal/db/db_test.go` dengan ekspektasi `v2` dan tambah test `TestDBMigrateV1ToV2`**
  - Update ekspektasi `user_version == 2`, kolom `users` mencakup `email`, dan `wantIndexes` mencakup `idx_users_email_unique`.
  - Tambah `TestDBMigrateV1ToV2`: buat SQLite dengan schema `v1` (tanpa kolom `email`, `user_version = 1`) + 1 user `alice`, lalu panggil `db.Open(dir)`, pastikan `user_version == 2`, kolom `email` NULL, beberapa user `NULL` atau `''` diperbolehkan, namun dua email sama beda kapital (`alice@example.com` vs `ALICE@EXAMPLE.COM`) ditolak.
- [ ] **Step 2: Run test to verify RED**
  - Run: `go test -count=1 ./internal/db/...`
  - Expected: FAIL (`user_version = 1, want 2`, missing column `email`, missing `idx_users_email_unique`).
- [ ] **Step 3: Implement migrasi `v2` di `internal/db/db.go`**
  - Di `migrate(sqlDB)`, setelah blok `if version < 1` (dalam transaksi terpisah atau berurutan dengan transaksi `if version < 2`): `ALTER TABLE users ADD COLUMN email TEXT`, `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email COLLATE NOCASE) WHERE email IS NOT NULL AND email != ''`, dan `PRAGMA user_version = 2`.
- [ ] **Step 4: Run test to verify GREEN**
  - Run: `go test -count=1 ./internal/db/...`
  - Expected: PASS.

---

### Task 2: Auth store — validasi, `email` pada `User`, login identifier, `UpdateProfile`, `ChangePassword`

**Files:**
- Modify: `internal/auth/users.go`
- Modify: `internal/auth/sessions.go`
- Test: `internal/auth/auth_test.go`

**Interfaces:**
- Produces:
  - `ErrDuplicateEmail = errors.New("email already exists")`
  - `User.Email *string` (`json:"email"`)
  - `ProfilePatch struct { DisplayName *string; Username *string; Email **string }`
  - `(*UserStore) VerifyUserPassword(ctx context.Context, userID, password string) (bool, error)`
  - `(*UserStore) UpdateProfile(ctx context.Context, id string, patch ProfilePatch) (User, error)`
  - `(*UserStore) ChangePassword(ctx context.Context, id, newPassword, keepSessionRawToken string) error`
  - `(*UserStore) Authenticate(ctx context.Context, identifier, password string) (User, error)` (username atau email, case-insensitive)
  - `(*SessionStore) Lookup` mengisi `User.Email`.
  - Validasi `ValidateUsername(string) (string, error)`, `ValidateEmail(string) (string, error)` (helper internal/exported).

- [ ] **Step 1: Tambah failing tests di `internal/auth/auth_test.go`**
  - `TestAuthenticateByUsernameOrEmail`: login dengan username mixed case, email mixed case, tolak disabled user.
  - `TestUpdateProfileValidationAndUniqueness`: tolak username dengan `@` / spasi / >64 char; tolak email invalid / `"Nama <a@b.com>"`; terima email valid dinormalisasi lowercase; kosongkan email → `NULL`; tolak duplicate username (`ErrDuplicateUsername`) dan duplicate email (`ErrDuplicateEmail`).
  - `TestVerifyUserPasswordAndChangePassword`: verifikasi password benar/salah; tolak password `< 8` char; `ChangePassword` mencabut session lain dan mempertahankan `keepSessionRawToken`, password lama gagal login, password baru berhasil login.
  - `TestSearchDirectoryOmitsEmail`: pastikan `DirectoryEntry` tidak memiliki `email`.
- [ ] **Step 2: Run test to verify RED**
  - Run: `go test -count=1 ./internal/auth/...`
  - Expected: FAIL (compile error: undefined methods/fields).
- [ ] **Step 3: Implement perubahan di `internal/auth/users.go` dan `internal/auth/sessions.go`**
  - Tambah `Email *string` ke `User` dan baca kolom `email` di `scanUser`, `Authenticate`, dan `SessionStore.Lookup`.
  - Terapkan validasi `username` di `CreateUser` & `UpdateProfile`, validasi `email` & `display_name` di `UpdateProfile`, `VerifyUserPassword`, `ChangePassword` (dalam transaksi `DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).
  - Update `Authenticate` agar mencocokkan `WHERE username = ? COLLATE NOCASE OR (email IS NOT NULL AND email != '' AND email = ? COLLATE NOCASE)`.
- [ ] **Step 4: Run test to verify GREEN**
  - Run: `go test -count=1 ./internal/auth/...`
  - Expected: PASS.

---

### Task 3: API endpoints `PATCH /api/auth/profile` & `POST /api/auth/password`

**Files:**
- Modify: `internal/api/server.go`
- Modify: `internal/api/handlers_auth.go`
- Test: `internal/api/api_test.go`

**Interfaces:**
- Consumes: `auth.ProfilePatch`, `auth.ErrDuplicateEmail`, `(*auth.UserStore).VerifyUserPassword`, `(*auth.UserStore).UpdateProfile`, `(*auth.UserStore).ChangePassword`, `s.sessions.ReadCookie(r)`.
- Produces:
  - `PATCH /api/auth/profile` → `200 authSessionResponse` | `400` | `403` | `409` | `429`
  - `POST /api/auth/password` → `200 {"ok":true}` | `400` | `403` | `429`
  - `POST /api/auth/login` menerima username atau email di field `username`.
  - Rate limiter `pwRL` (per `userID`) dan `pwIPRL` (per IP) di `server`.

- [ ] **Step 1: Tambah failing tests di `internal/api/api_test.go`**
  - `TestAuthProfileUpdateAndLoginByEmail`:
    - Unauth → `401`.
    - Ubah `display_name` saja tanpa `current_password` → `200`.
    - Ubah `username`/`email` tanpa `current_password` → `403`.
    - Ubah `email` dengan `current_password` salah → `403` (bukan `401`).
    - Ubah `email` valid + password benar → `200`, login pakai email huruf besar berhasil, `/api/users/directory` tidak mengekspos `email`.
    - Ubah `username` mengandung `@` → `400`.
    - Duplikat `username` / `email` → `409`.
    - Email `""` menghapus email (`null`).
    - Audit log mencatat `auth.profile.update`.
  - `TestAuthPasswordChangeKeepsCurrentSession`:
    - Buat 2 sesi (desktop & mobile).
    - Password saat ini salah → `403`.
    - Password baru `< 8` char → `400`.
    - Ganti password sukses → `200`, sesi desktop masih bisa `GET /api/auth/me` (`200`), sesi mobile `401`.
    - Audit log mencatat `auth.password.change` tanpa membocorkan plaintext password.
  - `TestAuthProfilePasswordRateLimit`: salah password berulang → `429`.
- [ ] **Step 2: Run test to verify RED**
  - Run: `go test -count=1 ./internal/api -run "TestAuthProfile|TestAuthPassword"`
  - Expected: FAIL (`404`/`405`).
- [ ] **Step 3: Implement rate limiters di `server.go` dan handlers di `handlers_auth.go`**
  - Daftarkan `PATCH /api/auth/profile` dan `POST /api/auth/password`.
  - `handleUpdateProfile`: cek auth, deteksi apakah `username` atau `email` berubah dari nilai saat ini (setelah normalisasi trim/lowercase). Hanya jika berubah: cek `pwRL`/`pwIPRL`, verifikasi `current_password`, jika salah catat audit `fail` dan kembalikan `403 "invalid current password"`. Reset `pwRL` bila sukses. Panggil `s.users.UpdateProfile`, catat audit `auth.profile.update`, kembalikan `authSessionResponse`.
  - `handleChangePassword`: cek auth, validasi `len(new_password) >= 8`, cek `pwRL`/`pwIPRL`, verifikasi `current_password` (salah → `403`), panggil `s.users.ChangePassword(ctx, u.ID, body.NewPassword, s.sessions.ReadCookie(r))`, reset `pwRL`, catat audit `auth.password.change`, kembalikan `{"ok":true}`.
- [ ] **Step 4: Run Go test suite**
  - Run: `go test -count=1 ./...`
  - Expected: PASS (selain 3 tes symlink Windows yang memang di-skip).

---

### Task 4: Frontend — Types, API client, `LoginView`, `AppShell`, `ProfileView`, `App`, `AdminView`

**Files:**
- Modify: `web/src/types.ts`
- Modify: `web/src/lib/api.ts`
- Modify: `web/src/components/views/LoginView.tsx`
- Modify: `web/src/components/layout/AppShell.tsx`
- Create: `web/src/components/views/ProfileView.tsx`
- Modify: `web/src/App.tsx`
- Modify: `web/src/components/views/AdminView.tsx`

- [ ] **Step 1: Update `web/src/types.ts` dan `web/src/lib/api.ts`**
  - Tambah `email: string | null` pada `User`, tambah `UpdateProfileInput` dan `ChangePasswordInput`.
  - Tambah `api.updateProfile` dan `api.changePassword`.
- [ ] **Step 2: Update `web/src/components/views/LoginView.tsx`**
  - Label & placeholder: `Username atau email`, pesan error 401: `"Username/email atau kata sandi salah."`, pesan validasi kosong: `"Masukkan username atau email dan kata sandi."`.
- [ ] **Step 3: Update `web/src/components/layout/AppShell.tsx`**
  - Tambah `"profile"` pada `AppRouteKey`.
  - Di menu avatar header, tambahkan tombol **`Kelola Profil`** (icon `UserCog` / `User`, memanggil `onNavigate("/profile")`) di atas **`Keluar`**.
- [ ] **Step 4: Buat `web/src/components/views/ProfileView.tsx`**
  - Menampilkan ringkasan akun (inisial, display name, peran badge, `@username`, email jika ada atau `"Belum diatur"`, penggunaan penyimpanan).
  - Form 1 (**Info Profil**): `display_name`, `username` (helper text: tanpa spasi dan `@`), `email` (opsional, untuk login juga). Kolom `current_password` muncul & wajib diisi ketika `username` atau `email` berbeda dari nilai tersimpan (juga mendukung toggle tampil/sembunyikan password). Saat simpan sukses: update cache `["auth", "me"]` + toast `"Profil berhasil diperbarui."`.
  - Form 2 (**Ubah Kata Sandi**): `current_password`, `new_password` (min 8 karakter), `confirm_password` (harus cocok), tombol tampil/sembunyikan password. Keterangan singkat bahwa sesi di perangkat lain akan keluar otomatis sementara perangkat ini tetap masuk. Saat simpan sukses: reset form + toast `"Kata sandi berhasil diperbarui."`.
  - Terapkan `autocomplete` yang sesuai (`name`, `username`, `email`, `current-password`, `new-password`).
- [ ] **Step 5: Sambungkan route `/profile` di `web/src/App.tsx` dan filter audit di `web/src/components/views/AdminView.tsx`**
  - `routeKeyFromPathname("/profile") === "profile"` → render `<ProfileView session={session} onNavigate={navigate} />`.
  - Tambah `auth.profile.update` dan `auth.password.change` ke `AUDIT_ACTION_OPTIONS` di `AdminView.tsx`.
- [ ] **Step 6: Verify frontend typecheck & build + backend vet/test**
  - Run: `cd web && npm run typecheck && npm run build`
  - Run: `go vet ./... && go test -count=1 ./...`
  - Expected: 0 error, semua test PASS.

---

### Task 5: Antislop Audit (`AFTER`) & Laporan Verifikasi

- [ ] **Step 1:** Karena user memilih mode `antislop: AFTER`, buat daftar temuan audit bernomor terhadap UI `/profile` & perubahan `LoginView`/`AppShell` (tanpa mengubah file sebelum user memilih nomor yang mau diperbaiki) di `anti-slop/audit-001-2026-12-29.md`.
- [ ] **Step 2:** Pastikan `git status` & `git diff --stat` rapi dan sajikan ringkasan hasil + bukti verifikasi.
