package auth

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"satchel/internal/config"
	"satchel/internal/db"
)

func openTestDB(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() {
		_ = database.Close()
	})
	return database
}

func TestPasswordHashAndVerify(t *testing.T) {
	kdf, saltHex, hashHex, err := HashPassword("correct horse battery staple")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	if kdf != "pbkdf2-sha256" {
		t.Fatalf("expected kdf pbkdf2-sha256, got %q", kdf)
	}
	if len(saltHex) != 64 {
		t.Fatalf("expected 32-byte salt encoded as 64 hex chars, got %d", len(saltHex))
	}
	if len(hashHex) != 64 {
		t.Fatalf("expected 32-byte hash encoded as 64 hex chars, got %d", len(hashHex))
	}
	if !VerifyPassword("correct horse battery staple", kdf, saltHex, hashHex) {
		t.Fatal("expected VerifyPassword to accept matching password")
	}
	if VerifyPassword("wrong password", kdf, saltHex, hashHex) {
		t.Fatal("expected VerifyPassword to reject wrong password")
	}
	if VerifyPassword("correct horse battery staple", "unknown", saltHex, hashHex) {
		t.Fatal("expected VerifyPassword to reject unknown kdf")
	}
	if VerifyPassword("correct horse battery staple", kdf, "not-hex", hashHex) {
		t.Fatal("expected VerifyPassword to reject malformed salt")
	}
	if VerifyPassword("correct horse battery staple", kdf, saltHex[:32], hashHex) {
		t.Fatal("expected VerifyPassword to reject short salt")
	}
	if VerifyPassword("correct horse battery staple", kdf, saltHex, hashHex[:32]) {
		t.Fatal("expected VerifyPassword to reject short hash")
	}

	_, salt2, hash2, err := HashPassword("correct horse battery staple")
	if err != nil {
		t.Fatalf("second HashPassword: %v", err)
	}
	if saltHex == salt2 || hashHex == hash2 {
		t.Fatal("expected unique random salt per call")
	}
}

func TestBootstrapAdminIdempotent(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	ctx := context.Background()

	if err := store.BootstrapAdmin(ctx, "", "secret"); err != nil {
		t.Fatalf("empty username bootstrap: %v", err)
	}
	if err := store.BootstrapAdmin(ctx, "admin", ""); err != nil {
		t.Fatalf("empty password bootstrap: %v", err)
	}
	count, err := store.Count(ctx)
	if err != nil || count != 0 {
		t.Fatalf("expected 0 users after blank bootstraps, got count=%d err=%v", count, err)
	}

	if err := store.BootstrapAdmin(ctx, "admin", "first-pass"); err != nil {
		t.Fatalf("initial bootstrap: %v", err)
	}
	if err := store.BootstrapAdmin(ctx, "otheradmin", "second-pass"); err != nil {
		t.Fatalf("repeat bootstrap: %v", err)
	}
	count, err = store.Count(ctx)
	if err != nil || count != 1 {
		t.Fatalf("expected exactly 1 user after repeat bootstrap, got count=%d err=%v", count, err)
	}

	u, err := store.Authenticate(ctx, "ADMIN", "first-pass")
	if err != nil {
		t.Fatalf("expected bootstrapped admin auth to succeed: %v", err)
	}
	if u.Role != "admin" {
		t.Fatalf("expected role admin, got %q", u.Role)
	}
	if _, err := store.Authenticate(ctx, "otheradmin", "second-pass"); err == nil {
		t.Fatal("expected repeat bootstrap user not to exist")
	}
}

func TestUserCRUDAndAuthRejectsDisabled(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	ctx := context.Background()

	quota := int64(1024)
	created, err := store.CreateUser(ctx, "alice", "Alice Example", "user", "pass-123", &quota)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if created.ID == "" || created.QuotaBytes == nil || *created.QuotaBytes != 1024 || created.Disabled {
		t.Fatalf("unexpected created user: %+v", created)
	}

	if _, err := store.CreateUser(ctx, "ALICE", "Dup", "user", "pass-123", nil); err == nil {
		t.Fatal("expected duplicate case-insensitive username error")
	}
	if _, err := store.CreateUser(ctx, "bob", "Bob", "superadmin", "pass-123", nil); err == nil {
		t.Fatal("expected invalid role error")
	}

	if _, err := store.Authenticate(ctx, "alice", "pass-123"); err != nil {
		t.Fatalf("Authenticate active user: %v", err)
	}
	if _, err := store.Authenticate(ctx, "alice", "bad-pass"); err == nil {
		t.Fatal("expected wrong password to fail")
	}

	newName := "Alice Updated"
	newPass := "pass-456"
	var nilQuota *int64
	disabled := true
	updated, err := store.UpdateUser(ctx, created.ID, UserPatch{
		DisplayName: &newName,
		Password:    &newPass,
		QuotaBytes:  &nilQuota,
		Disabled:    &disabled,
	})
	if err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	if updated.DisplayName != "Alice Updated" || updated.QuotaBytes != nil || !updated.Disabled {
		t.Fatalf("unexpected updated user: %+v", updated)
	}

	unlimited := int64(-1)
	unlimitedPtr := &unlimited
	withUnlimited, err := store.UpdateUser(ctx, created.ID, UserPatch{QuotaBytes: &unlimitedPtr})
	if err != nil {
		t.Fatalf("UpdateUser unlimited quota: %v", err)
	}
	if withUnlimited.QuotaBytes == nil || *withUnlimited.QuotaBytes != -1 {
		t.Fatalf("expected quota -1, got %+v", withUnlimited.QuotaBytes)
	}

	if _, err := store.Authenticate(ctx, "alice", "pass-456"); err == nil {
		t.Fatal("expected disabled user authentication to fail")
	}

	if err := store.SetUsedBytes(ctx, created.ID, 500); err != nil {
		t.Fatalf("SetUsedBytes: %v", err)
	}
	if err := store.UpdateUsedBytesDelta(ctx, created.ID, -900); err != nil {
		t.Fatalf("UpdateUsedBytesDelta clamp: %v", err)
	}
	fetched, err := store.GetByID(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetByID: %v", err)
	}
	if fetched.UsedBytes != 0 {
		t.Fatalf("expected used_bytes clamped to 0, got %d", fetched.UsedBytes)
	}
	if err := store.UpdateUsedBytesDelta(ctx, created.ID, 250); err != nil {
		t.Fatalf("UpdateUsedBytesDelta add: %v", err)
	}
	fetched, err = store.GetByID(ctx, created.ID)
	if err != nil || fetched.UsedBytes != 250 {
		t.Fatalf("expected used_bytes 250, got %d err=%v", fetched.UsedBytes, err)
	}

	all, err := store.ListAll(ctx)
	if err != nil || len(all) != 1 {
		t.Fatalf("expected 1 user from ListAll, got %d err=%v", len(all), err)
	}

	if err := store.DeleteUser(ctx, created.ID); err != nil {
		t.Fatalf("DeleteUser: %v", err)
	}
	if _, err := store.GetByID(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}

func TestSearchDirectoryExcludesDisabledAndHidesSecrets(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	ctx := context.Background()

	self, err := store.CreateUser(ctx, "alice", "Alice Self", "user", "secret1", nil)
	if err != nil {
		t.Fatalf("create self: %v", err)
	}
	active, err := store.CreateUser(ctx, "alberto", "Alberto Active", "user", "secret2", nil)
	if err != nil {
		t.Fatalf("create active: %v", err)
	}
	off, err := store.CreateUser(ctx, "alex", "Alex Disabled", "user", "secret3", nil)
	if err != nil {
		t.Fatalf("create disabled: %v", err)
	}
	disabled := true
	if _, err := store.UpdateUser(ctx, off.ID, UserPatch{Disabled: &disabled}); err != nil {
		t.Fatalf("disable alex: %v", err)
	}

	results, err := store.SearchDirectory(ctx, "AL", self.ID, 20)
	if err != nil {
		t.Fatalf("SearchDirectory: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("expected 1 directory entry, got %+v", results)
	}
	if results[0] != (DirectoryEntry{ID: active.ID, Username: "alberto", DisplayName: "Alberto Active"}) {
		t.Fatalf("unexpected directory entry: %+v", results[0])
	}

	// Verify SearchDirectory handles cap and non-matching wildcard escape cleanly.
	wildcard, err := store.SearchDirectory(ctx, "100%", self.ID, 200)
	if err != nil {
		t.Fatalf("SearchDirectory wildcard: %v", err)
	}
	if len(wildcard) != 0 {
		t.Fatalf("expected 0 results for literal percent, got %+v", wildcard)
	}
}

func TestSessionCreateLookupDeleteAndPurge(t *testing.T) {
	database := openTestDB(t)
	users := NewUserStore(database)
	sessions := NewSessionStore(database, "auto", nil)
	ctx := context.Background()

	u, err := users.CreateUser(ctx, "carol", "Carol", "user", "pw", nil)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	rawToken, exp, err := sessions.Create(ctx, u.ID, "192.168.1.5", "test-agent")
	if err != nil {
		t.Fatalf("Create session: %v", err)
	}
	if rawToken == "" || time.Until(exp) <= 23*time.Hour {
		t.Fatalf("unexpected session token/exp: len=%d exp=%v", len(rawToken), exp)
	}

	var storedHash string
	if err := database.QueryRow(`SELECT token_hash FROM sessions WHERE user_id = ?`, u.ID).Scan(&storedHash); err != nil {
		t.Fatalf("query stored session: %v", err)
	}
	if storedHash == rawToken {
		t.Fatal("raw session token must never be stored in database")
	}

	got, err := sessions.Lookup(ctx, rawToken)
	if err != nil {
		t.Fatalf("Lookup valid session: %v", err)
	}
	if got.ID != u.ID {
		t.Fatalf("expected user %s, got %s", u.ID, got.ID)
	}

	// Stale last_seen_at (>1m) should be refreshed on Lookup.
	stale := time.Now().UTC().Add(-5 * time.Minute).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`, stale, storedHash); err != nil {
		t.Fatalf("backdate last_seen_at: %v", err)
	}
	if _, err := sessions.Lookup(ctx, rawToken); err != nil {
		t.Fatalf("Lookup stale session: %v", err)
	}
	var refreshed string
	if err := database.QueryRow(`SELECT last_seen_at FROM sessions WHERE token_hash = ?`, storedHash).Scan(&refreshed); err != nil {
		t.Fatalf("read refreshed last_seen_at: %v", err)
	}
	if refreshed == stale {
		t.Fatal("expected last_seen_at to update when stale")
	}

	// Expired session must be rejected and purged.
	expiredToken, _, err := sessions.Create(ctx, u.ID, "192.168.1.5", "old-agent")
	if err != nil {
		t.Fatalf("Create second session: %v", err)
	}
	past := time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE sessions SET expires_at = ? WHERE token_hash != ?`, past, storedHash); err != nil {
		t.Fatalf("expire second session: %v", err)
	}
	if _, err := sessions.Lookup(ctx, expiredToken); err == nil {
		t.Fatal("expected expired session lookup to fail")
	}
	purged, err := sessions.PurgeExpired(ctx)
	if err != nil || purged != 1 {
		t.Fatalf("expected 1 purged session, got %d err=%v", purged, err)
	}

	// Disabled user must be rejected even while session is unexpired, and old sessions must be revoked.
	disabled := true
	if _, err := users.UpdateUser(ctx, u.ID, UserPatch{Disabled: &disabled}); err != nil {
		t.Fatalf("disable user: %v", err)
	}
	if _, err := sessions.Lookup(ctx, rawToken); err == nil {
		t.Fatal("expected Lookup to reject disabled user")
	}
	enabled := false
	if _, err := users.UpdateUser(ctx, u.ID, UserPatch{Disabled: &enabled}); err != nil {
		t.Fatalf("re-enable user: %v", err)
	}
	if _, err := sessions.Lookup(ctx, rawToken); err == nil {
		t.Fatal("expected session created before disable to remain revoked after re-enable")
	}

	// Password reset must also revoke existing sessions.
	resetToken, _, err := sessions.Create(ctx, u.ID, "192.168.1.5", "reset-agent")
	if err != nil {
		t.Fatalf("Create reset test session: %v", err)
	}
	newPass := "pw-rotated"
	if _, err := users.UpdateUser(ctx, u.ID, UserPatch{Password: &newPass}); err != nil {
		t.Fatalf("reset password: %v", err)
	}
	if _, err := sessions.Lookup(ctx, resetToken); err == nil {
		t.Fatal("expected password reset to revoke existing session")
	}
	if err := sessions.Delete(ctx, rawToken); err != nil {
		t.Fatalf("Delete session: %v", err)
	}
	var remaining int
	if err := database.QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("expected 0 sessions after delete, got %d err=%v", remaining, err)
	}
}

func TestSessionCookieDualMode(t *testing.T) {
	trusted, err := config.ParseTrustedProxies([]string{"127.0.0.1", "::1"})
	if err != nil {
		t.Fatalf("ParseTrustedProxies: %v", err)
	}

	cases := []struct {
		name       string
		mode       string
		remoteAddr string
		xfp        string
		withTLS    bool
		wantSecure bool
	}{
		{"lan http auto", "auto", "192.168.1.25:5555", "", false, false},
		{"trusted proxy https auto", "auto", "127.0.0.1:4321", "https", false, true},
		{"trusted proxy multi proto https auto", "auto", "127.0.0.1:4321", "https, http", false, false},
		{"trusted proxy multi proto trailing https auto", "auto", "127.0.0.1:4321", "http, https", false, true},
		{"untrusted spoofed https auto", "auto", "203.0.113.9:9999", "https", false, false},
		{"direct tls auto", "auto", "192.168.1.25:5555", "", true, true},
		{"explicit secure 1", "1", "192.168.1.25:5555", "", false, true},
		{"explicit insecure 0", "0", "127.0.0.1:4321", "https", true, false},
	}

	exp := time.Now().UTC().Add(time.Hour)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := NewSessionStore(nil, tc.mode, trusted)
			req := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
			req.RemoteAddr = tc.remoteAddr
			if tc.xfp != "" {
				req.Header.Set("X-Forwarded-Proto", tc.xfp)
			}
			if tc.withTLS {
				req.TLS = &tls.ConnectionState{}
			}
			rec := httptest.NewRecorder()
			store.SetCookie(rec, req, "tok123", exp)

			cookies := rec.Result().Cookies()
			if len(cookies) != 1 {
				t.Fatalf("expected 1 cookie, got %d", len(cookies))
			}
			c := cookies[0]
			if c.Name != "satchel_session" || c.Value != "tok123" || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Path != "/" {
				t.Fatalf("unexpected cookie attributes: %+v", c)
			}
			if c.Secure != tc.wantSecure {
				t.Fatalf("expected Secure=%v, got %v", tc.wantSecure, c.Secure)
			}

			readReq := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
			readReq.AddCookie(c)
			if got := store.ReadCookie(readReq); got != "tok123" {
				t.Fatalf("ReadCookie expected tok123, got %q", got)
			}

			clearRec := httptest.NewRecorder()
			store.ClearCookie(clearRec, req)
			cleared := clearRec.Result().Cookies()
			if len(cleared) != 1 || cleared[0].MaxAge >= 0 || cleared[0].Secure != tc.wantSecure {
				t.Fatalf("unexpected cleared cookie: %+v", cleared)
			}
		})
	}
}

func TestClientIPIgnoresSpoofedHeadersFromUntrustedPeer(t *testing.T) {
	trusted, err := config.ParseTrustedProxies([]string{"127.0.0.1", "10.0.0.0/8"})
	if err != nil {
		t.Fatalf("ParseTrustedProxies: %v", err)
	}

	untrusted := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
	untrusted.RemoteAddr = "203.0.113.9:12345"
	untrusted.Header.Set("CF-Connecting-IP", "198.51.100.7")
	untrusted.Header.Set("X-Forwarded-For", "198.51.100.8, 10.0.0.2")
	if got := ClientIP(untrusted, trusted); got != "203.0.113.9" {
		t.Fatalf("expected untrusted peer IP 203.0.113.9, got %q", got)
	}

	cfReq := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
	cfReq.RemoteAddr = "127.0.0.1:4000"
	cfReq.Header.Set("CF-Connecting-IP", "198.51.100.7")
	cfReq.Header.Set("X-Forwarded-For", "198.51.100.9")
	if got := ClientIP(cfReq, trusted); got != "198.51.100.9" {
		t.Fatalf("expected default ClientIP to ignore CF-Connecting-IP and use XFF 198.51.100.9, got %q", got)
	}
	if got := ClientIPWithOptions(cfReq, trusted, true); got != "198.51.100.7" {
		t.Fatalf("expected ClientIPWithOptions(trustCF=true) CF-Connecting-IP 198.51.100.7, got %q", got)
	}
	if got := ClientIPWithOptions(untrusted, trusted, true); got != "203.0.113.9" {
		t.Fatalf("expected ClientIPWithOptions(trustCF=true) to ignore CF-Connecting-IP from untrusted peer, got %q", got)
	}

	// Right-to-left XFF walk skips trusted proxies and ignores spoofed leftmost entry.
	xffReq := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
	xffReq.RemoteAddr = "127.0.0.1:4000"
	xffReq.Header.Set("X-Forwarded-For", "1.1.1.1, 198.51.100.42, 10.0.0.5")
	if got := ClientIP(xffReq, trusted); got != "198.51.100.42" {
		t.Fatalf("expected right-to-left XFF IP 198.51.100.42, got %q", got)
	}

	// Multiple X-Forwarded-For header lines must be joined so attacker's first line cannot mask proxy's appended line.
	multiXFF := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
	multiXFF.RemoteAddr = "127.0.0.1:4000"
	multiXFF.Header.Add("X-Forwarded-For", "1.1.1.1")
	multiXFF.Header.Add("X-Forwarded-For", "198.51.100.77, 10.0.0.5")
	if got := ClientIP(multiXFF, trusted); got != "198.51.100.77" {
		t.Fatalf("expected joined XFF IP 198.51.100.77, got %q", got)
	}
}

func TestCSRFAllowsSameEffectiveOriginAndAllowlist(t *testing.T) {
	trusted, err := config.ParseTrustedProxies([]string{"127.0.0.1"})
	if err != nil {
		t.Fatalf("ParseTrustedProxies: %v", err)
	}
	allowlist := []string{"https://files.example.org"}

	cases := []struct {
		name       string
		remoteAddr string
		host       string
		xfp        string
		origin     string
		referer    string
		fetchSite  string
		want       bool
	}{
		{"trusted https origin", "127.0.0.1:9000", "satchel.example.com", "https", "https://satchel.example.com", "", "same-origin", true},
		{"lan http origin", "192.168.1.50:9000", "192.168.1.10:8096", "", "http://192.168.1.10:8096", "", "", true},
		{"allowlisted origin", "192.168.1.50:9000", "192.168.1.10:8096", "", "https://files.example.org", "", "", true},
		{"evil origin rejected", "127.0.0.1:9000", "satchel.example.com", "https", "https://evil.example", "", "", false},
		{"cross-site fetch rejected", "127.0.0.1:9000", "satchel.example.com", "https", "https://satchel.example.com", "", "cross-site", false},
		{"untrusted spoofed scheme rejected", "203.0.113.9:9000", "satchel.example.com", "https", "https://satchel.example.com", "", "", false},
		{"malformed origin rejected", "192.168.1.50:9000", "192.168.1.10:8096", "", "not-a-url", "", "", false},
		{"same-origin referer allowed", "192.168.1.50:9000", "192.168.1.10:8096", "", "", "http://192.168.1.10:8096/login", "", true},
		{"evil referer rejected", "192.168.1.50:9000", "192.168.1.10:8096", "", "", "https://evil.example/page", "", false},
		{"no origin or referer allowed", "192.168.1.50:9000", "192.168.1.10:8096", "", "", "", "", true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "http://"+tc.host+"/api/login", nil)
			req.RemoteAddr = tc.remoteAddr
			req.Host = tc.host
			if tc.xfp != "" {
				req.Header.Set("X-Forwarded-Proto", tc.xfp)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if tc.referer != "" {
				req.Header.Set("Referer", tc.referer)
			}
			if tc.fetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", tc.fetchSite)
			}
			if got := IsSameOrigin(req, trusted, allowlist); got != tc.want {
				t.Fatalf("IsSameOrigin = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestRateLimiterBlocksAfterMaxAttempts(t *testing.T) {
	rl := NewRateLimiter(3, 60*time.Millisecond)

	for i := 0; i < 3; i++ {
		if !rl.Allow("192.168.1.10") {
			t.Fatalf("expected attempt %d to be allowed", i+1)
		}
		rl.RecordFailure("192.168.1.10")
	}
	if rl.Allow("192.168.1.10") {
		t.Fatal("expected key to be blocked after maxAttempts failures")
	}
	if !rl.Allow("192.168.1.11") {
		t.Fatal("expected unrelated key to remain allowed")
	}

	rl.Reset("192.168.1.10")
	if !rl.Allow("192.168.1.10") {
		t.Fatal("expected key to be allowed after Reset")
	}

	for i := 0; i < 3; i++ {
		rl.RecordFailure("192.168.1.12")
	}
	if rl.Allow("192.168.1.12") {
		t.Fatal("expected key to be blocked before window expires")
	}
	time.Sleep(80 * time.Millisecond)
	if !rl.Allow("192.168.1.12") {
		t.Fatal("expected key to be allowed after window expires")
	}

	capped := NewRateLimiter(2, time.Minute)
	for i := 0; i < 2100; i++ {
		capped.RecordFailure(fmt.Sprintf("ip-%d", i))
	}
	capped.mu.Lock()
	n := len(capped.entries)
	capped.mu.Unlock()
	if n > 2048 {
		t.Fatalf("expected rate limiter map capped at 2048, got %d", n)
	}
}

func TestEffectiveSchemeRightmostXFP(t *testing.T) {
	trusted, err := config.ParseTrustedProxies([]string{"127.0.0.1"})
	if err != nil {
		t.Fatalf("ParseTrustedProxies: %v", err)
	}

	cases := []struct {
		name       string
		remoteAddr string
		xfpHeaders []string
		want       string
	}{
		{"single https", "127.0.0.1:4000", []string{"https"}, "https"},
		{"rightmost http overrides spoofed https", "127.0.0.1:4000", []string{"https, http"}, "http"},
		{"multiple headers rightmost http", "127.0.0.1:4000", []string{"https", "http"}, "http"},
		{"multiple headers rightmost https", "127.0.0.1:4000", []string{"http", "https"}, "https"},
		{"ignores trailing empty entries", "127.0.0.1:4000", []string{"http, https, , "}, "https"},
		{"untrusted peer ignored", "203.0.113.9:4000", []string{"https"}, "http"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://satchel.local/", nil)
			req.RemoteAddr = tc.remoteAddr
			for _, v := range tc.xfpHeaders {
				req.Header.Add("X-Forwarded-Proto", v)
			}
			if got := EffectiveScheme(req, trusted); got != tc.want {
				t.Fatalf("EffectiveScheme = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRateLimitIP(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"198.51.100.7", "198.51.100.7"},
		{"::ffff:198.51.100.7", "198.51.100.7"},
		{"2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2::/64"},
		{"2001:db8:1:2::1", "2001:db8:1:2::/64"},
		{"[2001:db8:1:2:9::ff]", "2001:db8:1:2::/64"},
		{"not-an-ip", "not-an-ip"},
	}
	for _, tc := range cases {
		if got := RateLimitIP(tc.in); got != tc.want {
			t.Errorf("RateLimitIP(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRateLimiterHashesKeysReserveAndEvictsColdEntries(t *testing.T) {
	longKey := "198.51.100.1\x00" + strings.Repeat("a", 8192)
	rl := NewRateLimiter(3, time.Minute)
	if !rl.Reserve(longKey) {
		t.Fatal("expected first Reserve to succeed")
	}
	rl.mu.Lock()
	if len(rl.entries) != 1 {
		rl.mu.Unlock()
		t.Fatalf("expected 1 entry, got %d", len(rl.entries))
	}
	for k := range rl.entries {
		if len(k) != 64 || k == longKey {
			rl.mu.Unlock()
			t.Fatalf("expected 64-char SHA-256 hex key, got len=%d", len(k))
		}
	}
	rl.mu.Unlock()

	// Concurrent Reserve must atomically admit at most maxAttempts callers.
	burst := NewRateLimiter(5, time.Minute)
	var admitted atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if burst.Reserve("victim-key") {
				admitted.Add(1)
			}
		}()
	}
	close(start)
	wg.Wait()
	if got := admitted.Load(); got != 5 {
		t.Fatalf("concurrent Reserve admitted %d, want 5", got)
	}
	if burst.Allow("victim-key") {
		t.Fatal("expected victim-key to be blocked after Reserve exhausted maxAttempts")
	}

	// Eviction must drop fewest-attempt entries instead of hot locked-out victims.
	ev := NewRateLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		if !ev.Reserve("hot-victim") {
			t.Fatalf("hot-victim reserve %d failed", i)
		}
	}
	for i := 0; i < defaultMaxRateLimitKeys+50; i++ {
		if !ev.Reserve(fmt.Sprintf("spray-%d", i)) {
			t.Fatalf("spray-%d reserve failed", i)
		}
	}
	if ev.Allow("hot-victim") {
		t.Fatal("expected hot-victim to survive eviction of 1-attempt spray keys")
	}
	if ev.Reserve("hot-victim") {
		t.Fatal("expected Reserve on hot-victim to remain blocked")
	}
}

func strPtr(s string) *string  { return &s }
func strPtrPtr(s *string) **string { return &s }

func TestAuthenticateByUsernameOrEmail(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	ctx := context.Background()

	u, err := store.CreateUser(ctx, "alice", "Alice", "user", "secret-pass-1", nil)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	email := "alice@example.com"
	updated, err := store.UpdateProfile(ctx, u.ID, ProfilePatch{Email: strPtrPtr(&email)})
	if err != nil {
		t.Fatalf("UpdateProfile set email: %v", err)
	}
	if updated.Email == nil || *updated.Email != "alice@example.com" {
		t.Fatalf("expected email alice@example.com, got %v", updated.Email)
	}

	gotUser, err := store.Authenticate(ctx, "ALICE", "secret-pass-1")
	if err != nil {
		t.Fatalf("login by username failed: %v", err)
	}
	if gotUser.Email == nil || *gotUser.Email != "alice@example.com" {
		t.Fatalf("Authenticate by username missing email: %v", gotUser.Email)
	}

	gotEmail, err := store.Authenticate(ctx, "Alice@Example.COM", "secret-pass-1")
	if err != nil {
		t.Fatalf("login by email failed: %v", err)
	}
	if gotEmail.ID != u.ID {
		t.Fatalf("login by email returned wrong user %s, want %s", gotEmail.ID, u.ID)
	}

	disabled := true
	if _, err := store.UpdateUser(ctx, u.ID, UserPatch{Disabled: &disabled}); err != nil {
		t.Fatalf("disable user: %v", err)
	}
	if _, err := store.Authenticate(ctx, "alice@example.com", "secret-pass-1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected ErrInvalidCredentials for disabled user email login, got %v", err)
	}
}

func TestUpdateProfileValidationAndUniqueness(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	ctx := context.Background()

	alice, err := store.CreateUser(ctx, "alice", "Alice", "user", "secret-pass-1", nil)
	if err != nil {
		t.Fatalf("CreateUser alice: %v", err)
	}
	bob, err := store.CreateUser(ctx, "bob", "Bob", "user", "secret-pass-2", nil)
	if err != nil {
		t.Fatalf("CreateUser bob: %v", err)
	}

	// Reject username containing @, whitespace, or > 64 chars.
	for _, bad := range []string{"", "   ", "bob@example.com", "has space", strings.Repeat("a", 65)} {
		if _, err := store.UpdateProfile(ctx, alice.ID, ProfilePatch{Username: strPtr(bad)}); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("username %q: got err %v, want ErrInvalidInput", bad, err)
		}
	}
	// CreateUser must also reject @ or whitespace in username.
	if _, err := store.CreateUser(ctx, "evil@example.com", "Evil", "user", "secret-pass-3", nil); !errors.Is(err, ErrInvalidInput) {
		t.Errorf("CreateUser with @ username: got err %v, want ErrInvalidInput", err)
	}

	// Reject invalid email formats.
	for _, bad := range []string{"not-an-email", "Alice <alice@example.com>", "a@localhost", "a b@example.com", strings.Repeat("a", 250) + "@b.com"} {
		if _, err := store.UpdateProfile(ctx, alice.ID, ProfilePatch{Email: strPtrPtr(strPtr(bad))}); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("email %q: got err %v, want ErrInvalidInput", bad, err)
		}
	}

	// Valid email is normalized to lowercase.
	updated, err := store.UpdateProfile(ctx, alice.ID, ProfilePatch{
		DisplayName: strPtr("  Alice Wonderland  "),
		Username:    strPtr("alice_w"),
		Email:       strPtrPtr(strPtr("  Alice.W@Example.COM ")),
	})
	if err != nil {
		t.Fatalf("UpdateProfile valid: %v", err)
	}
	if updated.DisplayName != "Alice Wonderland" || updated.Username != "alice_w" {
		t.Fatalf("unexpected updated fields: %+v", updated)
	}
	if updated.Email == nil || *updated.Email != "alice.w@example.com" {
		t.Fatalf("expected normalized email, got %v", updated.Email)
	}

	// Duplicate username / email return distinct errors (case-insensitive).
	if _, err := store.UpdateProfile(ctx, bob.ID, ProfilePatch{Username: strPtr("ALICE_W")}); !errors.Is(err, ErrDuplicateUsername) {
		t.Fatalf("duplicate username err = %v, want ErrDuplicateUsername", err)
	}
	if _, err := store.UpdateProfile(ctx, bob.ID, ProfilePatch{Email: strPtrPtr(strPtr("ALICE.W@example.com"))}); !errors.Is(err, ErrDuplicateEmail) {
		t.Fatalf("duplicate email err = %v, want ErrDuplicateEmail", err)
	}

	// Empty string clears email to NULL.
	cleared, err := store.UpdateProfile(ctx, alice.ID, ProfilePatch{Email: strPtrPtr(strPtr(""))})
	if err != nil {
		t.Fatalf("clear email: %v", err)
	}
	if cleared.Email != nil {
		t.Fatalf("expected nil email after clearing, got %q", *cleared.Email)
	}

	// SessionStore.Lookup must reflect email on the returned User.
	sessions := NewSessionStore(database, "auto", nil)
	tok, _, err := sessions.Create(ctx, bob.ID, "127.0.0.1", "ua")
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	bobEmail := "bob@example.com"
	if _, err := store.UpdateProfile(ctx, bob.ID, ProfilePatch{Email: strPtrPtr(&bobEmail)}); err != nil {
		t.Fatalf("set bob email: %v", err)
	}
	lookedUp, err := sessions.Lookup(ctx, tok)
	if err != nil {
		t.Fatalf("session lookup: %v", err)
	}
	if lookedUp.Email == nil || *lookedUp.Email != "bob@example.com" {
		t.Fatalf("session lookup email = %v, want bob@example.com", lookedUp.Email)
	}
}

func TestVerifyUserPasswordAndChangePassword(t *testing.T) {
	database := openTestDB(t)
	store := NewUserStore(database)
	sessions := NewSessionStore(database, "auto", nil)
	ctx := context.Background()

	alice, err := store.CreateUser(ctx, "alice", "Alice", "user", "old-pass-123", nil)
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	ok, err := store.VerifyUserPassword(ctx, alice.ID, "old-pass-123")
	if err != nil || !ok {
		t.Fatalf("VerifyUserPassword correct: ok=%v err=%v", ok, err)
	}
	ok, err = store.VerifyUserPassword(ctx, alice.ID, "wrong-pass")
	if err != nil || ok {
		t.Fatalf("VerifyUserPassword wrong: ok=%v err=%v", ok, err)
	}

	desktopTok, _, err := sessions.Create(ctx, alice.ID, "127.0.0.1", "desktop")
	if err != nil {
		t.Fatalf("create desktop session: %v", err)
	}
	mobileTok, _, err := sessions.Create(ctx, alice.ID, "127.0.0.2", "mobile")
	if err != nil {
		t.Fatalf("create mobile session: %v", err)
	}

	if err := store.ChangePassword(ctx, alice.ID, "short", desktopTok); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for short password, got %v", err)
	}

	if err := store.ChangePassword(ctx, alice.ID, "new-strong-pass-456", desktopTok); err != nil {
		t.Fatalf("ChangePassword: %v", err)
	}

	if _, err := sessions.Lookup(ctx, desktopTok); err != nil {
		t.Fatalf("expected current desktop session to stay active, got %v", err)
	}
	if _, err := sessions.Lookup(ctx, mobileTok); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected other mobile session to be revoked, got %v", err)
	}
	if _, err := store.Authenticate(ctx, "alice", "old-pass-123"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("expected old password to fail, got %v", err)
	}
	if _, err := store.Authenticate(ctx, "alice", "new-strong-pass-456"); err != nil {
		t.Fatalf("expected new password to succeed, got %v", err)
	}
}
