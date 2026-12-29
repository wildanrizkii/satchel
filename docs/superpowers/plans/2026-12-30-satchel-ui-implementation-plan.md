# Cloudnest Full-Stack Implementation Plan

> **For agentic workers:** Implementing Option 1 (full-stack Go + SQLite + React/Vite) in `e:\Project\satchel` in English, excluding 2FA and Subscription Plans.

**Goal:** Deliver the complete Cloudnest SaaS Cloud Storage & File Management web application across all 9 views and 4 modals backed by Go + SQLite.

**Architecture:** Extend `internal/db` (schema v5) and `internal/api` (`handlers_cloudnest.go`) with TDD coverage, update `web/src/index.css` to the simplified Cloudnest light/dark tokens with zero-bounce transitions, reuse centralized `web/src/components/ui/*` components consistently, and implement all views and modals in English.

**Tech Stack:** Go 1.24+, SQLite (`modernc.org/sqlite`), React 19, TypeScript, Vite 7, Tailwind CSS v4, TanStack Query v5, Radix UI, Lucide Icons, Sonner.

**Spec:** `docs/superpowers/specs/2026-12-30-cloudnest-design.md`

## Global Constraints
- Palette: `#FFFFFF` surface, `#F8FAFC` background, `#E5E7EB` borders, `#111827` primary text, `#6B7280` secondary text, `#2563EB` single primary accent, semantic-only status colors.
- Zero bounce/overshoot animations anywhere; smooth color/opacity/slight-shift transitions only (120ms–180ms).
- Reuse `web/src/components/ui/*` without breaking centralized component structure.
- English UI copy; no em dashes (`—`); no 2FA; no subscription plans or Upgrade Premium CTAs.

---

### Task 1: Schema v5 & Cloudnest Go Backend Endpoints (TDD)
- [ ] Write failing Go tests in `internal/api/cloudnest_test.go` covering:
  - `GET /api/photos` + album CRUD (`POST/DELETE /api/photos/albums`, add/remove photo items)
  - `GET/POST/DELETE /api/files/comments` (with author metadata and notification generation)
  - `GET /api/notifications` + `POST /api/notifications/read` (single & mark-all-read)
  - `GET /api/workspace/members` + `POST/DELETE /api/workspace/invites` + invite link persistence
  - `GET/PUT /api/auth/preferences`
- [ ] Add schema v5 tables in `internal/db/db.go`.
- [ ] Implement `internal/api/handlers_cloudnest.go`, register routes in `internal/api/server.go`, and localize storage category labels in `internal/api/handlers_features.go`.
- [ ] Run `go test -count=1 ./...` and confirm all tests PASS.

### Task 2: Design Tokens, Typography, Non-Bounce Transitions, and UI Localization
- [ ] Update `web/index.html` (`lang="en"`, `<title>Cloudnest</title>`, `<meta name="color-scheme" content="light dark">`).
- [ ] Update `web/src/index.css` with simplified Cloudnest light/dark tokens (`#FFFFFF`, `#F8FAFC`, `#E5E7EB`, `#111827`, `#6B7280`, `#2563EB`), replace bounce toast keyframes & overshoot `.tab-indicator` with smooth non-bounce curves, add `overscroll-behavior: contain` on dialogs.
- [ ] Update `web/src/components/ui/search-input.module.css` easing from overshoot to smooth deceleration, and localize hardcoded Indonesian text in `web/src/lib/format.ts` and `web/src/components/ui/*` (without changing component APIs or structure).
- [ ] Extend `web/src/types.ts` and `web/src/lib/api.ts` for the new Cloudnest endpoints.

### Task 3: Cloudnest App Shell, Logo, and Routing
- [ ] Create `web/src/components/layout/CloudnestLogo.tsx`.
- [ ] Update `web/src/components/layout/AppShell.tsx` to match Cloudnest's 240px sidebar (logo, user profile card, All Files / Photos / Favorites / Shared Files / Trash / Settings / Admin nav, folder shortcuts, Storage card without Upgrade CTA) and top bar (global search, Notifications bell with unread badge, `+ Invite Member` button, `UserMenu`).
- [ ] Update `web/src/App.tsx` routes (`/`, `/photos`, `/favorites`, `/shared`, `/trash`, `/storage`, `/settings`, `/notifications`, `/admin`, `/login`, `/s/:token`) and global modal triggers (`UploadFilesModal`, `InviteMemberModal`).

### Task 4: Implement Interactive Modals (4 Modals)
- [ ] Upgrade `web/src/components/features/PreviewModal.tsx` with zoom/navigation controls, File Details metadata, star toggle, and real persisted Comments panel.
- [ ] Localize & refine `web/src/components/features/ShareDialog.tsx` into the Cloudnest Share File & Permissions modal.
- [ ] Create `web/src/components/features/UploadFilesModal.tsx` (destination folder picker, drag-and-drop zone, live queue wired to `UploadQueue`).
- [ ] Create `web/src/components/features/InviteMemberModal.tsx` (email + role + note, active members & pending invites with revoke, copy invite link).
- [ ] Localize `web/src/components/features/FileContextModals.tsx` and `UploadTray.tsx`.

### Task 5: Implement All 9 Cloudnest Pages
- [ ] Upgrade `web/src/components/views/DriveView.tsx` for both **All Files (Dashboard)** (greeting, My Folders grid, Suggested for You, My Files table with `All`/`Recent`/`Starred` tabs & filter) and **Folder Detail** (breadcrumb, folder stats, Subfolders grid, Files in Folder table with category tabs).
- [ ] Create `web/src/components/views/PhotosView.tsx` (chronological month-grouped gallery, album filter tabs, New Album modal, star toggle, share & preview).
- [ ] Upgrade `web/src/components/views/StarredView.tsx` into **Favorites** (Starred Folders cards + Starred Files table with category tabs & filter).
- [ ] Create `web/src/components/views/SharedFilesView.tsx` (unified `All Shared`, `Shared with Me`, `Shared by Me`, `Public Links` tabs, access badges, copy link, manage/revoke).
- [ ] Upgrade `web/src/components/views/TrashView.tsx` (30-day retention banner, type filter tabs, search, Restore, Restore All, Delete Forever, Empty Trash).
- [ ] Upgrade `web/src/components/views/StorageView.tsx` (restrained storage summary card, category breakdown cards, Largest Files cleanup table — no subscription plans).
- [ ] Create `web/src/components/views/SettingsView.tsx` (Account Profile, Workspace Preferences, Notifications toggles, Password Change + Active Sessions, Danger Zone — no 2FA).
- [ ] Create `web/src/components/views/NotificationsView.tsx` (All Activity / Unread / Comments / Shares tabs, Mark All as Read, Today/Earlier sections, contextual action buttons).
- [ ] Localize `LoginView.tsx`, `AdminView.tsx`, `PublicShareView.tsx` to English + Cloudnest branding.

### Task 6: Verification & Antislop AFTER Audit
- [ ] Run `go vet ./...`, `go test -count=1 ./...`, `npm --prefix web run typecheck`, `npm --prefix web run build`, and `go build`.
- [ ] Start the compiled server and verify interactive flows across desktop & mobile breakpoints in the browser (checking console errors, tabs, search, toggles, modals, responsive drawer).
- [ ] Write `anti-slop/audit-002-2026-12-30.md` (Mode AFTER) and report the Delivery Gate status.
