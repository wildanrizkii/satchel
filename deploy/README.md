# Deploy satchel

Panduan instalasi `satchel` pada Linux (Armbian / STB B860H `arm64` maupun VPS `amd64`), akses jarak jauh melalui Cloudflare Tunnel atau reverse proxy HTTPS, pencadangan, serta integrasi ke `lantern`.

## 1. Membangun Binary (Penting)

UI React di-embed langsung ke dalam binary Go lewat `//go:embed all:web/dist`. Karena itu, build frontend **wajib** dijalankan terlebih dahulu sebelum `go build`.

```bash
cd web
npm ci
npm run build
cd ..

# Linux ARM64 (STB B860H / Armbian / Raspberry Pi)
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-arm64 .

# Linux AMD64 (VPS / mini PC x86_64)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/satchel-linux-amd64 .
```

Jika `web/dist/` belum dibangun ulang, binary hanya akan menanamkan placeholder HTML lama, bukan antarmuka React terbaru.

## 2. Instalasi di Linux (Non-Root + systemd)

Salin binary sesuai arsitektur ke `/usr/local/bin/satchel`, buat akun sistem `satchel` tanpa shell login, dan siapkan direktori data serta berkas environment.

```bash
# 1. Buat user & group non-root
sudo useradd --system --no-create-home --shell /usr/sbin/nologin satchel

# 2. Pasang binary
sudo install -m 0755 satchel-linux-arm64 /usr/local/bin/satchel
# (atau satchel-linux-amd64 untuk host AMD64)

# 3. Siapkan direktori data (ganti path bila memakai disk berbeda)
sudo mkdir -p /mnt/storage/satchel
sudo chown -R satchel:satchel /mnt/storage/satchel
sudo chmod 0750 /mnt/storage/satchel

# 4. Pasang environment file
sudo cp deploy/satchel.env.example /etc/satchel.env
sudo chown root:satchel /etc/satchel.env
sudo chmod 0640 /etc/satchel.env
```

Sunting `/etc/satchel.env`, isi `SATCHEL_ADMIN_USER` dan `SATCHEL_ADMIN_PASSWORD` sementara untuk inisialisasi akun admin pertama, lalu pasang unit systemd:

```bash
sudo cp deploy/satchel.service /etc/systemd/system/satchel.service
sudo systemctl daemon-reload
sudo systemctl enable --now satchel
sudo systemctl status satchel
```

Setelah login pertama berhasil, segera hapus nilai `SATCHEL_ADMIN_PASSWORD` dari `/etc/satchel.env` (bootstrap hanya berjalan saat tabel `users` masih kosong).

Jika Anda memakai direktori data selain `/mnt/storage/satchel`, perbarui baik `SATCHEL_DATA_DIR` di `/etc/satchel.env` maupun `WorkingDirectory=` dan `ReadWritePaths=` di `/etc/systemd/system/satchel.service`, lalu jalankan `sudo systemctl daemon-reload && sudo systemctl restart satchel`.

## 3. Akses Publik & Reverse Proxy HTTPS

Jika `satchel` hanya diakses lewat tunnel atau reverse proxy di host yang sama, disarankan mengganti `SATCHEL_ADDR=127.0.0.1:8096` agar port tidak terbuka langsung ke jaringan publik.

### Cloudflare Tunnel (`cloudflared`)

Tambahkan aturan ingress berikut pada `/etc/cloudflared/config.yml`:

```yaml
ingress:
  - hostname: drive.domain.anda
    service: http://127.0.0.1:8096
  - service: http_status:404
```

Pastikan di `/etc/satchel.env`:

```env
SATCHEL_COOKIE_SECURE=auto
SATCHEL_TRUSTED_PROXIES=127.0.0.1,::1
SATCHEL_TRUST_CF_CONNECTING_IP=0
SATCHEL_BASE_URL=https://drive.domain.anda
```

Setel `SATCHEL_TRUST_CF_CONNECTING_IP=1` hanya jika origin tidak dapat dijangkau langsung kecuali lewat Cloudflare Tunnel.

### Caddy

```caddyfile
drive.domain.anda {
  reverse_proxy 127.0.0.1:8096 {
    flush_interval -1
    header_up -CF-Connecting-IP
  }
}
```

Hapus header `CF-Connecting-IP` pada proxy non-Cloudflare (seperti `header_up -CF-Connecting-IP` di Caddy) agar klien tidak dapat memalsukan alamat IP saat header tersebut diaktifkan.

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name drive.domain.anda;

    # Sesuaikan dengan SATCHEL_CHUNK_MB (default 8 MiB + margin)
    client_max_body_size 16m;

    location / {
        proxy_pass http://127.0.0.1:8096;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header CF-Connecting-IP "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

## 4. Akses Dual-Mode (LAN / Tailscale + Internet)

Jika server diakses baik lewat IP LAN/Tailscale (`http://192.168.x.x:8096` atau `http://100.x.x.x:8096`) maupun HTTPS publik:

- Biarkan `SATCHEL_ADDR=:8096` (dan batasi port 8096 lewat firewall agar hanya bisa diakses dari LAN/Tailscale).
- Biarkan `SATCHEL_COOKIE_SECURE=auto` sehingga cookie login tetap bekerja di HTTP LAN/Tailscale dan otomatis `Secure` ketika diakses lewat HTTPS via proxy tepercaya (`SATCHEL_TRUSTED_PROXIES`).
- Kosongkan `SATCHEL_BASE_URL` jika ingin link berbagi mengikuti alamat origin yang sedang dibuka di browser, atau isi domain publik jika semua tautan berbagi harus selalu mengarah ke domain internet.

## 5. Pencadangan (Backup)

Data `satchel` berada seluruhnya di dalam `SATCHEL_DATA_DIR` (database SQLite + folder file pengguna + folder Sampah).

1. **Snapshot SQLite konsisten** (tidak perlu menghentikan layanan):

   ```bash
   sudo install -d -o satchel -g satchel -m 0750 /var/backups/satchel
   sudo -u satchel sqlite3 /mnt/storage/satchel/satchel.db ".backup '/var/backups/satchel/satchel.db'"
   ```

2. **Salin file pengguna**:

   ```bash
   sudo rsync -aHAX --delete /mnt/storage/satchel/files/ /var/backups/satchel-files/
   ```

   Jika ingin cadangan yang benar-benar konsisten satu titik waktu termasuk isi Sampah, hentikan layanan sejenak:

   ```bash
   sudo systemctl stop satchel
   sudo rsync -aHAX --delete /mnt/storage/satchel/ /var/backups/satchel-full/
   sudo systemctl start satchel
   ```

3. Setelah memulihkan data dari cadangan manual, login sebagai admin lalu jalankan **Admin -> Penyimpanan & Pengaturan -> Hitung Ulang Penggunaan Disk**.

## 6. Menambahkan `satchel` ke Quick Links di `lantern`

Buka dashboard `lantern`, lalu tambahkan entri baru pada bagian **Quick Links** (UI menyimpan daftar tautan lewat endpoint `GET/POST /api/links`):

- **Nama / Label:** `satchel` (atau `Drive`)
- **URL:** `https://drive.domain.anda` (atau `http://<ip-lan-atau-tailscale>:8096` untuk akses lokal)

Simpan perubahan agar `satchel` langsung dapat dibuka dari panel `lantern`.
