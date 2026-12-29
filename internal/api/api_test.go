package api_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"satchel/internal/api"
	"satchel/internal/audit"
	"satchel/internal/auth"
	"satchel/internal/config"
	"satchel/internal/db"
	"satchel/internal/shares"
	"satchel/internal/storage"
)

const (
	wantDefaultCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'"
	wantPDFCSP     = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'self'"
)

type testEnv struct {
	t        *testing.T
	cfg      config.Config
	db       *db.DB
	audit    *audit.Logger
	users    *auth.UserStore
	sessions *auth.SessionStore
	storage  *storage.Manager
	shares   *shares.Service
	handler  http.Handler
}

func newTestEnvWithLimiters(t *testing.T, mutateCfg func(*config.Config), loginRL, shareRL *auth.RateLimiter) *testEnv {
	t.Helper()
	dataDir := t.TempDir()
	cfg := config.Config{
		ListenAddr:          ":0",
		DataDir:             dataDir,
		CookieSecure:        "auto",
		BaseURL:             "http://satchel.local",
		ChunkBytes:          64 * 1024,
		ShareMaxUploadBytes: 1024 * 1024,
		ShareMaxFileBytes:   512 * 1024,
		TrashDays:           30,
	}
	if mutateCfg != nil {
		mutateCfg(&cfg)
	}

	database, err := db.Open(dataDir)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	auditor := audit.NewLogger(database)
	userStore := auth.NewUserStore(database)
	sessionStore := auth.NewSessionStore(database, cfg.CookieSecure, cfg.TrustedProxies)
	store := storage.NewManager(database, dataDir)
	shareSvc := shares.NewService(database, store, userStore, cfg.ShareMaxUploadBytes, cfg.ShareMaxFileBytes)

	staticFS := fstest.MapFS{
		"index.html":      {Data: []byte("<!doctype html><html><body>satchel</body></html>")},
		"assets/app-1.js": {Data: []byte("console.log('satchel')")},
	}

	if loginRL == nil {
		loginRL = auth.NewRateLimiter(10, 15*time.Minute)
	}
	if shareRL == nil {
		shareRL = auth.NewRateLimiter(10, 15*time.Minute)
	}

	h := api.NewHandler(api.Deps{
		Cfg:      cfg,
		DB:       database,
		Audit:    auditor,
		Users:    userStore,
		Sessions: sessionStore,
		LoginRL:  loginRL,
		ShareRL:  shareRL,
		UploadRL: auth.NewRateLimiter(100, time.Minute),
		Storage:  store,
		Shares:   shareSvc,
		StaticFS: staticFS,
	})

	return &testEnv{
		t:        t,
		cfg:      cfg,
		db:       database,
		audit:    auditor,
		users:    userStore,
		sessions: sessionStore,
		storage:  store,
		shares:   shareSvc,
		handler:  h,
	}
}

func newTestEnv(t *testing.T, mutateCfg func(*config.Config)) *testEnv {
	return newTestEnvWithLimiters(t, mutateCfg, nil, nil)
}

func (e *testEnv) createUser(username, displayName, role, password string, quota *int64) auth.User {
	e.t.Helper()
	u, err := e.users.CreateUser(context.Background(), username, displayName, role, password, quota)
	if err != nil {
		e.t.Fatalf("create user %s: %v", username, err)
	}
	return u
}

func (e *testEnv) writeUserFile(ownerID, relPath string, data []byte) {
	e.t.Helper()
	dir, err := e.storage.UserDir(ownerID)
	if err != nil {
		e.t.Fatalf("user dir: %v", err)
	}
	full := filepath.Join(dir, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		e.t.Fatalf("mkdir parent: %v", err)
	}
	if err := os.WriteFile(full, data, 0o640); err != nil {
		e.t.Fatalf("write file %s: %v", relPath, err)
	}
}

func (e *testEnv) doJSON(method, target string, body any, cookies []*http.Cookie, headers map[string]string) *httptest.ResponseRecorder {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, target, reader)
	req.RemoteAddr = "192.168.1.50:12345"
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for _, c := range cookies {
		req.AddCookie(c)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec
}

func (e *testEnv) login(username, password string) []*http.Cookie {
	e.t.Helper()
	rec := e.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
		"username": username,
		"password": password,
	}, nil, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("login %s failed: %d %s", username, rec.Code, rec.Body.String())
	}
	return rec.Result().Cookies()
}

func (e *testEnv) uploadChunked(targetBase, destRel, filename string, data []byte, cookies []*http.Cookie) (int, []byte) {
	e.t.Helper()
	initRec := e.doJSON(http.MethodPost, targetBase, map[string]any{
		"dest_rel_path": destRel,
		"filename":      filename,
		"total_size":    len(data),
	}, cookies, nil)
	if initRec.Code != http.StatusCreated {
		return initRec.Code, initRec.Body.Bytes()
	}
	var sess struct {
		ID          string `json:"id"`
		TotalChunks int    `json:"total_chunks"`
		ChunkSize   int    `json:"chunk_size"`
	}
	if err := json.Unmarshal(initRec.Body.Bytes(), &sess); err != nil {
		e.t.Fatalf("decode upload session: %v", err)
	}
	for i := 0; i < sess.TotalChunks; i++ {
		start := i * sess.ChunkSize
		end := start + sess.ChunkSize
		if end > len(data) {
			end = len(data)
		}
		req := httptest.NewRequest(http.MethodPut, targetBase+"/"+sess.ID+"/chunks/"+itoa(i), bytes.NewReader(data[start:end]))
		req.RemoteAddr = "192.168.1.50:12345"
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		e.handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			return rec.Code, rec.Body.Bytes()
		}
	}
	compRec := e.doJSON(http.MethodPost, targetBase+"/"+sess.ID+"/complete", nil, cookies, nil)
	return compRec.Code, compRec.Body.Bytes()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

func assertSecurityHeaders(t *testing.T, h http.Header, wantCSP, wantXFO string) {
	t.Helper()
	if got := h.Get("Content-Security-Policy"); got != wantCSP {
		t.Errorf("CSP mismatch:\n got: %q\nwant: %q", got, wantCSP)
	}
	if got := h.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := h.Get("X-Frame-Options"); got != wantXFO {
		t.Errorf("X-Frame-Options = %q, want %q", got, wantXFO)
	}
	if got := h.Get("Referrer-Policy"); got != "same-origin" {
		t.Errorf("Referrer-Policy = %q, want same-origin", got)
	}
}

func TestSecurityHeadersAndExactCSP(t *testing.T) {
	env := newTestEnv(t, nil)

	// SPA route fallback
	rec := env.doJSON(http.MethodGet, "http://satchel.local/s/some-token", nil, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("SPA fallback status = %d, want 200", rec.Code)
	}
	assertSecurityHeaders(t, rec.Header(), wantDefaultCSP, "DENY")
	if !strings.Contains(rec.Body.String(), "satchel") {
		t.Errorf("unexpected SPA body: %s", rec.Body.String())
	}

	// Immutable hashed asset cache headers
	assetRec := env.doJSON(http.MethodGet, "http://satchel.local/assets/app-1.js", nil, nil, nil)
	if assetRec.Code != http.StatusOK {
		t.Fatalf("asset status = %d, want 200", assetRec.Code)
	}
	assertSecurityHeaders(t, assetRec.Header(), wantDefaultCSP, "DENY")
	if cc := assetRec.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Errorf("expected immutable Cache-Control on assets/, got %q", cc)
	}

	// Unmatched API route returns JSON 404, not SPA index.html
	api404 := env.doJSON(http.MethodGet, "http://satchel.local/api/does-not-exist", nil, nil, nil)
	if api404.Code != http.StatusNotFound {
		t.Fatalf("unknown API status = %d, want 404", api404.Code)
	}
	assertSecurityHeaders(t, api404.Header(), wantDefaultCSP, "DENY")
	if ct := api404.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Errorf("unknown API Content-Type = %q, want application/json", ct)
	}
}

func TestUploaderDropBoxBlocksListDownloadPreviewDelete(t *testing.T) {
	env := newTestEnv(t, nil)
	owner := env.createUser("alice", "Alice", "user", "secret-pass-1", nil)
	env.writeUserFile(owner.ID, "dropbox/existing.txt", []byte("private"))

	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:       owner.ID,
		TargetRelPath: "dropbox",
		Mode:          shares.ModeToken,
		Permission:    shares.PermUploader,
		Label:         "Send files here",
	})
	if err != nil {
		t.Fatalf("create uploader share: %v", err)
	}

	base := "http://satchel.local/api/s/" + sh.Token

	// Safe metadata must not leak owner_id or internal paths.
	metaRec := env.doJSON(http.MethodGet, base, nil, nil, nil)
	if metaRec.Code != http.StatusOK {
		t.Fatalf("GET metadata = %d %s", metaRec.Code, metaRec.Body.String())
	}
	metaBody := metaRec.Body.String()
	for _, forbidden := range []string{"owner_id", "target_rel_path", "passcode_hash", owner.ID} {
		if strings.Contains(metaBody, forbidden) {
			t.Errorf("share metadata leaked %q: %s", forbidden, metaBody)
		}
	}

	// Read / destructive endpoints must be denied.
	for _, tc := range []struct {
		method string
		url    string
		body   any
	}{
		{http.MethodGet, base + "/list", nil},
		{http.MethodGet, base + "/download?path=existing.txt", nil},
		{http.MethodGet, base + "/preview?path=existing.txt", nil},
		{http.MethodPost, base + "/delete", map[string]any{"paths": []string{"existing.txt"}}},
		{http.MethodPost, base + "/rename", map[string]any{"path": "existing.txt", "new_name": "hacked.txt"}},
		{http.MethodPost, base + "/move", map[string]any{"paths": []string{"existing.txt"}, "dest_dir": ""}},
	} {
		rec := env.doJSON(tc.method, tc.url, tc.body, nil, nil)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s = %d, want 403 (%s)", tc.method, tc.url, rec.Code, rec.Body.String())
		}
	}

	// mkdir and upload must succeed.
	mkRec := env.doJSON(http.MethodPost, base+"/mkdir", map[string]string{"parent_path": "", "name": "incoming"}, nil, nil)
	if mkRec.Code != http.StatusCreated {
		t.Fatalf("uploader mkdir = %d %s", mkRec.Code, mkRec.Body.String())
	}
	code, resp := env.uploadChunked(base+"/uploads", "incoming", "hello.txt", []byte("from guest"), nil)
	if code != http.StatusOK {
		t.Fatalf("uploader chunked upload = %d %s", code, string(resp))
	}
	if strings.Contains(string(resp), "dropbox/") {
		t.Errorf("upload response leaked owner parent path: %s", string(resp))
	}
}

func TestRangePreviewDoesNotConsumeMaxDownloads(t *testing.T) {
	env := newTestEnv(t, nil)
	owner := env.createUser("alice", "Alice", "user", "secret-pass-1", nil)
	payload := []byte("0123456789abcdefghijklmnopqrstuvwxyz")
	env.writeUserFile(owner.ID, "media/clip.mp4", payload)

	maxDL := 1
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:       owner.ID,
		TargetRelPath: "media/clip.mp4",
		Mode:          shares.ModeToken,
		Permission:    shares.PermViewer,
		MaxDownloads:  &maxDL,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}
	base := "http://satchel.local/api/s/" + sh.Token

	// 3 Range preview requests must not consume max_downloads.
	for i := 0; i < 3; i++ {
		rec := env.doJSON(http.MethodGet, base+"/preview", nil, nil, map[string]string{
			"Range": "bytes=0-10",
		})
		if rec.Code != http.StatusPartialContent {
			t.Fatalf("preview range %d status = %d, want 206 (%s)", i, rec.Code, rec.Body.String())
		}
		if rec.Body.String() != "0123456789a" {
			t.Fatalf("preview range %d body = %q", i, rec.Body.String())
		}
	}

	// Continuation Range request (N > 0) before any full download must be rejected (410).
	prematureCont := env.doJSON(http.MethodGet, base+"/download", nil, nil, map[string]string{
		"Range": "bytes=1-",
	})
	if prematureCont.Code != http.StatusGone {
		t.Fatalf("download continuation before first download = %d, want 410 (%s)", prematureCont.Code, prematureCont.Body.String())
	}

	// Share with max_downloads=0 must also reject Range continuation with 410.
	zeroDL := 0
	zeroShare, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:       owner.ID,
		TargetRelPath: "media/clip.mp4",
		Mode:          shares.ModeToken,
		Permission:    shares.PermViewer,
		MaxDownloads:  &zeroDL,
	})
	if err != nil {
		t.Fatalf("create zero max_downloads share: %v", err)
	}
	zeroCont := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+zeroShare.Token+"/download", nil, nil, map[string]string{
		"Range": "bytes=1-",
	})
	if zeroCont.Code != http.StatusGone {
		t.Fatalf("max_downloads=0 continuation = %d, want 410 (%s)", zeroCont.Code, zeroCont.Body.String())
	}

	// First full download succeeds.
	dl1 := env.doJSON(http.MethodGet, base+"/download", nil, nil, nil)
	if dl1.Code != http.StatusOK {
		t.Fatalf("first download status = %d, want 200 (%s)", dl1.Code, dl1.Body.String())
	}
	if !bytes.Equal(dl1.Body.Bytes(), payload) {
		t.Fatalf("first download body mismatch")
	}

	// Continuation Range request (N > 0) after initial full download is allowed.
	contRec := env.doJSON(http.MethodGet, base+"/download", nil, nil, map[string]string{
		"Range": "bytes=5-10",
	})
	if contRec.Code != http.StatusPartialContent {
		t.Fatalf("download continuation after full download = %d, want 206 (%s)", contRec.Code, contRec.Body.String())
	}
	if contRec.Body.String() != "56789a" {
		t.Fatalf("download continuation body = %q, want 56789a", contRec.Body.String())
	}

	// Second full download is rejected.
	dl2 := env.doJSON(http.MethodGet, base+"/download", nil, nil, nil)
	if dl2.Code != http.StatusGone && dl2.Code != http.StatusForbidden && dl2.Code != http.StatusTooManyRequests {
		t.Fatalf("second download status = %d, want limit rejection (410/403/429)", dl2.Code)
	}
}

func TestPreviewForcesAttachmentForActiveContentAndFakePDF(t *testing.T) {
	env := newTestEnv(t, nil)
	owner := env.createUser("alice", "Alice", "user", "secret-pass-1", nil)
	cookies := env.login("alice", "secret-pass-1")

	env.writeUserFile(owner.ID, "xss.svg", []byte(`<svg onload="alert(1)"></svg>`))
	env.writeUserFile(owner.ID, "page.html", []byte(`<script>alert(1)</script>`))
	env.writeUserFile(owner.ID, "bad.pdf", []byte(`<html>not a pdf</html>`))
	env.writeUserFile(owner.ID, "real.pdf", []byte("%PDF-1.7\n1 0 obj<<>>endobj\n"))

	for _, name := range []string{"xss.svg", "page.html", "bad.pdf"} {
		rec := env.doJSON(http.MethodGet, "http://satchel.local/api/files/preview?path="+name, nil, cookies, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("preview %s status = %d", name, rec.Code)
		}
		assertSecurityHeaders(t, rec.Header(), wantDefaultCSP, "DENY")
		disp := rec.Header().Get("Content-Disposition")
		if !strings.HasPrefix(disp, "attachment") {
			t.Errorf("%s Content-Disposition = %q, want attachment", name, disp)
		}
		if ct := rec.Header().Get("Content-Type"); ct == "application/pdf" || strings.Contains(ct, "html") || strings.Contains(ct, "svg") {
			t.Errorf("%s unsafe Content-Type = %q", name, ct)
		}
	}

	// as=text serves strictly text/plain; charset=utf-8 with nosniff and DENY.
	txtRec := env.doJSON(http.MethodGet, "http://satchel.local/api/files/preview?path=page.html&as=text", nil, cookies, nil)
	if txtRec.Code != http.StatusOK {
		t.Fatalf("preview page.html?as=text status = %d", txtRec.Code)
	}
	assertSecurityHeaders(t, txtRec.Header(), wantDefaultCSP, "DENY")
	if ct := txtRec.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		t.Errorf("as=text Content-Type = %q, want text/plain; charset=utf-8", ct)
	}

	// Valid %PDF-1.7 served inline with SAMEORIGIN + frame-ancestors 'self'.
	pdfRec := env.doJSON(http.MethodGet, "http://satchel.local/api/files/preview?path=real.pdf", nil, cookies, nil)
	if pdfRec.Code != http.StatusOK {
		t.Fatalf("preview real.pdf status = %d", pdfRec.Code)
	}
	assertSecurityHeaders(t, pdfRec.Header(), wantPDFCSP, "SAMEORIGIN")
	if ct := pdfRec.Header().Get("Content-Type"); ct != "application/pdf" {
		t.Errorf("real.pdf Content-Type = %q, want application/pdf", ct)
	}
	if disp := pdfRec.Header().Get("Content-Disposition"); !strings.HasPrefix(disp, "inline") {
		t.Errorf("real.pdf Content-Disposition = %q, want inline", disp)
	}
}

func TestMoveSyncsShareAndTrashHidesShare(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	bob := env.createUser("bob", "Bob", "user", "bob-pass-1", nil)
	env.writeUserFile(alice.ID, "projects/alpha/notes.txt", []byte("roadmap"))

	aliceCookies := env.login("alice", "alice-pass-1")
	bobCookies := env.login("bob", "bob-pass-1")

	mk := env.doJSON(http.MethodPost, "http://satchel.local/api/files/mkdir", map[string]string{
		"parent_path": "", "name": "archive",
	}, aliceCookies, nil)
	if mk.Code != http.StatusCreated {
		t.Fatalf("mkdir archive = %d %s", mk.Code, mk.Body.String())
	}

	shRec := env.doJSON(http.MethodPost, "http://satchel.local/api/shares", map[string]any{
		"target_rel_path": "projects/alpha",
		"mode":            "users",
		"permission":      "viewer",
		"label":           "Alpha",
		"users":           []map[string]any{{"user_id": bob.ID}},
	}, aliceCookies, nil)
	if shRec.Code != http.StatusCreated {
		t.Fatalf("create share = %d %s", shRec.Code, shRec.Body.String())
	}
	var created struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(shRec.Body.Bytes(), &created)

	// Move projects/alpha -> archive/alpha; share must keep working.
	mvRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/move", map[string]any{
		"paths":    []string{"projects/alpha"},
		"dest_dir": "archive",
	}, aliceCookies, nil)
	if mvRec.Code != http.StatusOK {
		t.Fatalf("move = %d %s", mvRec.Code, mvRec.Body.String())
	}

	listRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+created.Token+"/list", nil, bobCookies, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("shared list after move = %d %s", listRec.Code, listRec.Body.String())
	}
	if strings.Contains(listRec.Body.String(), "archive/alpha") {
		t.Errorf("shared list leaked owner parent path: %s", listRec.Body.String())
	}

	// Move to Trash; share must disappear from Bob's with-me list and return 404.
	delRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/delete", map[string]any{
		"paths": []string{"archive/alpha"},
	}, aliceCookies, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete = %d %s", delRec.Code, delRec.Body.String())
	}

	withMe := env.doJSON(http.MethodGet, "http://satchel.local/api/shares/with-me", nil, bobCookies, nil)
	if withMe.Code != http.StatusOK {
		t.Fatalf("with-me = %d %s", withMe.Code, withMe.Body.String())
	}
	if strings.Contains(withMe.Body.String(), created.Token) {
		t.Errorf("trashed share still visible in with-me: %s", withMe.Body.String())
	}

	goneRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+created.Token, nil, bobCookies, nil)
	if goneRec.Code != http.StatusNotFound {
		t.Errorf("trashed share GET = %d, want 404", goneRec.Code)
	}
}

func TestUsersShareAndDirectoryAutocomplete(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice A", "user", "alice-pass-1", nil)
	bob := env.createUser("bob", "Bob Builder", "user", "bob-pass-1", nil)
	_ = env.createUser("carol", "Carol C", "user", "carol-pass-1", nil)
	env.writeUserFile(alice.ID, "secret/parent/doc.txt", []byte("team doc"))

	aliceCookies := env.login("alice", "alice-pass-1")
	bobCookies := env.login("bob", "bob-pass-1")

	// Directory excludes self and exposes only minimal fields.
	dirRec := env.doJSON(http.MethodGet, "http://satchel.local/api/users/directory?q=b", nil, aliceCookies, nil)
	if dirRec.Code != http.StatusOK {
		t.Fatalf("directory = %d %s", dirRec.Code, dirRec.Body.String())
	}
	if strings.Contains(dirRec.Body.String(), "alice") || !strings.Contains(dirRec.Body.String(), "bob") {
		t.Errorf("unexpected directory payload: %s", dirRec.Body.String())
	}
	for _, forbidden := range []string{"password", "quota_bytes", "used_bytes", "role"} {
		if strings.Contains(dirRec.Body.String(), forbidden) {
			t.Errorf("directory leaked %q: %s", forbidden, dirRec.Body.String())
		}
	}

	// Share with Bob; verify with-me projects target_name without target_rel_path.
	shRec := env.doJSON(http.MethodPost, "http://satchel.local/api/shares", map[string]any{
		"target_rel_path": "secret/parent/doc.txt",
		"mode":            "users",
		"permission":      "viewer",
		"label":           "Read me",
		"users":           []map[string]any{{"user_id": bob.ID}},
	}, aliceCookies, nil)
	if shRec.Code != http.StatusCreated {
		t.Fatalf("create share = %d %s", shRec.Code, shRec.Body.String())
	}
	var sh struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(shRec.Body.Bytes(), &sh)

	withMe := env.doJSON(http.MethodGet, "http://satchel.local/api/shares/with-me", nil, bobCookies, nil)
	if withMe.Code != http.StatusOK {
		t.Fatalf("with-me = %d %s", withMe.Code, withMe.Body.String())
	}
	body := withMe.Body.String()
	if strings.Contains(body, "secret/parent") || strings.Contains(body, "target_rel_path") {
		t.Errorf("with-me leaked parent path: %s", body)
	}
	if !strings.Contains(body, `"target_name":"doc.txt"`) {
		t.Errorf("with-me missing target_name doc.txt: %s", body)
	}

	// Carol is denied access; anonymous sees requires_login.
	carolCookies := env.login("carol", "carol-pass-1")
	carolRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token+"/download", nil, carolCookies, nil)
	if carolRec.Code != http.StatusForbidden {
		t.Errorf("carol download = %d, want 403", carolRec.Code)
	}
	anonMeta := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token, nil, nil, nil)
	if anonMeta.Code != http.StatusOK || !strings.Contains(anonMeta.Body.String(), `"requires_login":true`) {
		t.Errorf("anon users-share meta = %d %s", anonMeta.Code, anonMeta.Body.String())
	}
}

func TestAdminEndpointsRequireAdminRole(t *testing.T) {
	env := newTestEnv(t, nil)
	admin := env.createUser("admin", "Admin", "admin", "admin-pass-1", nil)
	_ = env.createUser("user", "User", "user", "user-pass-1", nil)

	userCookies := env.login("user", "user-pass-1")
	adminCookies := env.login("admin", "admin-pass-1")

	endpoints := []struct {
		method string
		url    string
		body   any
	}{
		{http.MethodGet, "http://satchel.local/api/admin/users", nil},
		{http.MethodPost, "http://satchel.local/api/admin/users", map[string]any{"username": "x", "role": "user", "password": "pw"}},
		{http.MethodPost, "http://satchel.local/api/admin/storage/recalculate", nil},
		{http.MethodGet, "http://satchel.local/api/admin/settings", nil},
		{http.MethodPut, "http://satchel.local/api/admin/settings", map[string]any{"trash_retention_days": 14, "default_quota_bytes": -1, "registration_disabled": true}},
		{http.MethodGet, "http://satchel.local/api/admin/audit", nil},
	}

	for _, ep := range endpoints {
		anonRec := env.doJSON(ep.method, ep.url, ep.body, nil, nil)
		if anonRec.Code != http.StatusUnauthorized {
			t.Errorf("anon %s %s = %d, want 401", ep.method, ep.url, anonRec.Code)
		}
		userRec := env.doJSON(ep.method, ep.url, ep.body, userCookies, nil)
		if userRec.Code != http.StatusForbidden {
			t.Errorf("non-admin %s %s = %d, want 403", ep.method, ep.url, userRec.Code)
		}
	}

	okUsers := env.doJSON(http.MethodGet, "http://satchel.local/api/admin/users", nil, adminCookies, nil)
	if okUsers.Code != http.StatusOK {
		t.Fatalf("admin list users = %d %s", okUsers.Code, okUsers.Body.String())
	}
	okAudit := env.doJSON(http.MethodGet, "http://satchel.local/api/admin/audit", nil, adminCookies, nil)
	if okAudit.Code != http.StatusOK {
		t.Fatalf("admin audit = %d %s", okAudit.Code, okAudit.Body.String())
	}
	okSettings := env.doJSON(http.MethodPut, "http://satchel.local/api/admin/settings", map[string]any{
		"trash_retention_days":  14,
		"default_quota_bytes":   -1,
		"registration_disabled": true,
	}, adminCookies, nil)
	if okSettings.Code != http.StatusOK {
		t.Fatalf("admin put settings = %d %s", okSettings.Code, okSettings.Body.String())
	}
	// Partial update must preserve omitted default_quota_bytes instead of zeroing it to read-only.
	partial := env.doJSON(http.MethodPut, "http://satchel.local/api/admin/settings", map[string]any{
		"trash_retention_days": 21,
	}, adminCookies, nil)
	if partial.Code != http.StatusOK || !strings.Contains(partial.Body.String(), `"default_quota_bytes":-1`) {
		t.Fatalf("partial settings update = %d %s", partial.Code, partial.Body.String())
	}

	// Admin cannot disable or demote their own account.
	disableSelf := env.doJSON(http.MethodPatch, "http://satchel.local/api/admin/users/"+admin.ID, map[string]any{
		"disabled": true,
	}, adminCookies, nil)
	if disableSelf.Code != http.StatusBadRequest {
		t.Errorf("admin self-disable = %d, want 400", disableSelf.Code)
	}
	demoteSelf := env.doJSON(http.MethodPatch, "http://satchel.local/api/admin/users/"+admin.ID, map[string]any{
		"role": "user",
	}, adminCookies, nil)
	if demoteSelf.Code != http.StatusBadRequest {
		t.Errorf("admin self-demote = %d, want 400", demoteSelf.Code)
	}
}

func TestDualModeLoginCookieLANAndHTTPS(t *testing.T) {
	_, trustedNet, _ := net.ParseCIDR("10.0.0.0/8")
	env := newTestEnv(t, func(c *config.Config) {
		c.CookieSecure = "auto"
		c.TrustedProxies = []net.IPNet{*trustedNet}
	})
	_ = env.createUser("alice", "Alice", "user", "alice-pass-1", nil)

	// LAN plain HTTP -> Secure=false
	lanRec := env.doJSON(http.MethodPost, "http://192.168.1.10:8096/api/auth/login", map[string]string{
		"username": "alice", "password": "alice-pass-1",
	}, nil, nil)
	if lanRec.Code != http.StatusOK {
		t.Fatalf("LAN login = %d %s", lanRec.Code, lanRec.Body.String())
	}
	var lanCookie *http.Cookie
	for _, c := range lanRec.Result().Cookies() {
		if c.Name == auth.SessionCookieName {
			lanCookie = c
		}
	}
	if lanCookie == nil || lanCookie.Secure || !lanCookie.HttpOnly || lanCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected LAN cookie: %+v", lanCookie)
	}

	// Trusted proxy with X-Forwarded-Proto: https -> Secure=true
	req := httptest.NewRequest(http.MethodPost, "http://files.example.com/api/auth/login",
		strings.NewReader(`{"username":"alice","password":"alice-pass-1"}`))
	req.RemoteAddr = "10.0.0.5:4444"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-Proto", "https")
	httpsRec := httptest.NewRecorder()
	env.handler.ServeHTTP(httpsRec, req)
	if httpsRec.Code != http.StatusOK {
		t.Fatalf("HTTPS proxy login = %d %s", httpsRec.Code, httpsRec.Body.String())
	}
	var httpsCookie *http.Cookie
	for _, c := range httpsRec.Result().Cookies() {
		if c.Name == auth.SessionCookieName {
			httpsCookie = c
		}
	}
	if httpsCookie == nil || !httpsCookie.Secure || !httpsCookie.HttpOnly {
		t.Fatalf("unexpected HTTPS cookie: %+v", httpsCookie)
	}
}

func TestCSRFSameOriginAndSpoofedProto(t *testing.T) {
	_, trustedNet, _ := net.ParseCIDR("10.0.0.0/8")
	env := newTestEnv(t, func(c *config.Config) {
		c.CookieSecure = "auto"
		c.TrustedProxies = []net.IPNet{*trustedNet}
	})
	_ = env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	cookies := env.login("alice", "alice-pass-1")

	// Cross-origin POST rejected.
	crossRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/mkdir", map[string]string{
		"parent_path": "", "name": "evil",
	}, cookies, map[string]string{"Origin": "https://evil.example"})
	if crossRec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin status = %d, want 403", crossRec.Code)
	}

	// Same-origin POST succeeds.
	sameRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/mkdir", map[string]string{
		"parent_path": "", "name": "good",
	}, cookies, map[string]string{"Origin": "http://satchel.local"})
	if sameRec.Code != http.StatusCreated {
		t.Fatalf("same-origin status = %d, want 201 (%s)", sameRec.Code, sameRec.Body.String())
	}

	// Spoofed X-Forwarded-Proto from untrusted peer cannot claim https Origin.
	spoofReq := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/files/mkdir",
		strings.NewReader(`{"parent_path":"","name":"spoof"}`))
	spoofReq.RemoteAddr = "203.0.113.9:5555"
	spoofReq.Header.Set("Content-Type", "application/json")
	spoofReq.Header.Set("X-Forwarded-Proto", "https")
	spoofReq.Header.Set("Origin", "https://satchel.local")
	for _, c := range cookies {
		spoofReq.AddCookie(c)
	}
	spoofRec := httptest.NewRecorder()
	env.handler.ServeHTTP(spoofRec, spoofReq)
	if spoofRec.Code != http.StatusForbidden {
		t.Fatalf("spoofed proto status = %d, want 403", spoofRec.Code)
	}
}

func TestDownloadZipEndpoint(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	env.writeUserFile(alice.ID, "a.txt", []byte("alpha"))
	env.writeUserFile(alice.ID, "sub/b.txt", []byte("beta"))
	cookies := env.login("alice", "alice-pass-1")

	rec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/download-zip", map[string]any{
		"paths": []string{"a.txt", "sub"},
	}, cookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("download-zip = %d %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("zip Content-Type = %q, want application/zip", ct)
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		names[f.Name] = true
	}
	if !names["a.txt"] || !names["sub/b.txt"] {
		t.Fatalf("unexpected zip contents: %v", names)
	}
}

func TestRateLimitIsolatedPerAccountAndShare(t *testing.T) {
	env := newTestEnvWithLimiters(
		t,
		nil,
		auth.NewRateLimiter(2, 15*time.Minute),
		auth.NewRateLimiter(2, 15*time.Minute),
	)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	_ = env.createUser("admin", "Admin", "admin", "admin-pass-1", nil)
	env.writeUserFile(alice.ID, "a.txt", []byte("a"))
	env.writeUserFile(alice.ID, "b.txt", []byte("b"))

	// Two failed attempts lock out admin; logging in as alice must not reset admin's counter.
	for i := 0; i < 2; i++ {
		rec := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
			"username": "admin", "password": "wrong",
		}, nil, nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("admin wrong attempt %d = %d, want 401", i, rec.Code)
		}
	}
	if rec := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
		"username": "admin", "password": "admin-pass-1",
	}, nil, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("admin locked status = %d, want 429", rec.Code)
	}
	_ = env.login("alice", "alice-pass-1")
	if rec := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
		"username": "admin", "password": "admin-pass-1",
	}, nil, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("admin after alice login = %d, want 429", rec.Code)
	}

	// Two failed unlocks lock out share B; unlocking share A must not reset share B's counter.
	shA, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "a.txt", Mode: shares.ModeToken, Permission: shares.PermViewer, Passcode: "pass-a",
	})
	if err != nil {
		t.Fatalf("create share A: %v", err)
	}
	shB, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "b.txt", Mode: shares.ModeToken, Permission: shares.PermViewer, Passcode: "pass-b",
	})
	if err != nil {
		t.Fatalf("create share B: %v", err)
	}
	for i := 0; i < 2; i++ {
		rec := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+shB.Token+"/unlock", map[string]string{
			"passcode": "wrong",
		}, nil, nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("share B wrong attempt %d = %d, want 401", i, rec.Code)
		}
	}
	if rec := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+shA.Token+"/unlock", map[string]string{
		"passcode": "pass-a",
	}, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("share A unlock = %d, want 200", rec.Code)
	}
	if rec := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+shB.Token+"/unlock", map[string]string{
		"passcode": "pass-b",
	}, nil, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("share B after share A unlock = %d, want 429", rec.Code)
	}
}

func TestUploadIgnoresClientChunkSizeAndSubdirZipName(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	env.writeUserFile(alice.ID, "shared/nested/file.txt", []byte("nested data"))
	cookies := env.login("alice", "alice-pass-1")

	rec := env.doJSON(http.MethodPost, "http://satchel.local/api/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "big.bin",
		"total_size":    1024,
		"chunk_size":    1,
	}, cookies, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("user upload init = %d %s", rec.Code, rec.Body.String())
	}
	var userSess struct {
		ChunkSize int64 `json:"chunk_size"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &userSess)
	if userSess.ChunkSize != env.cfg.ChunkBytes {
		t.Fatalf("user upload chunk_size = %d, want server %d", userSess.ChunkSize, env.cfg.ChunkBytes)
	}

	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "shared", Mode: shares.ModeToken, Permission: shares.PermEditor,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}
	sRec := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+sh.Token+"/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "guest.bin",
		"total_size":    1024,
		"chunk_size":    1,
	}, nil, nil)
	if sRec.Code != http.StatusCreated {
		t.Fatalf("share upload init = %d %s", sRec.Code, sRec.Body.String())
	}
	var shareSess struct {
		ChunkSize int64 `json:"chunk_size"`
	}
	_ = json.Unmarshal(sRec.Body.Bytes(), &shareSess)
	if shareSess.ChunkSize != env.cfg.ChunkBytes {
		t.Fatalf("share upload chunk_size = %d, want server %d", shareSess.ChunkSize, env.cfg.ChunkBytes)
	}

	zipRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token+"/download?path=nested", nil, nil, nil)
	if zipRec.Code != http.StatusOK {
		t.Fatalf("subdir zip = %d %s", zipRec.Code, zipRec.Body.String())
	}
	if disp := zipRec.Header().Get("Content-Disposition"); !strings.Contains(disp, "nested.zip") {
		t.Fatalf("subdir zip Content-Disposition = %q, want nested.zip", disp)
	}
}

func TestTrustCFConnectingIPOption(t *testing.T) {
	_, trustedNet, _ := net.ParseCIDR("127.0.0.1/32")

	defaultEnv := newTestEnv(t, func(c *config.Config) {
		c.TrustedProxies = []net.IPNet{*trustedNet}
	})
	_ = defaultEnv.createUser("alice", "Alice", "user", "alice-pass-1", nil)

	req1 := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/auth/login",
		strings.NewReader(`{"username":"alice","password":"alice-pass-1"}`))
	req1.RemoteAddr = "127.0.0.1:4000"
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("CF-Connecting-IP", "198.51.100.77")
	req1.Header.Set("X-Forwarded-For", "203.0.113.10")
	rec1 := httptest.NewRecorder()
	defaultEnv.handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("default login = %d %s", rec1.Code, rec1.Body.String())
	}
	logs1, _, err := defaultEnv.audit.List(context.Background(), audit.Filter{Action: "auth.login"})
	if err != nil || len(logs1) != 1 || logs1[0].IP != "203.0.113.10" {
		t.Fatalf("expected default audit IP 203.0.113.10, got %+v err=%v", logs1, err)
	}

	cfEnv := newTestEnv(t, func(c *config.Config) {
		c.TrustedProxies = []net.IPNet{*trustedNet}
		c.TrustCFConnectingIP = true
	})
	_ = cfEnv.createUser("alice", "Alice", "user", "alice-pass-1", nil)

	req2 := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/auth/login",
		strings.NewReader(`{"username":"alice","password":"alice-pass-1"}`))
	req2.RemoteAddr = "127.0.0.1:4000"
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("CF-Connecting-IP", "198.51.100.77")
	req2.Header.Set("X-Forwarded-For", "203.0.113.10")
	rec2 := httptest.NewRecorder()
	cfEnv.handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("trustCF login = %d %s", rec2.Code, rec2.Body.String())
	}
	logs2, _, err := cfEnv.audit.List(context.Background(), audit.Filter{Action: "auth.login"})
	if err != nil || len(logs2) != 1 || logs2[0].IP != "198.51.100.77" {
		t.Fatalf("expected trustCF audit IP 198.51.100.77, got %+v err=%v", logs2, err)
	}
}

func TestLoginOversizedUsernameAnd429SkipsAudit(t *testing.T) {
	env := newTestEnvWithLimiters(
		t,
		nil,
		auth.NewRateLimiter(2, 15*time.Minute),
		auth.NewRateLimiter(2, 15*time.Minute),
	)
	_ = env.createUser("alice", "Alice", "user", "alice-pass-1", nil)

	bigUser := strings.Repeat("x", 129)
	recBig := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
		"username": bigUser, "password": "wrong",
	}, nil, nil)
	if recBig.Code != http.StatusUnauthorized {
		t.Fatalf("oversized username = %d, want 401", recBig.Code)
	}
	if logs, total, err := env.audit.List(context.Background(), audit.Filter{Action: "auth.login"}); err != nil || total != 0 {
		t.Fatalf("expected oversized username not to write audit log, got total=%d logs=%+v err=%v", total, logs, err)
	}

	// Exhaust 2 attempts with wrong password -> 2 audit rows.
	for i := 0; i < 2; i++ {
		rec := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
			"username": "alice", "password": "wrong",
		}, nil, nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("wrong attempt %d = %d, want 401", i, rec.Code)
		}
	}
	// Repeated 429 flood must not add audit_logs rows.
	for i := 0; i < 5; i++ {
		rec := env.doJSON(http.MethodPost, "http://satchel.local/api/auth/login", map[string]string{
			"username": "alice", "password": "wrong",
		}, nil, nil)
		if rec.Code != http.StatusTooManyRequests {
			t.Fatalf("rate-limited attempt %d = %d, want 429", i, rec.Code)
		}
	}
	_, total, err := env.audit.List(context.Background(), audit.Filter{Action: "auth.login"})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	if total != 2 {
		t.Fatalf("expected exactly 2 auth.login audit rows (no 429 rows), got %d", total)
	}
}

func TestRateLimitConcurrentBurstAndIPv6Slash64(t *testing.T) {
	_, trustedNet, _ := net.ParseCIDR("127.0.0.1/32")
	env := newTestEnvWithLimiters(
		t,
		func(c *config.Config) {
			c.TrustedProxies = []net.IPNet{*trustedNet}
		},
		auth.NewRateLimiter(3, 15*time.Minute),
		auth.NewRateLimiter(3, 15*time.Minute),
	)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	env.writeUserFile(alice.ID, "doc.txt", []byte("hi"))
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "doc.txt", Mode: shares.ModeToken, Permission: shares.PermViewer, Passcode: "good-pass",
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	// Parallel login burst must atomically admit at most 3 attempts to PBKDF2 (401); the rest get 429.
	var mu sync.Mutex
	loginCounts := map[int]int{}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			req := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/auth/login",
				strings.NewReader(`{"username":"alice","password":"wrong"}`))
			req.RemoteAddr = "127.0.0.1:5000"
			req.Header.Set("Content-Type", "application/json")
			// Distinct IPv6 addresses inside the same /64 must share one bucket.
			req.Header.Set("X-Forwarded-For", "2001:db8:cafe:1::"+itoa(idx+1))
			rec := httptest.NewRecorder()
			env.handler.ServeHTTP(rec, req)
			mu.Lock()
			loginCounts[rec.Code]++
			mu.Unlock()
		}(i)
	}
	close(start)
	wg.Wait()
	if loginCounts[http.StatusUnauthorized] != 3 || loginCounts[http.StatusTooManyRequests] != 9 {
		t.Fatalf("login burst counts = %+v, want 401:3 and 429:9", loginCounts)
	}

	// Parallel share unlock burst across the same IPv6 /64 must admit at most 3 attempts (401).
	shareCounts := map[int]int{}
	start = make(chan struct{})
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			req := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/s/"+sh.Token+"/unlock",
				strings.NewReader(`{"passcode":"wrong"}`))
			req.RemoteAddr = "127.0.0.1:5000"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Forwarded-For", "2001:db8:beef:42::"+itoa(idx+1))
			rec := httptest.NewRecorder()
			env.handler.ServeHTTP(rec, req)
			mu.Lock()
			shareCounts[rec.Code]++
			mu.Unlock()
		}(i)
	}
	close(start)
	wg.Wait()
	if shareCounts[http.StatusUnauthorized] != 3 || shareCounts[http.StatusTooManyRequests] != 9 {
		t.Fatalf("share unlock burst counts = %+v, want 401:3 and 429:9", shareCounts)
	}
}

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	readDeadline  time.Time
	writeDeadline time.Time
}

func (d *deadlineRecorder) SetReadDeadline(t time.Time) error {
	d.readDeadline = t
	return nil
}

func (d *deadlineRecorder) SetWriteDeadline(t time.Time) error {
	d.writeDeadline = t
	return nil
}

func TestNonStreamingRequestDeadlinesSet(t *testing.T) {
	env := newTestEnv(t, nil)
	before := time.Now()
	req := httptest.NewRequest(http.MethodGet, "http://satchel.local/api/does-not-exist", nil)
	req.RemoteAddr = "192.168.1.50:12345"
	rec := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	env.handler.ServeHTTP(rec, req)

	if rec.readDeadline.IsZero() || rec.writeDeadline.IsZero() {
		t.Fatalf("expected non-zero read and write deadlines, got read=%v write=%v", rec.readDeadline, rec.writeDeadline)
	}
	readDur := rec.readDeadline.Sub(before)
	writeDur := rec.writeDeadline.Sub(before)
	if readDur < 25*time.Second || readDur > 35*time.Second {
		t.Fatalf("unexpected read deadline offset: %v", readDur)
	}
	if writeDur < 25*time.Second || writeDur > 35*time.Second {
		t.Fatalf("unexpected write deadline offset: %v", writeDur)
	}
}
