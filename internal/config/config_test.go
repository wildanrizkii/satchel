package config

import (
	"net"
	"testing"
)

func clearSatchelEnv(t *testing.T) {
	t.Helper()
	keys := []string{
		"SATCHEL_ADDR",
		"SATCHEL_DATA_DIR",
		"SATCHEL_COOKIE_SECURE",
		"SATCHEL_TRUSTED_PROXIES",
		"SATCHEL_TRUST_CF_CONNECTING_IP",
		"SATCHEL_ALLOWED_ORIGINS",
		"SATCHEL_ADMIN_USER",
		"SATCHEL_ADMIN_PASSWORD",
		"SATCHEL_ALLOW_SETUP",
		"SATCHEL_BASE_URL",
		"SATCHEL_CHUNK_MB",
		"SATCHEL_SHARE_MAX_UPLOAD_GB",
		"SATCHEL_SHARE_MAX_FILE_GB",
		"SATCHEL_TRASH_DAYS",
	}
	for _, k := range keys {
		t.Setenv(k, "")
	}
}

func TestConfigDefaults(t *testing.T) {
	clearSatchelEnv(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() unexpected error: %v", err)
	}
	if cfg.ListenAddr != ":8096" {
		t.Errorf("ListenAddr = %q, want %q", cfg.ListenAddr, ":8096")
	}
	if cfg.DataDir != "/mnt/storage/satchel" {
		t.Errorf("DataDir = %q, want %q", cfg.DataDir, "/mnt/storage/satchel")
	}
	if cfg.CookieSecure != "auto" {
		t.Errorf("CookieSecure = %q, want %q", cfg.CookieSecure, "auto")
	}
	if len(cfg.TrustedProxies) != 0 {
		t.Errorf("TrustedProxies len = %d, want 0", len(cfg.TrustedProxies))
	}
	if cfg.TrustCFConnectingIP {
		t.Errorf("TrustCFConnectingIP = true, want false")
	}
	if len(cfg.AllowedOrigins) != 0 {
		t.Errorf("AllowedOrigins len = %d, want 0", len(cfg.AllowedOrigins))
	}
	if cfg.AdminUser != "" || cfg.AdminPassword != "" {
		t.Errorf("expected empty admin credentials by default")
	}
	if cfg.AllowSetup {
		t.Errorf("AllowSetup = true, want false")
	}
	if cfg.BaseURL != "" {
		t.Errorf("BaseURL = %q, want empty", cfg.BaseURL)
	}
	if cfg.ChunkBytes != 8*1024*1024 {
		t.Errorf("ChunkBytes = %d, want %d", cfg.ChunkBytes, 8*1024*1024)
	}
	if cfg.ShareMaxUploadBytes != 5*1024*1024*1024 {
		t.Errorf("ShareMaxUploadBytes = %d, want %d", cfg.ShareMaxUploadBytes, int64(5*1024*1024*1024))
	}
	if cfg.ShareMaxFileBytes != 2*1024*1024*1024 {
		t.Errorf("ShareMaxFileBytes = %d, want %d", cfg.ShareMaxFileBytes, int64(2*1024*1024*1024))
	}
	if cfg.TrashDays != 30 {
		t.Errorf("TrashDays = %d, want 30", cfg.TrashDays)
	}
}

func TestConfigInvalidCookieSecure(t *testing.T) {
	clearSatchelEnv(t)
	t.Setenv("SATCHEL_COOKIE_SECURE", "yes")

	if _, err := Load(); err == nil {
		t.Fatal("Load() expected error for invalid SATCHEL_COOKIE_SECURE, got nil")
	}
}

func TestConfigParsesTrustedProxies(t *testing.T) {
	nets, err := ParseTrustedProxies([]string{"127.0.0.1", " ::1 ", "10.0.0.0/8", ""})
	if err != nil {
		t.Fatalf("ParseTrustedProxies() unexpected error: %v", err)
	}
	if len(nets) != 3 {
		t.Fatalf("got %d nets, want 3", len(nets))
	}
	cases := []struct {
		ip   string
		want bool
	}{
		{"127.0.0.1", true},
		{"127.0.0.2", false},
		{"::1", true},
		{"::2", false},
		{"10.42.1.5", true},
		{"192.168.1.1", false},
	}
	for _, tc := range cases {
		ip := net.ParseIP(tc.ip)
		got := false
		for _, n := range nets {
			if n.Contains(ip) {
				got = true
				break
			}
		}
		if got != tc.want {
			t.Errorf("contains(%s) = %v, want %v", tc.ip, got, tc.want)
		}
	}

	if _, err := ParseTrustedProxies([]string{"not-an-ip"}); err == nil {
		t.Fatal("ParseTrustedProxies() expected error for invalid entry, got nil")
	}
}

func TestConfigCustomEnvAndValidation(t *testing.T) {
	clearSatchelEnv(t)
	t.Setenv("SATCHEL_ADDR", "127.0.0.1:9000")
	t.Setenv("SATCHEL_DATA_DIR", "/tmp/satchel-test")
	t.Setenv("SATCHEL_COOKIE_SECURE", "1")
	t.Setenv("SATCHEL_TRUSTED_PROXIES", "127.0.0.1, ::1")
	t.Setenv("SATCHEL_TRUST_CF_CONNECTING_IP", "1")
	t.Setenv("SATCHEL_ALLOWED_ORIGINS", "https://a.example, https://b.example/ , ")
	t.Setenv("SATCHEL_ADMIN_USER", "admin")
	t.Setenv("SATCHEL_ADMIN_PASSWORD", "secret")
	t.Setenv("SATCHEL_ALLOW_SETUP", "true")
	t.Setenv("SATCHEL_BASE_URL", "https://files.example.com///")
	t.Setenv("SATCHEL_CHUNK_MB", "16")
	t.Setenv("SATCHEL_SHARE_MAX_UPLOAD_GB", "0")
	t.Setenv("SATCHEL_SHARE_MAX_FILE_GB", "0")
	t.Setenv("SATCHEL_TRASH_DAYS", "14")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() unexpected error: %v", err)
	}
	if cfg.ListenAddr != "127.0.0.1:9000" {
		t.Errorf("ListenAddr = %q", cfg.ListenAddr)
	}
	if cfg.DataDir != "/tmp/satchel-test" {
		t.Errorf("DataDir = %q", cfg.DataDir)
	}
	if cfg.CookieSecure != "1" {
		t.Errorf("CookieSecure = %q", cfg.CookieSecure)
	}
	if len(cfg.TrustedProxies) != 2 {
		t.Errorf("TrustedProxies len = %d, want 2", len(cfg.TrustedProxies))
	}
	if !cfg.TrustCFConnectingIP {
		t.Errorf("TrustCFConnectingIP = false, want true")
	}
	if len(cfg.AllowedOrigins) != 2 || cfg.AllowedOrigins[0] != "https://a.example" || cfg.AllowedOrigins[1] != "https://b.example" {
		t.Errorf("AllowedOrigins = %#v", cfg.AllowedOrigins)
	}
	if cfg.AdminUser != "admin" || cfg.AdminPassword != "secret" {
		t.Errorf("Admin creds mismatch")
	}
	if !cfg.AllowSetup {
		t.Errorf("AllowSetup = false, want true")
	}
	if cfg.BaseURL != "https://files.example.com" {
		t.Errorf("BaseURL = %q, want trailing slashes trimmed", cfg.BaseURL)
	}
	if cfg.ChunkBytes != 16*1024*1024 {
		t.Errorf("ChunkBytes = %d", cfg.ChunkBytes)
	}
	if cfg.ShareMaxUploadBytes != 0 || cfg.ShareMaxFileBytes != 0 {
		t.Errorf("expected 0 share limits to be allowed")
	}
	if cfg.TrashDays != 14 {
		t.Errorf("TrashDays = %d", cfg.TrashDays)
	}

	t.Run("SATCHEL_TRUST_CF_CONNECTING_IP=true", func(t *testing.T) {
		clearSatchelEnv(t)
		t.Setenv("SATCHEL_TRUST_CF_CONNECTING_IP", "true")
		got, err := Load()
		if err != nil {
			t.Fatalf("Load() unexpected error: %v", err)
		}
		if !got.TrustCFConnectingIP {
			t.Fatal("TrustCFConnectingIP = false, want true")
		}
	})

	t.Run("SATCHEL_TRUST_CF_CONNECTING_IP=0", func(t *testing.T) {
		clearSatchelEnv(t)
		t.Setenv("SATCHEL_TRUST_CF_CONNECTING_IP", "0")
		got, err := Load()
		if err != nil {
			t.Fatalf("Load() unexpected error: %v", err)
		}
		if got.TrustCFConnectingIP {
			t.Fatal("TrustCFConnectingIP = true, want false")
		}
	})

	invalid := []struct {
		key string
		val string
	}{
		{"SATCHEL_CHUNK_MB", "0"},
		{"SATCHEL_CHUNK_MB", "65"},
		{"SATCHEL_CHUNK_MB", "abc"},
		{"SATCHEL_SHARE_MAX_UPLOAD_GB", "-1"},
		{"SATCHEL_SHARE_MAX_FILE_GB", "-2"},
		{"SATCHEL_TRASH_DAYS", "0"},
		{"SATCHEL_TRUSTED_PROXIES", "999.999.999.999"},
	}
	for _, tc := range invalid {
		t.Run(tc.key+"="+tc.val, func(t *testing.T) {
			clearSatchelEnv(t)
			t.Setenv(tc.key, tc.val)
			if _, err := Load(); err == nil {
				t.Fatalf("Load() expected error for %s=%s, got nil", tc.key, tc.val)
			}
		})
	}
}
