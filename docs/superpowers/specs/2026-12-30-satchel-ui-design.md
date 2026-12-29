# Cloudnest Full-Stack Integration Design

## Intent & Scope
Transform the existing `satchel` full-stack Go + SQLite + React/Vite application (`e:\Project\satchel`) into **Cloudnest**, a minimalist English-language SaaS Cloud Storage & File Management web application grounded in the 13 Stitch reference screens, while strictly adhering to:

1. **Simplified Design System**
   - Light-first neutral palette: `#FFFFFF` surface, `#F8FAFC` background, `#E5E7EB` hairline border, `#111827` primary text, `#6B7280` secondary text.
   - Single primary accent: `#2563EB` (`#1D4ED8` hover, `#EFF6FF` soft tint) for primary actions, active links/highlights, and focus indicators.
   - Semantic status colors (green `#16A34A`, amber `#D97706`, red `#DC2626`) restricted strictly to real status signals (Trash retention/deletion, quota thresholds, upload status), with no decorative rainbow badges or icons.
   - Modern Inter sans-serif typography, `tabular-nums` for all sizes/dates/quotas, and consistent 8px–12px rounded corners.
   - Full dark-mode slate theme support so `UserMenu` Light/Dark/System switching works seamlessly.

2. **Centralized Components & Zero-Bounce Motion**
   - Consistently reuse `web/src/components/ui/*` (`ActionMenu`, `Avatar`, `Badge`, `Button`, `Checkbox`, `Dialog`, `Input`, `PageHeader`, `PasswordInput`, `SearchInput`, `Select`, `Skeleton`, `StateBlock`, `Switch`, `Tabs`, `ThumbIcon`, `Toaster`, `TreeTable`, `UserMenu`, `ViewModeToggle`).
   - Do not add bounce or spring overshoot animations to any centralized component. Replace existing bounce/overshoot CSS curves in `web/src/index.css` and `search-input.module.css` with smooth deceleration (`cubic-bezier(0.2, 0, 0, 1)`, 120ms–180ms, color/opacity/slight translate only).
   - Keep integration customizations at page/feature/layout level without breaking centralized component interfaces.

3. **Explicit Exclusions**
   - **No 2FA** (omitted from Settings & Preferences; retain real Change Password, Active Sessions, and Danger Zone).
   - **No Subscription Plans / Upgrade Premium** (omitted from Storage page and sidebar storage summary).

## Architecture (Option 1 — Full-Stack Go + SQLite + React)

### Backend (`internal/db`, `internal/api`)
Extend SQLite schema to **v5** with:
- `file_comments`: per-file user comments (`owner_id`, `target_rel_path`, `author_user_id`, `body`, `created_at`).
- `workspace_invites`: pending/revoked member invites (`inviter_user_id`, `email`, `role`, `note`, `token`, `status`, `created_at`).
- `notifications`: user activity/notification feed (`user_id`, `actor_name`, `kind`, `message`, `target_path`, `target_name`, `read_at`, `created_at`).
- `photo_albums` & `photo_album_items`: user-created photo albums and file memberships.
- `user_preferences`: persisted workspace preferences (workspace name, job role, language, timezone, auto-sync, show file extensions, show suggested files, notification toggles).

New authenticated REST endpoints in `internal/api/handlers_cloudnest.go`:
- `GET /api/photos`, `POST /api/photos/albums`, `DELETE /api/photos/albums/{id}`, `POST /api/photos/albums/{id}/items`, `DELETE /api/photos/albums/{id}/items`
- `GET /api/files/comments`, `POST /api/files/comments`, `DELETE /api/files/comments/{id}`
- `GET /api/notifications`, `POST /api/notifications/read`
- `GET /api/workspace/members`, `POST /api/workspace/invites`, `DELETE /api/workspace/invites/{id}`
- `GET /api/auth/preferences`, `PUT /api/auth/preferences`

Existing endpoints (`/api/auth/*`, `/api/files/*`, `/api/uploads/*`, `/api/trash/*`, `/api/shares/*`, `/api/s/*`, `/api/storage/summary`, `/api/admin/*`) remain backward-compatible and tested.

### Frontend (`web/src/`)
- **App Shell**: 240px desktop sidebar / responsive mobile drawer with Cloudnest logo, user profile card, navigation (`All Files`, `Photos`, `Favorites`, `Shared Files`, `Trash`, `Settings`, plus `Admin` for admins), top-level folder shortcuts, and Storage summary card (without Upgrade CTA). Top bar with global `SearchInput`, Notifications bell with unread indicator, `+ Invite Member` primary button, and `UserMenu`.
- **9 Views**:
  1. `All Files` Dashboard (`/`): Greeting, My Folders grid, Suggested for You cards, My Files table with `All`/`Recent`/`Starred` tabs, search, sorting, bulk actions, drag-and-drop.
  2. `Photos` (`/photos`): Month-grouped photo gallery from real user images, album tabs, create album, star toggle, preview & share.
  3. `Favorites` (`/favorites`): Starred Folders cards + Starred Files table with category tabs (`All`, `Design`, `Media`, `Documents`) and search.
  4. `Shared Files` (`/shared`): Unified `All Shared`, `Shared with Me`, `Shared by Me`, `Public Links` tabs, access badges, copy link, manage/revoke.
  5. `Folder Detail` (`/?path=...`): Breadcrumbs, folder stats, Subfolders grid, Files in Folder table with category tabs & search.
  6. `Trash` (`/trash`): 30-day retention banner, type filter tabs, search, Restore, Restore All, Delete Forever, Empty Trash.
  7. `Storage` (`/storage`): Capacity summary card, restrained segmented usage bar, breakdown cards, Largest Files cleanup table (no subscription plans).
  8. `Settings & Preferences` (`/settings`): Account Profile, Workspace Preferences, Notifications toggles, Security (Change Password + Active Sessions, no 2FA), Danger Zone.
  9. `Notifications & Activity` (`/notifications`): `All Activity`, `Unread`, `Comments`, `Shares` filter tabs, `Mark All as Read`, Today/Earlier grouping, contextual actions.
- **4 Interactive Modals**:
  10. `PreviewModal` (media preview + zoom/navigation + File Details + persisted Comments).
  11. `ShareDialog` (add collaborators, role overrides, general access link, copy link).
  12. `UploadFilesModal` (destination folder picker, drag-and-drop zone, live chunked upload queue).
  13. `InviteMemberModal` (invite by email/role/note, workspace members & pending invites with revoke, copy workspace invite link).

## Design Dials (Antislop R-37)
Reading this as: B2B SaaS cloud storage workspace for product/design teams, in a crisp light-first minimalist style, dial **ENERGY 1 / RHYTHM 2 / MOTION 1**.
