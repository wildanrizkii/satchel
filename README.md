<p align="center">
  <img src="web/public/favicon.svg" alt="satchel logo" width="64" height="64" />
</p>

<h1 align="center">satchel</h1>

<p align="center">
  Self-hosted single-binary cloud storage &amp; file sharing workspace for Linux (Armbian / Ubuntu / Debian).
</p>

`satchel` embeds a Vite + React 19 UI and a pure-Go SQLite database (`modernc.org/sqlite`) directly into a single static Go binary (`CGO_ENABLED=0`), so the server needs no Node.js runtime, no external database, and no reverse proxy to run. Tested 24/7 on a ZTE B860H AArch64 TV box alongside `lantern`.

## Features

- **All Files & Folder Navigation**: Dashboard with folder grid, compact Suggested for You cards, animated path breadcrumbs, sortable/filterable file tables, multi-select ZIP downloads, drag-and-drop move, copy, rename, and delete.
- **Resumable Chunked Uploads**: Interactive `FileDropzone` modal with clipboard paste, live per-file progress, image thumbnails, retry/abort controls, folder upload support, and a background upload tray (`SATCHEL_CHUNK_MB`, default `8 MiB`).
- **Media Preview & Comments**: Built-in modal preview for images, video, audio, PDFs, and text/code files with zoom controls, SHA-256 checksum lookup, and threaded per-file comments.
- **Photos & Albums**: Chronological photo timeline grouped by month with custom albums, album item management, and quick favorite toggles.
- **Favorites & Trash**: Star files or folders for fast access; soft-delete items into Trash with configurable retention (`SATCHEL_TRASH_DAYS`, default `30` days), individual or bulk restore, and permanent deletion.
- **File Sharing & Permissions**: Share files or folders with workspace users or via public links with `viewer`, `uploader`, or `editor` roles, optional passcode protection, expiration dates, download limits, and upload caps.
- **Notifications & Team Invites**: Activity feed covering comments, shares, and invitations with `All`, `Unread`, `Comments`, and `Shares` filters, plus workspace member invitations.
- **Storage Analytics**: Live capacity breakdown across Photos, Videos, Documents, and Free Space, category filters, and a largest-files cleanup table.
- **Workspace Settings & Admin Console**: Profile/email sign-in, light/dark/system themes, workspace and notification preferences, active device session management, per-user quotas (default, custom, unlimited, read-only), disk recalculation, and a filterable audit log.
- **Hardened Security**: `HttpOnly; SameSite=Lax` sessions, per-IP rate limiting (login, share passcodes, uploads), trusted proxy / CIDR validation, strict path-containment checks, CSP/security headers, hourly background cleanup, and a rolling 90-day / 50,000-row audit log.

## Stack

- **Backend**: Go 1.24 (`net/http`, `embed`, `crypto/*`), pure-Go SQLite (`modernc.org/sqlite`), zero CGo dependencies.
- **Frontend**: Vite 7, React 19, TypeScript, Tailwind CSS v4, Radix UI (`Dialog`, `Select`, `Switch`), Motion (`motion/react`), TanStack Query, Lucide icons, Sonner toast notifications.

## Repository Structure

```text
.
├── .github/workflows/deploy.yml   # GitHub Actions build, Linux test & Tailscale deploy
├── main.go                        # HTTP server entrypoint, graceful shutdown & cleanup loop
├── deploy/                        # systemd unit, env example & Linux/tunnel deploy guide
│   ├── README.md
│   ├── satchel.env.example
│   └── satchel.service
├── internal/
│   ├── api/                       # REST handlers (files, uploads, shares, photos, comments, admin)
│   ├── audit/                     # Audit logger & retention pruning
│   ├── auth/                      # Password hashing, sessions, rate limiter & bootstrap admin
│   ├── config/                    # Environment variable parsing & validation
│   ├── db/                        # Embedded SQLite migrations & schema
│   ├── shares/                    # Share link & collaborator permission service
│   └── storage/                   # Path-safe filesystem storage, chunked uploads, trash & thumbs
└── web/                           # Vite + React 19 workspace UI (embedded at build)
    └── public/favicon.svg         # satchel vector logo & favicon
```

## Local Development

**Terminal 1 (Go API):**
```bash
SATCHEL_ADDR=127.0.0.1:8096 SATCHEL_DATA_DIR=./data SATCHEL_ADMIN_USER=admin SATCHEL_ADMIN_PASSWORD=admin go run .
```

**Terminal 2 (Vite dev server):**
```bash
cd web
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api/*` requests to `http://127.0.0.1:8096`.

## Build Single Binaries

The React UI is embedded into the Go binary via `//go:embed all:web/dist`, so build the frontend before running `go build`:

```bash
cd web && npm ci && npm run build && cd ..

# Linux ARM64 (STB B860H / Armbian / Raspberry Pi)
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-arm64 .

# Linux AMD64 (VPS / x86_64 server)
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-amd64 .
```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `SATCHEL_ADDR` | `:8096` | HTTP listen address and port |
| `SATCHEL_DATA_DIR` | `/mnt/storage/satchel` | Persistent directory for SQLite DB, user files, trash, and upload staging |
| `SATCHEL_COOKIE_SECURE` | `auto` | Cookie `Secure` flag: `auto`, `1` (always), or `0` (never) |
| `SATCHEL_TRUSTED_PROXIES` | *(empty)* | Comma-separated proxy IPs/CIDRs trusted for `X-Forwarded-For` and `X-Forwarded-Proto` |
| `SATCHEL_TRUST_CF_CONNECTING_IP` | `0` | Set to `1` only when traffic exclusively enters via Cloudflare Tunnel |
| `SATCHEL_ALLOWED_ORIGINS` | *(empty)* | Optional comma-separated extra origins allowed for cross-origin CSRF checks |
| `SATCHEL_ADMIN_USER` | *(empty)* | Optional first-run bootstrap admin username (used only when `users` table is empty) |
| `SATCHEL_ADMIN_PASSWORD` | *(empty)* | Optional first-run bootstrap admin password (remove after first login) |
| `SATCHEL_ALLOW_SETUP` | `0` | Reserved setup flag (`0` or `1`) |
| `SATCHEL_BASE_URL` | *(empty)* | Canonical public base URL for generated share links (e.g. `https://drive.example.com`) |
| `SATCHEL_CHUNK_MB` | `8` | Chunked upload part size in MiB (`1` to `64`) |
| `SATCHEL_SHARE_MAX_UPLOAD_GB` | `5` | Default total upload cap per public uploader/editor share link in GiB (`0` disables) |
| `SATCHEL_SHARE_MAX_FILE_GB` | `2` | Default single-file upload cap per public share link in GiB (`0` disables) |
| `SATCHEL_TRASH_DAYS` | `30` | Default Trash retention period in days before automatic purge |

## Deploy with `systemd`

1. Create a dedicated non-root user and data directory:
   ```bash
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin satchel
   sudo mkdir -p /mnt/storage/satchel
   sudo chown -R satchel:satchel /mnt/storage/satchel
   sudo chmod 0750 /mnt/storage/satchel
   ```
2. Install the compiled binary to `/usr/local/bin/satchel` (`chmod +x`).
3. Copy `deploy/satchel.env.example` to `/etc/satchel.env` (`chown root:satchel`, `chmod 640`) and set `SATCHEL_ADMIN_USER` / `SATCHEL_ADMIN_PASSWORD` for first-run bootstrap.
4. Copy `deploy/satchel.service` to `/etc/systemd/system/satchel.service` and start the service:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now satchel
   ```
5. Remove `SATCHEL_ADMIN_PASSWORD` from `/etc/satchel.env` after signing in for the first time.

See [deploy/README.md](deploy/README.md) for Cloudflare Tunnel, reverse proxy HTTPS, and backup instructions.

## CI/CD (GitHub Actions + Tailscale)

Pushes to `main` trigger `.github/workflows/deploy.yml`, which builds and typechecks the frontend, runs `go vet ./...` and `go test -count=1 ./...`, cross-compiles both `linux/arm64` and `linux/amd64` static binaries, joins Tailscale ephemerally, uploads the ARM64 binary to `/tmp/satchel`, replaces `/usr/local/bin/satchel`, and restarts `satchel.service` with automatic rollback if startup fails.

Configure these repository secrets:

- `TS_AUTHKEY`: Ephemeral Tailscale auth key
- `STB_HOST`: Tailscale IP or hostname of the target server
- `STB_USER`: SSH user (e.g. `root`)
- `STB_PORT`: SSH port (default `22`)
- `STB_SSH_KEY`: Private SSH key authorized on the server

## Security Notes

- Remove `SATCHEL_ADMIN_PASSWORD` from `/etc/satchel.env` immediately after the initial admin account is bootstrapped.
- Bind `SATCHEL_ADDR=127.0.0.1:8096` when exposing `satchel` exclusively behind a local reverse proxy or Cloudflare Tunnel.
- Keep `SATCHEL_COOKIE_SECURE=auto` (or `1` on strict HTTPS) and configure `SATCHEL_TRUSTED_PROXIES` accurately so client IP rate limiting and HTTPS detection remain reliable.
- Only enable `SATCHEL_TRUST_CF_CONNECTING_IP=1` when the origin cannot be reached directly bypassing Cloudflare.
- The provided `deploy/satchel.service` runs as non-root `satchel` with `ProtectSystem=strict`, `NoNewPrivileges=true`, and `UMask=0077`.

## License

MIT
