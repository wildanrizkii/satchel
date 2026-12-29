package api_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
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

	// Continuation Range request (N > 0) after initial full download without resume cookie is rejected.
	noCookieCont := env.doJSON(http.MethodGet, base+"/download", nil, nil, map[string]string{
		"Range": "bytes=5-10",
	})
	if noCookieCont.Code != http.StatusGone {
		t.Fatalf("download continuation without resume cookie = %d, want 410 (%s)", noCookieCont.Code, noCookieCont.Body.String())
	}

	// Continuation Range request (N > 0) with the resume cookie from dl1 is allowed.
	resumeCookies := dl1.Result().Cookies()
	contRec := env.doJSON(http.MethodGet, base+"/download", nil, resumeCookies, map[string]string{
		"Range": "bytes=5-10",
	})
	if contRec.Code != http.StatusPartialContent {
		t.Fatalf("download continuation with resume cookie = %d, want 206 (%s)", contRec.Code, contRec.Body.String())
	}
	if contRec.Body.String() != "56789a" {
		t.Fatalf("download continuation body = %q, want 56789a", contRec.Body.String())
	}

	// Preview must return 410 once max_downloads is exhausted (both 0 and >= max).
	previewAfterExhaust := env.doJSON(http.MethodGet, base+"/preview", nil, nil, map[string]string{
		"Range": "bytes=0-10",
	})
	if previewAfterExhaust.Code != http.StatusGone {
		t.Fatalf("preview after max_downloads exhausted = %d, want 410 (%s)", previewAfterExhaust.Code, previewAfterExhaust.Body.String())
	}
	zeroPreview := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+zeroShare.Token+"/preview", nil, nil, nil)
	if zeroPreview.Code != http.StatusGone {
		t.Fatalf("preview on max_downloads=0 = %d, want 410 (%s)", zeroPreview.Code, zeroPreview.Body.String())
	}

	// Non-inline attachment files must not bypass max_downloads via /preview (with or without as=text).
	env.writeUserFile(owner.ID, "media/archive.bin", payload)
	binShare, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:       owner.ID,
		TargetRelPath: "media/archive.bin",
		Mode:          shares.ModeToken,
		Permission:    shares.PermViewer,
		MaxDownloads:  &maxDL,
	})
	if err != nil {
		t.Fatalf("create bin share: %v", err)
	}
	binPreview := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+binShare.Token+"/preview", nil, nil, nil)
	if binPreview.Code != http.StatusForbidden {
		t.Fatalf("attachment preview with max_downloads = %d, want 403 (%s)", binPreview.Code, binPreview.Body.String())
	}
	binPreviewText := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+binShare.Token+"/preview?as=text", nil, nil, nil)
	if binPreviewText.Code != http.StatusForbidden {
		t.Fatalf("attachment preview?as=text with max_downloads = %d, want 403 (%s)", binPreviewText.Code, binPreviewText.Body.String())
	}

	// Resume cookie issued for one file in a folder share must not work for another file.
	folderShare, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:       owner.ID,
		TargetRelPath: "media",
		Mode:          shares.ModeToken,
		Permission:    shares.PermViewer,
		MaxDownloads:  &maxDL,
	})
	if err != nil {
		t.Fatalf("create folder share: %v", err)
	}
	folderDL := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+folderShare.Token+"/download?path=clip.mp4", nil, nil, nil)
	if folderDL.Code != http.StatusOK {
		t.Fatalf("folder download clip.mp4 = %d %s", folderDL.Code, folderDL.Body.String())
	}
	otherFileCont := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+folderShare.Token+"/download?path=archive.bin", nil, folderDL.Result().Cookies(), map[string]string{
		"Range": "bytes=1-",
	})
	if otherFileCont.Code != http.StatusGone {
		t.Fatalf("resume cookie reused on different file = %d, want 410 (%s)", otherFileCont.Code, otherFileCont.Body.String())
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

func TestHeadOnDirectoryDownloadReturnsZipHeadersWithoutBody(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	env.writeUserFile(alice.ID, "folder/a.txt", []byte("alpha"))
	env.writeUserFile(alice.ID, "b.txt", []byte("beta"))
	cookies := env.login("alice", "alice-pass-1")

	for _, url := range []string{
		"http://satchel.local/api/files/download?path=folder",
		"http://satchel.local/api/files/download?paths=folder,b.txt",
	} {
		rec := env.doJSON(http.MethodHead, url, nil, cookies, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("HEAD %s = %d, want 200", url, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
			t.Fatalf("HEAD %s Content-Type = %q, want application/zip", url, ct)
		}
		if rec.Body.Len() != 0 {
			t.Fatalf("HEAD %s returned %d body bytes, want 0", url, rec.Body.Len())
		}
	}

	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "folder", Mode: shares.ModeToken, Permission: shares.PermViewer,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}
	shareHead := env.doJSON(http.MethodHead, "http://satchel.local/api/s/"+sh.Token+"/download", nil, nil, nil)
	if shareHead.Code != http.StatusOK {
		t.Fatalf("HEAD share dir = %d, want 200", shareHead.Code)
	}
	if ct := shareHead.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("HEAD share dir Content-Type = %q, want application/zip", ct)
	}
	if shareHead.Body.Len() != 0 {
		t.Fatalf("HEAD share dir returned %d body bytes, want 0", shareHead.Body.Len())
	}
	gotShare, err := env.shares.GetByID(context.Background(), alice.ID, sh.ID)
	if err != nil {
		t.Fatalf("get share: %v", err)
	}
	if gotShare.DownloadCount != 0 {
		t.Fatalf("HEAD incremented download_count to %d, want 0", gotShare.DownloadCount)
	}
}

func TestTrashKeepsQuotaUntilPermanentDeleteAndPreventsShareReactivation(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	cookies := env.login("alice", "alice-pass-1")

	mkRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/mkdir", map[string]string{
		"parent_path": "", "name": "secret",
	}, cookies, nil)
	if mkRec.Code != http.StatusCreated {
		t.Fatalf("mkdir secret = %d %s", mkRec.Code, mkRec.Body.String())
	}
	payload := []byte("0123456789abcdef")
	code, resp := env.uploadChunked("http://satchel.local/api/uploads", "secret", "data.txt", payload, cookies)
	if code != http.StatusOK {
		t.Fatalf("upload = %d %s", code, string(resp))
	}

	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "secret/data.txt", Mode: shares.ModeToken, Permission: shares.PermViewer,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	getUsed := func() int64 {
		t.Helper()
		u, err := env.users.GetByID(context.Background(), alice.ID)
		if err != nil {
			t.Fatalf("get alice: %v", err)
		}
		return u.UsedBytes
	}

	// Delete to Trash must keep used_bytes unchanged.
	delRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/delete", map[string]any{
		"paths": []string{"secret"},
	}, cookies, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete = %d %s", delRec.Code, delRec.Body.String())
	}
	var delResp struct {
		Deleted []storage.TrashItem `json:"deleted"`
	}
	_ = json.Unmarshal(delRec.Body.Bytes(), &delResp)
	if len(delResp.Deleted) != 1 {
		t.Fatalf("expected 1 trashed item, got %d", len(delResp.Deleted))
	}
	if got := getUsed(); got != int64(len(payload)) {
		t.Fatalf("used_bytes after delete to trash = %d, want %d", got, len(payload))
	}

	// Recreating a file at the trashed path must NOT reactivate the share (both meta and access return 404).
	env.writeUserFile(alice.ID, "secret/data.txt", []byte("recreated"))
	metaRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token, nil, nil, nil)
	if metaRec.Code != http.StatusNotFound {
		t.Fatalf("share meta after trash+recreate = %d, want 404 (%s)", metaRec.Code, metaRec.Body.String())
	}
	dlRec := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token+"/download", nil, nil, nil)
	if dlRec.Code != http.StatusNotFound {
		t.Fatalf("share download after trash+recreate = %d, want 404 (%s)", dlRec.Code, dlRec.Body.String())
	}

	// Remove the recreated file before restoring so the original 16-byte secret folder restores to "secret".
	_ = os.RemoveAll(filepath.Join(env.cfg.DataDir, "files", "users", alice.ID, "secret"))

	// Restore must NOT double-increment used_bytes.
	restRec := env.doJSON(http.MethodPost, "http://satchel.local/api/trash/restore", map[string]string{
		"id": delResp.Deleted[0].ID,
	}, cookies, nil)
	if restRec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", restRec.Code, restRec.Body.String())
	}
	if got := getUsed(); got != int64(len(payload)) {
		t.Fatalf("used_bytes after restore = %d, want %d", got, len(payload))
	}

	// Delete via editor share must also keep owner's used_bytes until permanent deletion.
	rootShare, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "", Mode: shares.ModeToken, Permission: shares.PermEditor,
	})
	if err != nil {
		t.Fatalf("create root editor share: %v", err)
	}
	shDel := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+rootShare.Token+"/delete", map[string]any{
		"paths": []string{"secret"},
	}, nil, nil)
	if shDel.Code != http.StatusOK {
		t.Fatalf("share delete = %d %s", shDel.Code, shDel.Body.String())
	}
	if got := getUsed(); got != int64(len(payload)) {
		t.Fatalf("used_bytes after share delete to trash = %d, want %d", got, len(payload))
	}

	// Permanently delete trash item -> decrements used_bytes and auto-revokes share.
	trashListRec := env.doJSON(http.MethodGet, "http://satchel.local/api/trash", nil, cookies, nil)
	var listResp struct {
		Items []storage.TrashItem `json:"items"`
	}
	_ = json.Unmarshal(trashListRec.Body.Bytes(), &listResp)
	if len(listResp.Items) != 1 {
		t.Fatalf("expected 1 trash item, got %d", len(listResp.Items))
	}
	permDel := env.doJSON(http.MethodDelete, "http://satchel.local/api/trash/"+listResp.Items[0].ID, nil, cookies, nil)
	if permDel.Code != http.StatusOK {
		t.Fatalf("permanent trash delete = %d %s", permDel.Code, permDel.Body.String())
	}
	if got := getUsed(); got != 0 {
		t.Fatalf("used_bytes after permanent delete = %d, want 0", got)
	}

	// Creating a new file at secret/data.txt must NOT reactivate the revoked share (410 Gone).
	env.writeUserFile(alice.ID, "secret/data.txt", []byte("brand new"))
	afterPermMeta := env.doJSON(http.MethodGet, "http://satchel.local/api/s/"+sh.Token, nil, nil, nil)
	if afterPermMeta.Code != http.StatusGone {
		t.Fatalf("share meta after permanent delete+recreate = %d, want 410 (%s)", afterPermMeta.Code, afterPermMeta.Body.String())
	}
}

func TestConcurrentCopyRespectsQuota(t *testing.T) {
	env := newTestEnv(t, nil)
	quota := int64(130)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", &quota)
	cookies := env.login("alice", "alice-pass-1")

	src := bytes.Repeat([]byte("a"), 60)
	code, resp := env.uploadChunked("http://satchel.local/api/uploads", "", "src.bin", src, cookies)
	if code != http.StatusOK {
		t.Fatalf("seed upload = %d %s", code, string(resp))
	}

	// 60 used out of 130 quota -> room for only ONE 60-byte copy.
	var mu sync.Mutex
	counts := map[int]int{}
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			rec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/copy", map[string]any{
				"paths":    []string{"src.bin"},
				"dest_dir": "",
			}, cookies, nil)
			mu.Lock()
			counts[rec.Code]++
			mu.Unlock()
		}()
	}
	close(start)
	wg.Wait()

	if counts[http.StatusOK] != 1 || counts[http.StatusInsufficientStorage] != 3 {
		t.Fatalf("concurrent copy status counts = %+v, want 200:1 and 507:3", counts)
	}
	u, err := env.users.GetByID(context.Background(), alice.ID)
	if err != nil {
		t.Fatalf("get alice: %v", err)
	}
	if u.UsedBytes != 120 {
		t.Fatalf("used_bytes after concurrent copy = %d, want 120", u.UsedBytes)
	}
}

func TestShareUploadScopeRevalidationAndAbort(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	cookies := env.login("alice", "alice-pass-1")
	env.writeUserFile(alice.ID, "shareA/sub/keep.txt", []byte("k"))
	env.writeUserFile(alice.ID, "private/keep.txt", []byte("p"))

	maxUp := int64(100)
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:        alice.ID,
		TargetRelPath:  "shareA",
		Mode:           shares.ModeToken,
		Permission:     shares.PermEditor,
		MaxUploadBytes: &maxUp,
	})
	if err != nil {
		t.Fatalf("create editor share: %v", err)
	}
	base := "http://satchel.local/api/s/" + sh.Token

	// Init upload in shareA/sub, then move shareA/sub -> private/sub (outside shareA).
	initRec := env.doJSON(http.MethodPost, base+"/uploads", map[string]any{
		"dest_rel_path": "sub",
		"filename":      "drift.bin",
		"total_size":    10,
	}, nil, nil)
	if initRec.Code != http.StatusCreated {
		t.Fatalf("init drift upload = %d %s", initRec.Code, initRec.Body.String())
	}
	var driftSess struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(initRec.Body.Bytes(), &driftSess)

	mvRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/move", map[string]any{
		"paths":    []string{"shareA/sub"},
		"dest_dir": "private",
	}, cookies, nil)
	if mvRec.Code != http.StatusOK {
		t.Fatalf("move shareA/sub out = %d %s", mvRec.Code, mvRec.Body.String())
	}

	if rec := env.doJSON(http.MethodGet, base+"/uploads/"+driftSess.ID, nil, nil, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("GET drifted upload = %d, want 404", rec.Code)
	}
	putReq := httptest.NewRequest(http.MethodPut, base+"/uploads/"+driftSess.ID+"/chunks/0", bytes.NewReader(make([]byte, 10)))
	putReq.RemoteAddr = "192.168.1.50:12345"
	putRec := httptest.NewRecorder()
	env.handler.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusNotFound {
		t.Fatalf("PUT drifted upload chunk = %d, want 404", putRec.Code)
	}
	if rec := env.doJSON(http.MethodPost, base+"/uploads/"+driftSess.ID+"/complete", nil, nil, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("POST drifted upload complete = %d, want 404", rec.Code)
	}
	if rec := env.doJSON(http.MethodDelete, base+"/uploads/"+driftSess.ID, nil, nil, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("DELETE drifted upload = %d, want 404", rec.Code)
	}

	// Clean up drifted session directly so we can test abort freeing reservation cleanly.
	if err := env.storage.AbortUpload(context.Background(), driftSess.ID); err != nil {
		t.Fatalf("cleanup drifted session: %v", err)
	}

	// Init upload consuming full 100B quota, verify DELETE frees reservation for next 100B upload.
	full1 := env.doJSON(http.MethodPost, base+"/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "full1.bin",
		"total_size":    100,
	}, nil, nil)
	if full1.Code != http.StatusCreated {
		t.Fatalf("init full1 = %d %s", full1.Code, full1.Body.String())
	}
	var s1 struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(full1.Body.Bytes(), &s1)

	if rec := env.doJSON(http.MethodPost, base+"/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "blocked.bin",
		"total_size":    1,
	}, nil, nil); rec.Code != http.StatusInsufficientStorage {
		t.Fatalf("upload while quota reserved = %d, want 507", rec.Code)
	}
	if rec := env.doJSON(http.MethodDelete, base+"/uploads/"+s1.ID, nil, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("abort share upload = %d %s", rec.Code, rec.Body.String())
	}
	if rec := env.doJSON(http.MethodPost, base+"/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "full2.bin",
		"total_size":    100,
	}, nil, nil); rec.Code != http.StatusCreated {
		t.Fatalf("init full2 after abort = %d %s", rec.Code, rec.Body.String())
	}

	// Viewer share must not be able to abort uploads.
	viewerShare, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "shareA", Mode: shares.ModeToken, Permission: shares.PermViewer,
	})
	if err != nil {
		t.Fatalf("create viewer share: %v", err)
	}
	if rec := env.doJSON(http.MethodDelete, "http://satchel.local/api/s/"+viewerShare.Token+"/uploads/"+s1.ID, nil, nil, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("viewer abort share upload = %d, want 403", rec.Code)
	}
}

func TestUploadCompleteRateLimited(t *testing.T) {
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
	h := api.NewHandler(api.Deps{
		Cfg:      cfg,
		DB:       database,
		Audit:    auditor,
		Users:    userStore,
		Sessions: sessionStore,
		UploadRL: auth.NewRateLimiter(1, time.Minute),
		Storage:  store,
		Shares:   shareSvc,
	})
	env := &testEnv{
		t: t, cfg: cfg, db: database, audit: auditor,
		users: userStore, sessions: sessionStore, storage: store, shares: shareSvc, handler: h,
	}
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	cookies := env.login("alice", "alice-pass-1")
	env.writeUserFile(alice.ID, "drop/x.txt", []byte("x"))
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "drop", Mode: shares.ModeToken, Permission: shares.PermUploader,
	})
	if err != nil {
		t.Fatalf("create uploader share: %v", err)
	}

	// Exhaust 1 token via user complete endpoint.
	r1 := env.doJSON(http.MethodPost, "http://satchel.local/api/uploads/missing/complete", nil, cookies, nil)
	if r1.Code != http.StatusNotFound {
		t.Fatalf("first user complete = %d, want 404", r1.Code)
	}
	r2 := env.doJSON(http.MethodPost, "http://satchel.local/api/uploads/missing/complete", nil, cookies, nil)
	if r2.Code != http.StatusTooManyRequests {
		t.Fatalf("second user complete = %d, want 429", r2.Code)
	}
	r3 := env.doJSON(http.MethodPost, "http://satchel.local/api/s/"+sh.Token+"/uploads/missing/complete", nil, nil, nil)
	if r3.Code != http.StatusTooManyRequests {
		t.Fatalf("share complete while limited = %d, want 429", r3.Code)
	}
}

func TestUploadRateLimitIPv6Slash64AndAtomicReserve(t *testing.T) {
	_, trustedNet, _ := net.ParseCIDR("127.0.0.1/32")
	dataDir := t.TempDir()
	cfg := config.Config{
		ListenAddr:          ":0",
		DataDir:             dataDir,
		CookieSecure:        "auto",
		BaseURL:             "http://satchel.local",
		TrustedProxies:      []net.IPNet{*trustedNet},
		ChunkBytes:          64 * 1024,
		ShareMaxUploadBytes: 1024 * 1024,
		ShareMaxFileBytes:   512 * 1024,
		TrashDays:           30,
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
	h := api.NewHandler(api.Deps{
		Cfg:      cfg,
		DB:       database,
		Audit:    auditor,
		Users:    userStore,
		Sessions: sessionStore,
		UploadRL: auth.NewRateLimiter(2, time.Minute),
		Storage:  store,
		Shares:   shareSvc,
	})
	env := &testEnv{
		t: t, cfg: cfg, db: database, audit: auditor,
		users: userStore, sessions: sessionStore, storage: store, shares: shareSvc, handler: h,
	}
	alice := env.createUser("alice", "Alice", "user", "alice-pass-1", nil)
	cookies := env.login("alice", "alice-pass-1")
	env.writeUserFile(alice.ID, "drop/x.txt", []byte("x"))
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID: alice.ID, TargetRelPath: "drop", Mode: shares.ModeToken, Permission: shares.PermUploader,
	})
	if err != nil {
		t.Fatalf("create uploader share: %v", err)
	}

	// Parallel burst from distinct IPv6 addresses in the same /64 must admit at most 2 requests atomically.
	var mu sync.Mutex
	counts := map[int]int{}
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			req := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/uploads",
				strings.NewReader(`{"dest_rel_path":"","filename":"f`+itoa(idx)+`.bin","total_size":10}`))
			req.RemoteAddr = "127.0.0.1:5000"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Forwarded-For", "2001:db8:cafe:1::"+itoa(idx+1))
			for _, c := range cookies {
				req.AddCookie(c)
			}
			rec := httptest.NewRecorder()
			env.handler.ServeHTTP(rec, req)
			mu.Lock()
			counts[rec.Code]++
			mu.Unlock()
		}(i)
	}
	close(start)
	wg.Wait()
	if counts[http.StatusCreated] != 2 || counts[http.StatusTooManyRequests] != 6 {
		t.Fatalf("IPv6 /64 upload init burst counts = %+v, want 201:2 and 429:6", counts)
	}

	// Share upload init from another address in the same /64 must also be rejected with 429.
	shareReq := httptest.NewRequest(http.MethodPost, "http://satchel.local/api/s/"+sh.Token+"/uploads",
		strings.NewReader(`{"dest_rel_path":"","filename":"s.bin","total_size":10}`))
	shareReq.RemoteAddr = "127.0.0.1:5000"
	shareReq.Header.Set("Content-Type", "application/json")
	shareReq.Header.Set("X-Forwarded-For", "2001:db8:cafe:1::ff")
	shareRec := httptest.NewRecorder()
	env.handler.ServeHTTP(shareRec, shareReq)
	if shareRec.Code != http.StatusTooManyRequests {
		t.Fatalf("share upload init in same IPv6 /64 = %d, want 429", shareRec.Code)
	}
}

func TestAuthProfileUpdateAndLoginByEmail(t *testing.T) {
	env := newTestEnv(t, nil)
	env.createUser("alice", "Alice", "user", "alice-pass-123", nil)
	env.createUser("bob", "Bob", "user", "bob-pass-123", nil)

	// Unauthenticated must be rejected with 401.
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{"display_name": "Anon"}, nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth PATCH /api/auth/profile = %d, want 401", rec.Code)
	}

	aliceCookies := env.login("alice", "alice-pass-123")
	bobCookies := env.login("bob", "bob-pass-123")

	// Updating display_name alone does not require current_password.
	rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{"display_name": "Alice Smith"}, aliceCookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("display_name update = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var resp struct {
		User auth.User `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode resp: %v", err)
	}
	if resp.User.DisplayName != "Alice Smith" {
		t.Fatalf("display_name = %q, want Alice Smith", resp.User.DisplayName)
	}

	// Changing username or email without/wrong current_password returns 403 (never 401).
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{"email": "alice@example.com"}, aliceCookies, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("email update without password = %d, want 403", rec.Code)
	}
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"username":         "alice2",
		"current_password": "wrong-password",
	}, aliceCookies, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("username update with wrong password = %d, want 403", rec.Code)
	}

	// Username containing @ is rejected with 400.
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"username":         "bob@example.com",
		"current_password": "alice-pass-123",
	}, aliceCookies, nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("username with @ = %d, want 400", rec.Code)
	}

	// Valid username and email update succeeds and normalizes email.
	rec = env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"username":         "alice_s",
		"email":            "Alice.Smith@Example.COM",
		"current_password": "alice-pass-123",
	}, aliceCookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid profile update = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode resp: %v", err)
	}
	if resp.User.Username != "alice_s" || resp.User.Email == nil || *resp.User.Email != "alice.smith@example.com" {
		t.Fatalf("unexpected updated user: %+v", resp.User)
	}

	// Login with email (mixed case) succeeds.
	emailLoginRec := env.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"username": "ALICE.SMITH@example.com",
		"password": "alice-pass-123",
	}, nil, nil)
	if emailLoginRec.Code != http.StatusOK {
		t.Fatalf("login by email = %d body=%s, want 200", emailLoginRec.Code, emailLoginRec.Body.String())
	}

	// Directory endpoint must never expose email.
	dirRec := env.doJSON(http.MethodGet, "/api/users/directory?q=alice", nil, bobCookies, nil)
	if dirRec.Code != http.StatusOK {
		t.Fatalf("directory = %d, want 200", dirRec.Code)
	}
	if strings.Contains(dirRec.Body.String(), "alice.smith@example.com") || strings.Contains(dirRec.Body.String(), `"email"`) {
		t.Fatalf("directory leaked email: %s", dirRec.Body.String())
	}

	// Duplicate username / email return 409.
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"username":         "ALICE_S",
		"current_password": "bob-pass-123",
	}, bobCookies, nil); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate username = %d, want 409", rec.Code)
	}
	if rec := env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"email":            "ALICE.SMITH@example.com",
		"current_password": "bob-pass-123",
	}, bobCookies, nil); rec.Code != http.StatusConflict {
		t.Fatalf("duplicate email = %d, want 409", rec.Code)
	}

	// Empty email clears it to null.
	rec = env.doJSON(http.MethodPatch, "/api/auth/profile", map[string]any{
		"email":            "",
		"current_password": "alice-pass-123",
	}, aliceCookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("clear email = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode resp: %v", err)
	}
	if resp.User.Email != nil {
		t.Fatalf("expected cleared email to be nil, got %q", *resp.User.Email)
	}

	// Audit log must record auth.profile.update without leaking password.
	entries, _, err := env.audit.List(context.Background(), audit.Filter{Action: "auth.profile.update", Limit: 10})
	if err != nil || len(entries) == 0 {
		t.Fatalf("expected auth.profile.update audit entries, got len=%d err=%v", len(entries), err)
	}
	for _, e := range entries {
		if strings.Contains(e.Details, "alice-pass-123") || strings.Contains(e.Details, "wrong-password") {
			t.Fatalf("audit details leaked password: %q", e.Details)
		}
	}
}

func TestAuthPasswordChangeKeepsCurrentSession(t *testing.T) {
	env := newTestEnv(t, nil)
	env.createUser("alice", "Alice", "user", "old-pass-123", nil)

	desktopCookies := env.login("alice", "old-pass-123")
	mobileCookies := env.login("alice", "old-pass-123")

	// Wrong current password returns 403.
	if rec := env.doJSON(http.MethodPost, "/api/auth/password", map[string]any{
		"current_password": "wrong-pass",
		"new_password":     "new-pass-12345",
	}, desktopCookies, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("wrong current password = %d, want 403", rec.Code)
	}

	// Short new password returns 400.
	if rec := env.doJSON(http.MethodPost, "/api/auth/password", map[string]any{
		"current_password": "old-pass-123",
		"new_password":     "short",
	}, desktopCookies, nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("short new password = %d, want 400", rec.Code)
	}

	// Valid password change succeeds, keeps desktop session, revokes mobile session.
	rec := env.doJSON(http.MethodPost, "/api/auth/password", map[string]any{
		"current_password": "old-pass-123",
		"new_password":     "new-pass-12345",
	}, desktopCookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("password change = %d body=%s, want 200", rec.Code, rec.Body.String())
	}

	if meDesktop := env.doJSON(http.MethodGet, "/api/auth/me", nil, desktopCookies, nil); meDesktop.Code != http.StatusOK {
		t.Fatalf("desktop session after password change = %d, want 200", meDesktop.Code)
	}
	if meMobile := env.doJSON(http.MethodGet, "/api/auth/me", nil, mobileCookies, nil); meMobile.Code != http.StatusUnauthorized {
		t.Fatalf("mobile session after password change = %d, want 401", meMobile.Code)
	}

	// Audit log must record auth.password.change without plaintext password.
	entries, _, err := env.audit.List(context.Background(), audit.Filter{Action: "auth.password.change", Status: "ok", Limit: 5})
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected 1 ok auth.password.change audit entry, got len=%d err=%v", len(entries), err)
	}
	if strings.Contains(entries[0].Details, "old-pass-123") || strings.Contains(entries[0].Details, "new-pass-12345") {
		t.Fatalf("audit leaked password: %q", entries[0].Details)
	}
}

func TestAuthProfilePasswordRateLimit(t *testing.T) {
	env := newTestEnvWithLimiters(t, nil, auth.NewRateLimiter(10, 15*time.Minute), nil)
	env.createUser("alice", "Alice", "user", "alice-pass-123", nil)
	cookies := env.login("alice", "alice-pass-123")

	for i := 0; i < 10; i++ {
		rec := env.doJSON(http.MethodPost, "/api/auth/password", map[string]any{
			"current_password": "wrong",
			"new_password":     "new-pass-12345",
		}, cookies, nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("attempt %d = %d, want 403", i+1, rec.Code)
		}
	}
	rec := env.doJSON(http.MethodPost, "/api/auth/password", map[string]any{
		"current_password": "alice-pass-123",
		"new_password":     "new-pass-12345",
	}, cookies, nil)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("11th attempt = %d, want 429", rec.Code)
	}
}

func TestPublicShareMetaCapsRemainingByOwnerQuota(t *testing.T) {
	env := newTestEnv(t, nil)
	quota := int64(1000)
	owner := env.createUser("alice", "Alice", "user", "alice-pass-123", &quota)
	env.writeUserFile(owner.ID, "drop/hello.txt", make([]byte, 700))
	if err := env.users.SetUsedBytes(context.Background(), owner.ID, 700); err != nil {
		t.Fatalf("set used_bytes: %v", err)
	}

	maxUpload := int64(5000)
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:        owner.ID,
		TargetRelPath:  "drop",
		Mode:           shares.ModeToken,
		Permission:     shares.PermUploader,
		MaxUploadBytes: &maxUpload,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	rec := env.doJSON(http.MethodGet, "/api/s/"+sh.Token, nil, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET meta = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var meta struct {
		OwnerRemainingBytes *int64 `json:"owner_remaining_bytes"`
		EffectiveRemaining  *int64 `json:"effective_remaining_upload_bytes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &meta); err != nil {
		t.Fatalf("decode meta: %v", err)
	}
	if meta.OwnerRemainingBytes == nil || *meta.OwnerRemainingBytes != 300 {
		t.Fatalf("owner_remaining_bytes = %v, want 300", meta.OwnerRemainingBytes)
	}
	if meta.EffectiveRemaining == nil || *meta.EffectiveRemaining != 300 {
		t.Fatalf("effective_remaining_upload_bytes = %v, want 300", meta.EffectiveRemaining)
	}

	// Upload exceeding owner remaining (301 > 300) must be rejected with 507 even though share max is 5000.
	uploadRec := env.doJSON(http.MethodPost, "/api/s/"+sh.Token+"/uploads", map[string]any{
		"dest_rel_path": "",
		"filename":      "too-big.bin",
		"total_size":    301,
	}, nil, nil)
	if uploadRec.Code != http.StatusInsufficientStorage {
		t.Fatalf("upload exceeding owner quota = %d body=%s, want 507", uploadRec.Code, uploadRec.Body.String())
	}
}

func TestPublicShareMetaRedactsWhenLocked(t *testing.T) {
	env := newTestEnv(t, nil)
	owner := env.createUser("alice", "Alice", "user", "alice-pass-123", nil)
	env.writeUserFile(owner.ID, "secret/payroll.pdf", []byte("secret"))
	maxUp := int64(2048)
	maxFile := int64(1024)
	sh, err := env.shares.Create(context.Background(), shares.CreateRequest{
		OwnerID:          owner.ID,
		TargetRelPath:    "secret",
		Mode:             shares.ModeToken,
		Permission:       shares.PermEditor,
		Passcode:         "1234",
		Label:            "Private label",
		MaxUploadBytes:   &maxUp,
		MaxFileSizeBytes: &maxFile,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	rec := env.doJSON(http.MethodGet, "/api/s/"+sh.Token, nil, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("locked meta = %d, want 200", rec.Code)
	}
	var meta map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &meta); err != nil {
		t.Fatalf("decode meta: %v", err)
	}
	if meta["unlocked"] != false {
		t.Fatalf("expected unlocked=false, got %v", meta["unlocked"])
	}
	if meta["target_name"] != "" || meta["label"] != "" {
		t.Fatalf("locked meta leaked target_name/label: %+v", meta)
	}
	if meta["max_upload_bytes"] != nil || meta["max_file_size_bytes"] != nil {
		t.Fatalf("locked meta leaked upload caps: %+v", meta)
	}
}

func TestAdminDeleteUserRemovesFilesWhenRequested(t *testing.T) {
	env := newTestEnv(t, nil)
	env.createUser("admin", "Admin", "admin", "admin-pass-123", nil)
	bob := env.createUser("bob", "Bob", "user", "bob-pass-123", nil)
	env.writeUserFile(bob.ID, "doc.txt", []byte("hello"))
	userDir := filepath.Join(env.cfg.DataDir, "files", "users", bob.ID)

	adminCookies := env.login("admin", "admin-pass-123")
	rec := env.doJSON(http.MethodDelete, "/api/admin/users/"+bob.ID+"?delete_files=1", nil, adminCookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete user with files = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(userDir); !os.IsNotExist(err) {
		t.Fatalf("expected user dir %s to be deleted, err=%v", userDir, err)
	}
}

func TestAuthSessionsListAndRevoke(t *testing.T) {
	env := newTestEnv(t, nil)
	env.createUser("alice", "Alice", "user", "alice-pass-123", nil)

	desktop := env.login("alice", "alice-pass-123")
	mobile := env.login("alice", "alice-pass-123")

	rec := env.doJSON(http.MethodGet, "/api/auth/sessions", nil, desktop, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list sessions = %d, want 200", rec.Code)
	}
	var resp struct {
		Sessions []auth.SessionInfo `json:"sessions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode sessions: %v", err)
	}
	if len(resp.Sessions) != 2 {
		t.Fatalf("got %d sessions, want 2", len(resp.Sessions))
	}
	var otherID string
	for _, s := range resp.Sessions {
		if !s.Current {
			otherID = s.ID
		}
	}
	if otherID == "" {
		t.Fatal("expected one non-current session")
	}

	delRec := env.doJSON(http.MethodDelete, "/api/auth/sessions/"+otherID, nil, desktop, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("revoke session = %d, want 200", delRec.Code)
	}
	if me := env.doJSON(http.MethodGet, "/api/auth/me", nil, mobile, nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("revoked mobile session = %d, want 401", me.Code)
	}
	if me := env.doJSON(http.MethodGet, "/api/auth/me", nil, desktop, nil); me.Code != http.StatusOK {
		t.Fatalf("current desktop session = %d, want 200", me.Code)
	}
}

func TestFilesThumbStarredAndRecent(t *testing.T) {
	env := newTestEnv(t, nil)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-123", nil)
	cookies := env.login("alice", "alice-pass-123")

	// Write a tiny valid PNG image.
	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	img.Set(0, 0, color.RGBA{R: 200, G: 100, B: 50, A: 255})
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	env.writeUserFile(alice.ID, "photo.png", buf.Bytes())

	// Thumbnail returns JPEG bytes.
	thumbRec := env.doJSON(http.MethodGet, "/api/files/thumb?path=photo.png", nil, cookies, nil)
	if thumbRec.Code != http.StatusOK {
		t.Fatalf("thumb = %d body=%s, want 200", thumbRec.Code, thumbRec.Body.String())
	}
	if ct := thumbRec.Header().Get("Content-Type"); ct != "image/jpeg" {
		t.Fatalf("thumb Content-Type = %q, want image/jpeg", ct)
	}

	// Star photo.png and list starred.
	starRec := env.doJSON(http.MethodPost, "/api/files/star", map[string]any{"path": "photo.png", "starred": true}, cookies, nil)
	if starRec.Code != http.StatusOK {
		t.Fatalf("star = %d body=%s, want 200", starRec.Code, starRec.Body.String())
	}
	starredRec := env.doJSON(http.MethodGet, "/api/files/starred", nil, cookies, nil)
	if starredRec.Code != http.StatusOK || !strings.Contains(starredRec.Body.String(), "photo.png") {
		t.Fatalf("starred list = %d body=%s, want photo.png", starredRec.Code, starredRec.Body.String())
	}

	// Preview records photo.png in recent_files.
	prevRec := env.doJSON(http.MethodGet, "/api/files/preview?path=photo.png", nil, cookies, nil)
	if prevRec.Code != http.StatusOK {
		t.Fatalf("preview = %d, want 200", prevRec.Code)
	}
	recentRec := env.doJSON(http.MethodGet, "/api/files/recent", nil, cookies, nil)
	if recentRec.Code != http.StatusOK || !strings.Contains(recentRec.Body.String(), "photo.png") {
		t.Fatalf("recent list = %d body=%s, want photo.png", recentRec.Code, recentRec.Body.String())
	}

	// File SHA-256 hash endpoint returns valid 64-hex digest.
	hashRec := env.doJSON(http.MethodGet, "/api/files/hash?path=photo.png", nil, cookies, nil)
	if hashRec.Code != http.StatusOK {
		t.Fatalf("hash = %d body=%s, want 200", hashRec.Code, hashRec.Body.String())
	}
	var hashResp struct {
		SHA256 string `json:"sha256"`
	}
	if err := json.Unmarshal(hashRec.Body.Bytes(), &hashResp); err != nil {
		t.Fatalf("decode hash resp: %v", err)
	}
	if len(hashResp.SHA256) != 64 {
		t.Fatalf("sha256 len = %d, want 64 (%q)", len(hashResp.SHA256), hashResp.SHA256)
	}
}

func TestStorageSummaryCategorizesFiles(t *testing.T) {
	env := newTestEnv(t, nil)
	quota := int64(10_000)
	alice := env.createUser("alice", "Alice", "user", "alice-pass-123", &quota)
	cookies := env.login("alice", "alice-pass-123")

	env.writeUserFile(alice.ID, "pic/a.jpg", make([]byte, 500))
	env.writeUserFile(alice.ID, "docs/report.pdf", make([]byte, 1200))
	env.writeUserFile(alice.ID, "code/main.go", make([]byte, 300))

	rec := env.doJSON(http.MethodGet, "/api/storage/summary", nil, cookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("storage summary = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var resp struct {
		TotalBytes   int64 `json:"total_bytes"`
		QuotaBytes   int64 `json:"quota_bytes"`
		TotalFiles   int   `json:"total_files"`
		TotalFolders int   `json:"total_folders"`
		Categories   []struct {
			Key   string `json:"key"`
			Bytes int64  `json:"bytes"`
			Count int    `json:"count"`
		} `json:"categories"`
		LargestFiles []struct {
			RelPath  string `json:"rel_path"`
			Category string `json:"category"`
			Size     int64  `json:"size"`
		} `json:"largest_files"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if resp.TotalBytes != 2000 || resp.TotalFiles != 3 || resp.TotalFolders != 3 || resp.QuotaBytes != 10_000 {
		t.Fatalf("unexpected summary totals: %+v", resp)
	}
	if len(resp.LargestFiles) != 3 || resp.LargestFiles[0].RelPath != "docs/report.pdf" || resp.LargestFiles[0].Category != "documents" {
		t.Fatalf("unexpected largest files: %+v", resp.LargestFiles)
	}
}
