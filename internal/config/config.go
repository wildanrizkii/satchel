package config

import (
	"fmt"
	"math"
	"net"
	"os"
	"strconv"
	"strings"
)

const (
	miB = 1024 * 1024
	giB = 1024 * 1024 * 1024
)

type Config struct {
	ListenAddr          string
	DataDir             string
	CookieSecure        string
	TrustedProxies      []net.IPNet
	TrustCFConnectingIP bool
	AllowedOrigins      []string
	AdminUser           string
	AdminPassword       string
	AllowSetup          bool
	BaseURL             string
	ChunkBytes          int64
	ShareMaxUploadBytes int64
	ShareMaxFileBytes   int64
	TrashDays           int
}

func Load() (Config, error) {
	cfg := Config{
		ListenAddr:          envOrDefault("SATCHEL_ADDR", ":8096"),
		DataDir:             envOrDefault("SATCHEL_DATA_DIR", "/mnt/storage/satchel"),
		CookieSecure:        strings.ToLower(envOrDefault("SATCHEL_COOKIE_SECURE", "auto")),
		AdminUser:           strings.TrimSpace(os.Getenv("SATCHEL_ADMIN_USER")),
		AdminPassword:       os.Getenv("SATCHEL_ADMIN_PASSWORD"),
		BaseURL:             strings.TrimRight(strings.TrimSpace(os.Getenv("SATCHEL_BASE_URL")), "/"),
		ChunkBytes:          8 * miB,
		ShareMaxUploadBytes: 5 * giB,
		ShareMaxFileBytes:   2 * giB,
		TrashDays:           30,
	}

	switch cfg.CookieSecure {
	case "auto", "1", "0":
	default:
		return Config{}, fmt.Errorf("invalid SATCHEL_COOKIE_SECURE %q: must be auto, 1, or 0", cfg.CookieSecure)
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_TRUSTED_PROXIES")); raw != "" {
		nets, err := ParseTrustedProxies(strings.Split(raw, ","))
		if err != nil {
			return Config{}, fmt.Errorf("invalid SATCHEL_TRUSTED_PROXIES: %w", err)
		}
		cfg.TrustedProxies = nets
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_TRUST_CF_CONNECTING_IP")); raw != "" {
		cfg.TrustCFConnectingIP = raw == "1" || strings.EqualFold(raw, "true")
	}

	if raw := os.Getenv("SATCHEL_ALLOWED_ORIGINS"); raw != "" {
		for _, entry := range strings.Split(raw, ",") {
			cleaned := strings.TrimRight(strings.TrimSpace(entry), "/")
			if cleaned != "" {
				cfg.AllowedOrigins = append(cfg.AllowedOrigins, cleaned)
			}
		}
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_ALLOW_SETUP")); raw != "" {
		cfg.AllowSetup = raw == "1" || strings.EqualFold(raw, "true")
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_CHUNK_MB")); raw != "" {
		mb, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || mb < 1 || mb > 64 {
			return Config{}, fmt.Errorf("invalid SATCHEL_CHUNK_MB %q: must be an integer between 1 and 64", raw)
		}
		cfg.ChunkBytes = mb * miB
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_SHARE_MAX_UPLOAD_GB")); raw != "" {
		gb, err := parseNonNegativeGB(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid SATCHEL_SHARE_MAX_UPLOAD_GB %q: %w", raw, err)
		}
		cfg.ShareMaxUploadBytes = gb * giB
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_SHARE_MAX_FILE_GB")); raw != "" {
		gb, err := parseNonNegativeGB(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid SATCHEL_SHARE_MAX_FILE_GB %q: %w", raw, err)
		}
		cfg.ShareMaxFileBytes = gb * giB
	}

	if raw := strings.TrimSpace(os.Getenv("SATCHEL_TRASH_DAYS")); raw != "" {
		days, err := strconv.Atoi(raw)
		if err != nil || days < 1 {
			return Config{}, fmt.Errorf("invalid SATCHEL_TRASH_DAYS %q: must be an integer >= 1", raw)
		}
		cfg.TrashDays = days
	}

	return cfg, nil
}

func ParseTrustedProxies(entries []string) ([]net.IPNet, error) {
	var nets []net.IPNet
	for _, entry := range entries {
		s := strings.TrimSpace(entry)
		if s == "" {
			continue
		}
		if strings.Contains(s, "/") {
			_, network, err := net.ParseCIDR(s)
			if err != nil {
				return nil, fmt.Errorf("invalid CIDR %q: %w", s, err)
			}
			nets = append(nets, *network)
			continue
		}
		ip := net.ParseIP(s)
		if ip == nil {
			return nil, fmt.Errorf("invalid IP %q", s)
		}
		if ip4 := ip.To4(); ip4 != nil {
			nets = append(nets, net.IPNet{IP: ip4, Mask: net.CIDRMask(32, 32)})
		} else {
			nets = append(nets, net.IPNet{IP: ip, Mask: net.CIDRMask(128, 128)})
		}
	}
	return nets, nil
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func parseNonNegativeGB(raw string) (int64, error) {
	gb, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || gb < 0 {
		return 0, fmt.Errorf("must be an integer >= 0")
	}
	if gb > math.MaxInt64/giB {
		return 0, fmt.Errorf("value overflows int64 bytes")
	}
	return gb, nil
}
