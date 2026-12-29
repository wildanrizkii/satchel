# `satchel` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build **`satchel`**, a lightweight self-hosted Google-Drive-style web file manager compiled into a single static Go binary (`CGO_ENABLED=0`) with embedded React 19 UI, pure-Go SQLite metadata, plain on-disk storage, two-mode sharing (`token` / `users`), chunked uploads for Cloudflare Tunnel, and dual HTTP LAN/Tailscale + HTTPS support.

**Architecture:** Standalone repository at `E:\Projects\satchel` running as a non-root Linux user separate from `lantern` (linked via `lantern` Quick Link only). Disk (`files/users/<owner_id>/...`) is the source of truth for file bytes, confined via Go 1.24 `os.Root`. Pure-Go SQLite (`modernc.org/sqlite`, WAL mode, single-writer pool) stores users, sessions, shares, upload sessions, trash records, settings, and audit logs. Frontend (Vite 7 + React 19 + TypeScript + Tailwind CSS v4) is embedded into the binary with `//go:embed all:web/dist`.

**Tech Stack:** Go `1.24+` (stdlib + `modernc.org/sqlite`), Vite 7, React 19, TypeScript, Tailwind CSS v4, Radix UI, TanStack Query, Lucide icons, Sonner, self-hosted `Inter` & `Spline Sans Mono`.

**Spec:** [satchel-design.md](file:///C:/Users/Web%20Dev/.gemini/antigravity/brain/40033805-88b5-4f65-96a8-f8e06afb3038/satchel-design.md) *(copied into `E:\Projects\satchel\docs\superpowers\specs\2026-12-29-satchel-design.md` in Task 1)*

## Global Constraints

- Single static binary: `CGO_ENABLED=0`, builds cleanly for both `linux/arm64` (ZTE B860H) and `linux/amd64`.
- Go backend dependencies: stdlib + `modernc.org/sqlite` only (keep binary lean; no CGo).
- Default listen port: `:8096` (non-conflicting with `lantern`'s `:8095`).
- Non-root isolation: process only touches `SATCHEL_DATA_DIR`; zero access to Docker, `systemctl`, `smartctl`, or `lantern` data.
- Default chunk size: `8 MB` (`SATCHEL_CHUNK_MB=8`), safe under Cloudflare Tunnel's `100 MB` request body limit; never buffer entire files in RAM.
- Dual-mode cookies: `SATCHEL_COOKIE_SECURE=auto|1|0` (default `auto` — sets `Secure` on TLS or trusted-proxy `X-Forwarded-Proto: https`; works on plain HTTP LAN/Tailscale).
- Exact CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'`.
- Active user files (`.html`, `.htm`, `.xhtml`, `.svg`, `.xml`, `.js`, `.mjs`) are never rendered inline as executable content (`Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`, or `text/plain; charset=utf-8` in preview).
- `users.quota_bytes`: `NULL` = follow global `default_quota_bytes`, `-1` = unlimited, `0` = read-only (no upload), `>0` = explicit byte limit.
- Token-mode share defaults: `max_upload_bytes` defaults to `SATCHEL_SHARE_MAX_UPLOAD_GB` (`5 GB`), `max_file_size_bytes` defaults to `2 GB`.
- Trash retention default: `30` days (`SATCHEL_TRASH_DAYS`).
- Search v1: bounded live walk inside `os.Root` (max `500` results, `5s` context timeout).
- `shares.download_count`: incremented only on explicit full downloads / ZIP downloads, never on `Range` `206` preview streaming.
- UI quality: WCAG 2.2 AA, mobile-first responsive, light/dark mode, plain human copy (no AI slop, no generic purple neon gradients, no redundant code comments).

## Review Focus

1. **Path traversal & symlink escape across API and share subpaths** (`../`, `..\`, leading `/`, symlink pointing outside `files/users/<owner_id>`, or subpath escaping a shared directory) → rejected with `400`/`403` and zero file leakage (tested in Tasks 3 & 5).
2. **Moving or copying a folder into itself or a descendant** (`/docs` → `/docs/sub`) → rejected cleanly without recursion or partial move (tested in Task 3).
3. **Anonymous `uploader` token link probing non-upload endpoints or listing files** → returns `403 Forbidden`; drop-box upload succeeds without exposing existing folder entries (tested in Task 6).
4. **Spoofed `CF-Connecting-IP` / `X-Forwarded-Proto` from untrusted peers AND `Range` `206` video streaming hitting `max_downloads`** → untrusted headers ignored; `206` preview requests do not increment `download_count` (tested in Tasks 2 & 6).
5. **Active-content XSS, fake PDFs & concurrent/over-quota chunked uploads** → `.svg`/`.html` forced to attachment or `text/plain`, fake `.pdf` missing `%PDF-` magic bytes blocked from inline iframe, and concurrent uploads cannot bypass `max_upload_bytes` or user quota (tested in Tasks 4 & 6).

---

## File Structure

```text
E:\Projects\satchel\
├── go.mod / go.sum
├── .gitignore
├── main.go                          # Bootstrap, background cleanup loop, embed web/dist
├── docs/superpowers/                # Copied spec & implementation plan
├── internal/
│   ├── config/config.go             # Env var parsing & validation
│   ├── db/db.go                     # SQLite WAL init, migrations (user_version)
│   ├── audit/audit.go               # Audit log writer & paginated reader
│   ├── auth/
│   │   ├── password.go              # PBKDF2-SHA256 hashing & verification
│   │   ├── users.go                 # User CRUD, bootstrap admin, directory autocomplete
│   │   ├── sessions.go              # Session store (SHA-256 token hash), cookie helper
│   │   ├── proxy.go                 # TrustedProxies IP/scheme resolution & CSRF check
│   │   └── ratelimit.go             # Sliding-window per-IP rate limiter
│   ├── storage/
│   │   ├── root.go                  # Per-owner os.Root confinement & path validation
│   │   ├── files.go                 # List, stat, mkdir, rename, move, copy, bounded search, disk usage
│   │   ├── preview.go               # Safe MIME classification, %PDF- magic byte check, ZIP streaming
│   │   ├── trash.go                 # Soft delete, restore, permanent delete, purge expired
│   │   └── uploads.go               # Chunked upload init/write/complete/resume/cleanup
│   ├── shares/shares.go             # Unified token/users share CRUD, ACL checks, path sync on move/trash
│   └── api/
│       ├── server.go                # Router registration, middleware, CSP, deadlines
│       ├── handlers_auth.go         # Login, logout, me, directory autocomplete
│       ├── handlers_files.go        # Drive browse/search/mutate/download/preview/trash/uploads
│       ├── handlers_shares.go       # Authenticated share management + public/gated /api/s/{token}
│       └── handlers_admin.go        # Admin users, quota recalc, settings, audit
├── web/                             # Vite 7 + React 19 + TypeScript + Tailwind CSS v4
│   ├── index.html, package.json, tsconfig.json, vite.config.ts
│   └── src/
│       ├── main.tsx, App.tsx, index.css, types.ts
│       ├── lib/{api.ts, uploader.ts, format.ts}
│       └── components/
│           ├── layout/AppShell.tsx
│           ├── ui/{Button,Dialog,Input,Select,Badge,Switch,Skeleton,Toaster}.tsx
│           ├── features/{PreviewModal,ShareDialog,UploadTray,FileContextModals}.tsx
│           └── views/{LoginView,DriveView,SharedWithMeView,SharedByMeView,TrashView,PublicShareView,AdminView}.tsx
└── deploy/
    ├── satchel.service              # Non-root systemd unit
    ├── satchel.env.example          # Env config template
    └── README.md                    # Setup, Cloudflare Tunnel, Caddy/Nginx, lantern Quick Link
```

---

### Task 1: Project Scaffold, Config & SQLite Schema

**Files:**
- Create: `E:\Projects\satchel\go.mod`, `.gitignore`
- Create: `E:\Projects\satchel\internal\config\config.go`, `config_test.go`
- Create: `E:\Projects\satchel\internal\db\db.go`, `db_test.go`
- Copy spec & plan into `E:\Projects\satchel\docs\superpowers\`

**Interfaces:**
- Produces:
  - `config.Config` struct with `ListenAddr`, `DataDir`, `CookieSecure` (`"auto"|"1"|"0"`), `TrustedProxies []net.IPNet`, `AllowedOrigins []string`, `AdminUser`, `AdminPassword`, `AllowSetup bool`, `BaseURL`, `ChunkBytes int64`, `ShareMaxUploadBytes int64`, `ShareMaxFileBytes int64`, `TrashDays int`
  - `config.Load() (config.Config, error)` and `config.ParseTrustedProxies([]string) ([]net.IPNet, error)`
  - `db.Open(dataDir string) (*db.DB, error)` wrapping `*sql.DB` with WAL mode, `busy_timeout=5000`, `foreign_keys=ON`, `SetMaxOpenConns(1)`, and idempotent `user_version=1` schema migration for `users`, `sessions`, `shares`, `share_users`, `upload_sessions`, `trash_items`, `audit_logs`, `settings`.
  - Directory bootstrap inside `db.Open`: ensures `files/users`, `uploads`, `trash` exist under `dataDir` with `0750`.

- [ ] **Step 1: Initialize `E:\Projects\satchel` repo and copy spec/plan docs**
  Create `E:\Projects\satchel`, run `git init`, create `.gitignore` (`dist/`, `data/`, `web/node_modules/`, `web/dist/`, `*.db*`, `.env`), create `go.mod` (`module satchel`, `go 1.24`), and copy `satchel-design.md` and `satchel-implementation-plan.md` into `docs/superpowers/`.

- [ ] **Step 2: Write failing tests for `config.Load` and `db.Open`**
  - `TestConfigDefaults`: asserts `ListenAddr == ":8096"`, `CookieSecure == "auto"`, `ChunkBytes == 8*1024*1024`, `ShareMaxUploadBytes == 5*1024*1024*1024`, `ShareMaxFileBytes == 2*1024*1024*1024`, `TrashDays == 30`.
  - `TestConfigInvalidCookieSecure`: returns error for invalid value `"yes"`.
  - `TestDBOpenCreatesSchemaAndWAL`: opens temp dir, verifies all 8 tables exist, `PRAGMA journal_mode` equals `"wal"`, `PRAGMA foreign_keys` equals `1`, and reopening is idempotent.

- [ ] **Step 3: Run tests to verify failure**
  Run: `go test ./internal/config ./internal/db -v`
  Expected: FAIL (packages not implemented).

- [ ] **Step 4: Implement `internal/config/config.go` and `internal/db/db.go`**
  Fetch `modernc.org/sqlite` (`go get modernc.org/sqlite`), implement `config.Load()` and `db.Open(dataDir)` with the exact table columns from spec Section 5.3 (including `users.quota_bytes` nullable INTEGER, `shares.max_upload_bytes`, `shares.max_file_size_bytes`, `shares.uploaded_bytes`).

- [ ] **Step 5: Run tests to verify pass**
  Run: `go test ./internal/config ./internal/db -v`
  Expected: PASS.

- [ ] **Step 6: Commit**
  `git add . && git commit -m "chore: scaffold satchel config and sqlite schema"`

---

### Task 2: Auth, Sessions, TrustedProxies, Dual-Mode Cookies, CSRF, Rate Limiter & Audit

**Files:**
- Create: `internal/audit/audit.go`, `audit_test.go`
- Create: `internal/auth/password.go`, `users.go`, `sessions.go`, `proxy.go`, `ratelimit.go`
- Create: `internal/auth/auth_test.go`

**Interfaces:**
- Consumes: `*db.DB`, `config.Config`
- Produces:
  - `audit.Logger`: `Record(ctx, Entry)` and `List(ctx, filter) ([]Entry, int, error)`
  - `auth.HashPassword(plain string) (kdf string, saltHex string, hashHex string, err error)` and `auth.VerifyPassword(plain, kdf, saltHex, hashHex string) bool` (PBKDF2-SHA256, 100,000 iterations, 32-byte salt, `subtle.ConstantTimeCompare`)
  - `auth.User`, `auth.UserStore`: `BootstrapAdmin(ctx, username, password string) error`, `CreateUser(...)`, `UpdateUser(...)`, `DeleteUser(...)`, `Authenticate(ctx, username, password string) (*User, error)`, `GetByID(ctx, id string) (*User, error)`, `ListAll(ctx) ([]User, error)`, `SearchDirectory(ctx, query string, excludeID string, limit int) ([]DirectoryEntry, error)` (returns only `{id, username, display_name}` for active non-disabled users), `UpdateUsedBytesDelta(ctx, userID string, delta int64) error`, `SetUsedBytes(ctx, userID string, total int64) error`
  - `auth.SessionStore`: `Create(ctx, userID, ip, ua string) (rawToken string, exp time.Time, err error)`, `Lookup(ctx, rawToken string) (*User, error)`, `Delete(ctx, rawToken string) error`, `PurgeExpired(ctx) error`, `SetCookie(w, r, rawToken, exp)`, `ClearCookie(w, r)`
  - `auth.ClientIP(r *http.Request, trusted []net.IPNet) string` (checks `CF-Connecting-IP` then right-to-left `X-Forwarded-For` ONLY if `RemoteAddr` is in `trusted`)
  - `auth.EffectiveScheme(r *http.Request, trusted []net.IPNet) string` (`"https"` or `"http"`)
  - `auth.ShouldSetSecureCookie(mode string, r *http.Request, trusted []net.IPNet) bool`
  - `auth.IsSameOrigin(r *http.Request, trusted []net.IPNet, allowedOrigins []string) bool`
  - `auth.RateLimiter`: `Allow(key string) bool`, `RecordFailure(key string)`, `Reset(key string)`

- [ ] **Step 1: Write failing tests in `audit_test.go` and `auth_test.go`**
  - `TestPasswordHashAndVerify`: wrong password fails, right password passes, unique salt per hash.
  - `TestBootstrapAdminIdempotent`: creates admin once when `users` is empty; does not overwrite on second call.
  - `TestSearchDirectoryExcludesDisabledAndHidesSecrets`: returns only `{id, username, display_name}` for active users matching substring.
  - `TestSessionCookieDualMode`: with `mode="auto"`, plain HTTP LAN request yields `Secure=false`; request from trusted `127.0.0.1` with `X-Forwarded-Proto: https` yields `Secure=true`; spoofed `X-Forwarded-Proto: https` from untrusted `203.0.113.9` yields `Secure=false`.
  - `TestClientIPIgnoresSpoofedHeadersFromUntrustedPeer`: verifies `CF-Connecting-IP` and `X-Forwarded-For` are ignored unless `RemoteAddr` is in `trusted`.
  - `TestCSRFAllowsSameEffectiveOriginAndAllowlist`: allows matching `https://satchel.example.com` behind trusted proxy and `http://192.168.1.10:8096` on LAN; rejects `https://evil.example`.
  - `TestRateLimiterBlocksAfterMaxAttempts` and `TestAuditRecordAndPaginate`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `go test ./internal/audit ./internal/auth -v`
  Expected: FAIL.

- [ ] **Step 3: Implement `internal/audit` and `internal/auth`**
  Keep session token hashes strictly SHA-256 hex in DB; cap rate-limiter map size (`2048` keys) with lazy pruning.

- [ ] **Step 4: Run tests to verify pass**
  Run: `go test ./internal/audit ./internal/auth -v`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add internal/audit internal/auth && git commit -m "feat: add auth, dual-mode sessions, csrf, rate limiter, and audit"`

---

### Task 3: `os.Root`-Confined Storage Engine, Preview Classifier & Trash

**Files:**
- Create: `internal/storage/root.go`, `files.go`, `preview.go`, `trash.go`
- Create: `internal/storage/storage_test.go`

**Interfaces:**
- Consumes: `*db.DB`, `dataDir string`
- Produces:
  - `storage.Manager` (`NewManager(db *db.DB, dataDir string) *Manager`)
  - `storage.CleanRelPath(p string) (string, error)` (rejects `..`, backslashes escaping, null bytes, leading drive letters; normalizes to forward-slash relative path, `""` for root)
  - `storage.ValidateEntryName(name string) error` (single path segment, non-empty, no `/`, `\`, `..`, null)
  - `(*Manager).OpenUserRoot(ownerID string) (*os.Root, string, error)` (ensures `files/users/<ownerID>` exists and opens `os.Root`)
  - `(*Manager).List(ctx, ownerID, relPath, sortBy, sortDir string) ([]FileEntry, error)`
  - `(*Manager).Stat(ctx, ownerID, relPath string) (FileEntry, error)`
  - `(*Manager).Mkdir(ctx, ownerID, parentRel, name string) (string, error)`
  - `(*Manager).Rename(ctx, ownerID, relPath, newName string) (newRel string, err error)`
  - `(*Manager).Move(ctx, ownerID, srcRel, destDirRel string) (newRel string, err error)` (rejects move into self/descendant)
  - `(*Manager).Copy(ctx, ownerID, srcRel, destDirRel string) (newRel string, bytesAdded int64, err error)`
  - `(*Manager).Search(ctx, ownerID, baseRel, query string, maxResults int, timeout time.Duration) ([]FileEntry, bool, error)` (returns `truncated bool`)
  - `(*Manager).CalcUserUsage(ownerID string) (int64, error)`
  - `(*Manager).MoveToTrash(ctx, ownerID, relPath, deletedByUserID string, retentionDays int) (TrashItem, int64, error)`
  - `(*Manager).RestoreTrash(ctx, ownerID, trashID string) (restoredRel string, sizeDelta int64, err error)`
  - `(*Manager).DeleteTrashPermanent(ctx, ownerID, trashID string) error`
  - `(*Manager).PurgeExpiredTrash(ctx) (int, error)`
  - `storage.ClassifyPreview(name string, firstBytes []byte) PreviewInfo` (`kind`: `"image"|"video"|"audio"|"pdf"|"text"|"download"`, `contentType`, `forceAttachment`, `isValidPDF` checking `%PDF-` magic bytes)
  - `(*Manager).StreamZip(ctx, ownerID string, relPaths []string, w io.Writer) error`

- [ ] **Step 1: Write failing tests in `internal/storage/storage_test.go`**
  - `TestCleanRelPathRejectsTraversal`: `"../secret"`, `"a/../../b"`, `"..\\etc"`, `"\x00"` return errors.
  - `TestOpenUserRootBlocksSymlinkEscape`: creates a symlink inside user dir pointing to outside temp file; verifies `Stat`/`Open` fails.
  - `TestMoveRejectsIntoSelfOrDescendant`: moving `"docs"` into `"docs"` or `"docs/sub"` fails cleanly with zero mutation.
  - `TestSearchBoundedByLimitAndTimeout`: verifies `maxResults` truncates and sets `truncated=true`.
  - `TestTrashMoveRestoreAndConflictSuffix`: deletes `"notes.txt"`, recreates `"notes.txt"`, restores original → restored as `"notes (1).txt"`.
  - `TestClassifyPreviewSecurity`: `.html`, `.svg`, `.js`, `.xml` return `forceAttachment=true` (never executable inline); fake `evil.pdf` containing `<html>` returns `kind="download"`, `isValidPDF=false`; real `%PDF-1.7` returns `kind="pdf"`, `isValidPDF=true`.
  - `TestStreamZipIncludesNestedFiles`: unzips output and verifies contents.

- [ ] **Step 2: Run tests to verify failure**
  Run: `go test ./internal/storage -v`
  Expected: FAIL.

- [ ] **Step 3: Implement `root.go`, `files.go`, `preview.go`, `trash.go`**
  Use `os.Root` for every user-file operation; move/trash uses `os.Rename` with fallback copy+remove only if cross-device.

- [ ] **Step 4: Run tests to verify pass**
  Run: `go test ./internal/storage -v`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add internal/storage && git commit -m "feat: add os.Root confined storage engine, preview classifier, and trash"`

---

### Task 4: Chunked Upload Manager

**Files:**
- Create: `internal/storage/uploads.go`
- Create: `internal/storage/uploads_test.go`

**Interfaces:**
- Consumes: `*storage.Manager`, `*db.DB`, `*auth.UserStore`
- Produces:
  - `storage.UploadInitRequest`: `OwnerID`, `ShareID`, `DestRelPath`, `Filename`, `TotalSize int64`, `ChunkSize int64`, `ExpectedSHA256`, `CreatedByUserID`, `QuotaLimit *int64`, `ShareMaxUploadBytes *int64`, `ShareMaxFileBytes *int64`
  - `storage.UploadSession`: `ID`, `ChunkSize`, `TotalChunks`, `ReceivedChunks []int`, `ExpiresAt`, `DestRelPath`, `Filename`, `TotalSize`
  - `(*Manager).InitUpload(ctx, req) (UploadSession, error)` (atomically checks quota & share limits, reserves bytes or checks inside transaction)
  - `(*Manager).GetUploadSession(ctx, uploadID) (UploadSession, error)`
  - `(*Manager).WriteChunk(ctx, uploadID string, index int, r io.Reader) (int64, error)` (streams to `uploads/<uploadID>/chunk-<index>`, enforces exact max chunk size)
  - `(*Manager).CompleteUpload(ctx, uploadID string) (finalRel string, size int64, err error)` (verifies all chunks, streams assembly into temp file inside `os.Root`, checks total size + optional SHA-256, resolves conflict with `(1)` suffix, atomic rename, updates `users.used_bytes` & `shares.uploaded_bytes`, removes temp chunk dir)
  - `(*Manager).AbortUpload(ctx, uploadID string) error`
  - `(*Manager).CleanupExpiredUploads(ctx) (int, error)`

- [ ] **Step 1: Write failing tests in `internal/storage/uploads_test.go`**
  - `TestChunkedUploadEndToEndAndResume`: 3 chunks uploaded out of order, `GetUploadSession` reports received chunks, `CompleteUpload` reassembles exact bytes + verifies SHA-256 and deletes temp chunk dir.
  - `TestUploadConflictCreatesNumberedSuffix`: uploading `"report.pdf"` twice yields `"report.pdf"` and `"report (1).pdf"`.
  - `TestUploadRejectsQuotaExceededAndReadOnlyZero`: `quota_bytes=0` rejects upload; `quota_bytes=100` rejects `101`-byte upload; `quota_bytes=-1` allows upload.
  - `TestConcurrentUploadsRespectShareMaxUploadBytes`: two concurrent `InitUpload` requests whose combined size exceeds `shareMaxUploadBytes` allow only one.
  - `TestUploadRejectsSHA256Mismatch` and `TestCleanupExpiredUploadsDeletesTempDirs`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `go test ./internal/storage -run Upload -v`
  Expected: FAIL.

- [ ] **Step 3: Implement `internal/storage/uploads.go`**
  Track reserved bytes of active non-expired `upload_sessions` inside SQLite transactions during `InitUpload` so concurrent uploads cannot over-commit quota or `max_upload_bytes`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `go test ./internal/storage -v`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add internal/storage/uploads.go internal/storage/uploads_test.go && git commit -m "feat: add chunked upload manager with quota and share cap enforcement"`

---

### Task 5: Shares Engine & Path Synchronization

**Files:**
- Create: `internal/shares/shares.go`, `shares_test.go`

**Interfaces:**
- Consumes: `*db.DB`, `*storage.Manager`, `*auth.UserStore`
- Produces:
  - `shares.Mode` (`"token" | "users"`), `shares.Permission` (`"viewer" | "uploader" | "editor"`)
  - `shares.Share`, `shares.ShareUser`, `shares.ResolvedAccess` (`Share`, `EffectivePerm Permission`, `SubRelPath string` guaranteed contained within `target_rel_path`)
  - `shares.Service`:
    - `Create(ctx, req) (Share, error)` (generates 32-byte base64url token, hashes optional passcode, applies default `max_upload_bytes`/`max_file_size_bytes` for `token` mode)
    - `Update(ctx, ownerID, shareID, patch) (Share, error)`
    - `Revoke(ctx, ownerID, shareID) error`
    - `ListByOwner(ctx, ownerID) ([]Share, error)` (marks `broken=true` if target missing on disk, `trashed=true` if currently in Trash)
    - `ListWithUser(ctx, userID) ([]Share, error)` (`Shared with me`, excluding revoked/expired/trashed)
    - `GetByToken(ctx, token string) (Share, error)`
    - `VerifyPasscode(ctx, token, passcode string) (shareCookieVal string, err error)` and `CheckShareCookie(share Share, cookieVal string) bool`
    - `ResolveAccess(ctx, token string, user *auth.User, shareCookieVal string, subPath string) (ResolvedAccess, int, error)` (returns HTTP status `401`/`403`/`404`/`410` accurately)
    - `IncrementDownload(ctx, shareID string) error` (atomic check against `max_downloads` when set)
    - `SyncPathsOnMove(ctx, ownerID, oldRel, newRel string) error` (updates exact matches and prefix `oldRel + "/..."` in one transaction)

- [ ] **Step 1: Write failing tests in `internal/shares/shares_test.go`**
  - `TestUsersModeRejectsUnauthenticatedAndUnlistedUser`: unauth → `401`, wrong user → `403`, owner & listed user → `200`, `permission_override` respected.
  - `TestTokenModePasscodeExpiryAndRevoke`: passcode-protected link requires valid share cookie; expired/revoked link returns `410`/`404`.
  - `TestResolveAccessRejectsSubPathEscape`: `subPath="../secret"` returns `403` and cannot leave `target_rel_path`.
  - `TestSyncPathsOnMoveUpdatesExactAndChildren`: moving `"projects"` → `"archive/projects"` updates both `"projects"` and `"projects/a/b.txt"` shares without touching `"projects2"`.
  - `TestIncrementDownloadRespectsMaxDownloads`: third download fails once `max_downloads=2` is hit.

- [ ] **Step 2: Run tests to verify failure**
  Run: `go test ./internal/shares -v`
  Expected: FAIL.

- [ ] **Step 3: Implement `internal/shares/shares.go`**
  Sign share-unlock cookies with HMAC or store deterministic token hash bound to `share.id` + `passcode_hash` so changing/removing the passcode immediately invalidates old unlock cookies.

- [ ] **Step 4: Run tests to verify pass**
  Run: `go test ./internal/shares -v`
  Expected: PASS.

- [ ] **Step 5: Commit**
  `git add internal/shares && git commit -m "feat: add unified token and user-restricted shares engine"`

---

### Task 6: HTTP API Server, Security Headers, Streaming & SPA Embed

**Files:**
- Create: `internal/api/server.go`, `handlers_auth.go`, `handlers_files.go`, `handlers_shares.go`, `handlers_admin.go`
- Create: `internal/api/api_test.go`
- Create: `main.go` (embeds `web/dist`, runs background cleanup ticker for expired sessions/uploads/trash every 1 hour)
- Create: minimal placeholder `web/dist/index.html` (replaced by real Vite build in Task 7) so `go build` works immediately

**Interfaces:**
- Consumes: `config.Config`, `*db.DB`, `*auth.*`, `*storage.Manager`, `*shares.Service`, `*audit.Logger`
- Produces: complete REST API matching the endpoints in Plan File Structure, with:
  - Security headers + exact CSP from Global Constraints.
  - `http.ResponseController` per-request deadline extensions on upload chunk and download/ZIP streaming routes.
  - `POST /api/files/rename` and `POST /api/files/move` calling `shares.SyncPathsOnMove` atomically.
  - Explicit `GET /api/s/{token}/download` increments `download_count` only when not a `Range` `206` continuation (and checks `max_downloads`); `GET /api/s/{token}/preview` never increments `download_count`.
  - `uploader` permission on `/api/s/{token}`: only `GET /api/s/{token}` (metadata summary only, no file listing), `POST .../uploads`, `PUT .../uploads/{id}/chunks/{index}`, `POST .../uploads/{id}/complete`, optional `POST .../mkdir` — returns `403` on `list`, `download`, `preview`, `rename`, `move`, `delete`.

- [ ] **Step 1: Write failing API integration tests in `internal/api/api_test.go`**
  - `TestSecurityHeadersAndExactCSP`: checks `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, exact CSP header.
  - `TestUploaderDropBoxBlocksListDownloadPreviewDelete`: creates `token` share with `permission=uploader`; upload succeeds, `list`/`download`/`preview`/`delete` return `403`.
  - `TestRangePreviewDoesNotConsumeMaxDownloads`: creates `token` share with `max_downloads=1`, performs 3 `Range: bytes=0-10` requests to `/preview`, then verifies explicit `/download` succeeds once and the second `/download` is rejected (`429`/`403`).
  - `TestPreviewForcesAttachmentForActiveContent`: uploaded `xss.svg` and `evil.html` served with `Content-Disposition: attachment` + `nosniff`; fake `bad.pdf` not served inline as `application/pdf`.
  - `TestMoveSyncsShareAndTrashHidesShare`: moves shared folder, old share link still resolves to new location; moves to Trash, share link returns `404`; restores, share link works again.
  - `TestAdminEndpointsRequireAdminRole`: regular user receives `403` on `/api/admin/*`.
  - `TestDualModeLoginCookieLANAndHTTPS`: plain HTTP login sets cookie without `Secure`; trusted-proxy HTTPS login sets `Secure`.

- [ ] **Step 2: Run tests to verify failure**
  Run: `go test ./internal/api -v`
  Expected: FAIL.

- [ ] **Step 3: Implement `internal/api/*.go` and `main.go`**
  Wire graceful shutdown (`SIGTERM`/`SIGINT`), hourly cleanup goroutine (`PurgeExpired`, `CleanupExpiredUploads`, `PurgeExpiredTrash`), and SPA fallback routing serving `index.html` for non-`/api/` paths (including `/s/<token>`).

- [ ] **Step 4: Run full Go test suite**
  Run: `go test ./... -v`
  Expected: PASS across all packages.

- [ ] **Step 5: Commit**
  `git add internal/api main.go web/dist/index.html && git commit -m "feat: implement HTTP API server, security middleware, and SPA embed"`

---

### Task 7: Frontend Scaffold, Design System, Auth & Drive App Shell

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/vite.config.ts`, `web/index.html`, `web/public/favicon.svg`
- Create: `web/src/index.css`, `web/src/types.ts`, `web/src/main.tsx`, `web/src/App.tsx`
- Create: `web/src/lib/api.ts`, `web/src/lib/uploader.ts`, `web/src/lib/format.ts`
- Create: `web/src/components/ui/{Button,Dialog,Input,Select,Badge,Switch,Skeleton,Toaster}.tsx`
- Create: `web/src/components/layout/AppShell.tsx`
- Create: `web/src/components/views/LoginView.tsx`

**Interfaces:**
- Consumes: Task 6 HTTP API (`/api/*`)
- Produces:
  - `uploader.ts`: chunked upload queue (default `8 MB` chunks matching server `chunk_size`, per-chunk retry up to 3x, pause/cancel, progress callback, works for both `/api/uploads` and `/api/s/:token/uploads`).
  - `AppShell`: responsive desktop sidebar / mobile drawer with `My Drive`, `Shared with me`, `Shared by me`, `Trash`, `Admin` (admin only), storage quota bar, top search input, `+ Baru` button, light/dark toggle, user menu + logout.
  - Client routing supporting `/`, `/shared-with-me`, `/shared-by-me`, `/trash`, `/admin`, `/login?next=...`, and `/s/:token`.

- [ ] **Step 1: Scaffold Vite + React 19 + Tailwind v4 project and install deps**
  Install `@fontsource/inter`, `@fontsource/spline-sans-mono`, `@radix-ui/react-dialog`, `@radix-ui/react-select`, `@tanstack/react-query`, `lucide-react`, `sonner`, `clsx`, `tailwind-merge`. Configure Vite dev proxy `/api` → `http://127.0.0.1:8096`.

- [ ] **Step 2: Implement CSS tokens, UI primitives, `api.ts`, `uploader.ts`, `LoginView`, `AppShell`, and `App.tsx`**
  Clean warm-neutral Google-Drive-inspired aesthetic (zero AI slop, WCAG 2.2 AA contrast, clear focus rings, min 44px mobile touch targets, `tabular-nums` for file sizes & quotas).

- [ ] **Step 3: Run typecheck and build**
  Run: `cd web && npm run typecheck && npm run build`
  Expected: 0 TypeScript errors, clean `web/dist/` bundle.

- [ ] **Step 4: Commit**
  `git add web && git commit -m "feat(web): scaffold React 19 UI shell, design system, auth, and chunked uploader"`

---

### Task 8: Drive Views, Preview Modal & Share Dialog

**Files:**
- Create: `web/src/components/views/DriveView.tsx`
- Create: `web/src/components/views/SharedWithMeView.tsx`
- Create: `web/src/components/views/SharedByMeView.tsx`
- Create: `web/src/components/views/TrashView.tsx`
- Create: `web/src/components/features/PreviewModal.tsx`
- Create: `web/src/components/features/ShareDialog.tsx`
- Create: `web/src/components/features/UploadTray.tsx`
- Create: `web/src/components/features/FileContextModals.tsx` (New Folder, Rename, Move picker, Delete confirm)
- Modify: `web/src/App.tsx` (wire routes)

**Interfaces:**
- Consumes: `lib/api.ts`, `lib/uploader.ts`, `AppShell`
- Produces: complete Drive experience: breadcrumb navigation, drag-and-drop overlay, Grid/List toggle, sort controls, multi-select toolbar (ZIP download, move, trash), search results view, bottom-right upload progress tray, safe PreviewModal (image, video/audio range player, PDF same-origin iframe + mobile *Buka / Unduh PDF* fallback, monospace text/code viewer, safe attachment notice for HTML/SVG/unknown), and ShareDialog (two modes: `Khusus user tertentu` with debounced `/api/users/directory` autocomplete vs `Siapa pun dengan link bertoken`, permission selector `Viewer`/`Uploader`/`Editor`, optional passcode, expiry, `max_downloads`, `max_upload_bytes`, one-click copy link with HTTP clipboard fallback).

- [ ] **Step 1: Implement `UploadTray`, `FileContextModals`, and `PreviewModal`**
- [ ] **Step 2: Implement `ShareDialog` (both `token` & `users` modes with directory autocomplete)**
- [ ] **Step 3: Implement `DriveView`, `SharedWithMeView`, `SharedByMeView`, and `TrashView`, and wire into `App.tsx`**
- [ ] **Step 4: Run typecheck and build**
  Run: `cd web && npm run typecheck && npm run build`
  Expected: 0 errors, clean build.
- [ ] **Step 5: Commit**
  `git add web/src && git commit -m "feat(web): implement Drive views, preview modal, share dialog, and trash"`

---

### Task 9: Public/Gated Share View (`/s/:token`), Admin View, Deploy Docs & Full Verification

**Files:**
- Create: `web/src/components/views/PublicShareView.tsx`
- Create: `web/src/components/views/AdminView.tsx`
- Modify: `web/src/App.tsx` (wire `/s/:token` and `/admin`)
- Create: `deploy/satchel.service`, `deploy/satchel.env.example`, `deploy/README.md`

**Interfaces:**
- Consumes: `/api/s/{token}/*` and `/api/admin/*`
- Produces:
  - `PublicShareView`: standalone layout without private sidebar; handles `401` login redirect preserving `?next=/s/<token>`, `passcode` unlock form for protected `token` shares, drop-box upload-only view for `uploader`, browse/preview/download/manage view for `viewer`/`editor`, clear states for revoked/expired/`403`.
  - `AdminView`: tabs for *Users* (create, disable, reset password, edit quota `global`/`unlimited`/`read-only`/custom GB), *Storage & Settings* (disk usage recalc button, Trash retention days, default share caps), and *Audit Log* (paginated filterable table).
  - `deploy/`: non-root `satchel` user systemd unit, env template (`SATCHEL_COOKIE_SECURE=auto`, `SATCHEL_TRUSTED_PROXIES=127.0.0.1,::1`, `SATCHEL_ADDR=:8096`), Cloudflare Tunnel & Caddy/Nginx guide, and note to add `satchel` URL to `lantern` Quick Links.

- [ ] **Step 1: Implement `PublicShareView`, `AdminView`, and wire into `App.tsx`**
- [ ] **Step 2: Create `deploy/satchel.service`, `deploy/satchel.env.example`, and `deploy/README.md`**
- [ ] **Step 3: Build frontend and verify Go tests + cross-compilation**
  Run:
  ```powershell
  cd E:\Projects\satchel\web && npm run typecheck && npm run build && cd ..
  go test ./... -v
  $env:GOOS="linux"; $env:GOARCH="arm64"; $env:CGO_ENABLED="0"; go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-arm64 .
  $env:GOOS="linux"; $env:GOARCH="amd64"; $env:CGO_ENABLED="0"; go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-amd64 .
  ```
  Expected: All Go tests PASS, zero TS errors, both ARM64 and AMD64 static binaries built cleanly.
- [ ] **Step 4: Commit**
  `git add web/src deploy && git commit -m "feat: add public share view, admin view, and deploy templates"`
- [ ] **Step 5: Run end-to-end smoke check (local binary)**
  Start `satchel` against a temp `SATCHEL_DATA_DIR` on `127.0.0.1:8096` with bootstrap admin credentials, verify login, folder creation, chunked upload, preview, share link (`token` + `users` modes), Trash restore, and clean shutdown. Stop process and remove temp data dir.
