package auth

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

func ClientIP(r *http.Request, trusted []net.IPNet) string {
	remote := peerIP(r)
	if remote == nil {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err == nil {
			return host
		}
		return r.RemoteAddr
	}
	if !isTrustedIP(remote, trusted) {
		return remote.String()
	}

	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		if ip := net.ParseIP(cf); ip != nil {
			return ip.String()
		}
	}

	if xff := strings.Join(r.Header.Values("X-Forwarded-For"), ","); xff != "" {
		parts := strings.Split(xff, ",")
		var leftmostValid net.IP
		for i := len(parts) - 1; i >= 0; i-- {
			candidate := strings.TrimSpace(parts[i])
			if candidate == "" {
				continue
			}
			ip := net.ParseIP(candidate)
			if ip == nil {
				break
			}
			leftmostValid = ip
			if !isTrustedIP(ip, trusted) {
				return ip.String()
			}
		}
		if leftmostValid != nil {
			return leftmostValid.String()
		}
	}
	return remote.String()
}

func EffectiveScheme(r *http.Request, trusted []net.IPNet) string {
	if r.TLS != nil {
		return "https"
	}
	if isTrustedIP(peerIP(r), trusted) {
		if xfp := r.Header.Get("X-Forwarded-Proto"); xfp != "" {
			first, _, _ := strings.Cut(xfp, ",")
			if strings.EqualFold(strings.TrimSpace(first), "https") {
				return "https"
			}
		}
	}
	return "http"
}

func ShouldSetSecureCookie(mode string, r *http.Request, trusted []net.IPNet) bool {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "1":
		return true
	case "0":
		return false
	default:
		return EffectiveScheme(r, trusted) == "https"
	}
}

func IsSameOrigin(r *http.Request, trusted []net.IPNet, allowedOrigins []string) bool {
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
		return false
	}

	raw := strings.TrimSpace(r.Header.Get("Origin"))
	if raw == "" {
		raw = strings.TrimSpace(r.Header.Get("Referer"))
	}
	if raw == "" {
		return true
	}
	if strings.EqualFold(raw, "null") {
		return false
	}

	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	actual, ok := canonicalOrigin(u.Scheme, u.Host)
	if !ok {
		return false
	}

	if expected, ok := canonicalOrigin(EffectiveScheme(r, trusted), r.Host); ok && actual == expected {
		return true
	}
	for _, allowed := range allowedOrigins {
		au, err := url.Parse(strings.TrimSpace(allowed))
		if err != nil {
			continue
		}
		if norm, ok := canonicalOrigin(au.Scheme, au.Host); ok && actual == norm {
			return true
		}
	}
	return false
}

func canonicalOrigin(scheme, host string) (string, bool) {
	scheme = strings.ToLower(strings.TrimSpace(scheme))
	host = strings.ToLower(strings.TrimSpace(host))
	if (scheme != "http" && scheme != "https") || host == "" {
		return "", false
	}
	if h, p, err := net.SplitHostPort(host); err == nil {
		if (scheme == "http" && p == "80") || (scheme == "https" && p == "443") {
			if strings.Contains(h, ":") {
				host = "[" + h + "]"
			} else {
				host = h
			}
		}
	}
	return scheme + "://" + host, true
}

func peerIP(r *http.Request) net.IP {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	host = strings.Trim(strings.TrimSpace(host), "[]")
	return net.ParseIP(host)
}

func isTrustedIP(ip net.IP, trusted []net.IPNet) bool {
	if ip == nil {
		return false
	}
	for i := range trusted {
		if trusted[i].Contains(ip) {
			return true
		}
	}
	return false
}
