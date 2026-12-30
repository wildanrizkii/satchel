package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"satchel/internal/audit"
	"satchel/internal/auth"
	"satchel/internal/config"
	"satchel/internal/db"
	"satchel/internal/shares"
	"satchel/internal/storage"
)

const (
	defaultCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'"
	pdfCSP     = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; object-src 'none'; connect-src 'self'; frame-ancestors 'self'"

	maxJSONBodyBytes       = 1 << 20
	shareCookieTTL         = 24 * time.Hour
	defaultRequestDeadline = 30 * time.Second
)

type Deps struct {
	Cfg      config.Config
	DB       *db.DB
	Audit    *audit.Logger
	Users    *auth.UserStore
	Sessions *auth.SessionStore
	LoginRL  *auth.RateLimiter
	ShareRL  *auth.RateLimiter
	UploadRL *auth.RateLimiter
	Storage  *storage.Manager
	Shares   *shares.Service
	StaticFS fs.FS
}

type server struct {
	cfg      config.Config
	db       *db.DB
	audit    *audit.Logger
	users    *auth.UserStore
	sessions *auth.SessionStore
	loginRL   *auth.RateLimiter
	loginIPRL *auth.RateLimiter
	pwRL      *auth.RateLimiter
	pwIPRL    *auth.RateLimiter
	shareRL   *auth.RateLimiter
	shareIPRL *auth.RateLimiter
	uploadRL  *auth.RateLimiter
	uploadSem chan struct{}
	thumbSem  chan struct{}
	dlResume  *downloadResumeStore
	storage   *storage.Manager
	shares    *shares.Service
	staticFS  fs.FS
}

func NewHandler(d Deps) http.Handler {
	loginRL := d.LoginRL
	if loginRL == nil {
		loginRL = auth.NewRateLimiter(10, 15*time.Minute)
	}
	shareRL := d.ShareRL
	if shareRL == nil {
		shareRL = auth.NewRateLimiter(10, 15*time.Minute)
	}
	uploadRL := d.UploadRL
	if uploadRL == nil {
		uploadRL = auth.NewRateLimiter(600, time.Minute)
	}

	s := &server{
		cfg:      d.Cfg,
		db:       d.DB,
		audit:    d.Audit,
		users:    d.Users,
		sessions: d.Sessions,
		loginRL:   loginRL,
		loginIPRL: auth.NewRateLimiter(100, 15*time.Minute),
		pwRL:      auth.NewRateLimiter(10, 15*time.Minute),
		pwIPRL:    auth.NewRateLimiter(100, 15*time.Minute),
		shareRL:   shareRL,
		shareIPRL: auth.NewRateLimiter(100, 15*time.Minute),
		uploadRL:  uploadRL,
		uploadSem: make(chan struct{}, 2),
		thumbSem:  make(chan struct{}, 1),
		dlResume:  newDownloadResumeStore(),
		storage:   d.Storage,
		shares:   d.Shares,
		staticFS: d.StaticFS,
	}

	mux := http.NewServeMux()
	s.registerAuthRoutes(mux)
	s.registerFileRoutes(mux)
	s.registerFeatureRoutes(mux)
	s.registerWorkspaceRoutes(mux)
	s.registerShareRoutes(mux)
	s.registerAdminRoutes(mux)
	mux.HandleFunc("/", s.handleFallback)

	return s.securityMiddleware(mux)
}

func (s *server) securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rc := http.NewResponseController(w)
		deadline := time.Now().Add(defaultRequestDeadline)
		_ = rc.SetReadDeadline(deadline)
		_ = rc.SetWriteDeadline(deadline)

		h := w.Header()
		h.Set("Content-Security-Policy", defaultCSP)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "same-origin")

		switch r.Method {
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			if !auth.IsSameOrigin(r, s.cfg.TrustedProxies, s.cfg.AllowedOrigins) {
				writeError(w, http.StatusForbidden, "cross-origin request blocked")
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func (s *server) handleFallback(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if s.staticFS == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if clean != "" && clean != "." && clean != "index.html" {
		if info, err := fs.Stat(s.staticFS, clean); err == nil && info.Mode().IsRegular() {
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			s.serveStaticFile(w, r, clean, info.ModTime())
			return
		}
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	s.serveStaticFile(w, r, "index.html", time.Time{})
}

func (s *server) serveStaticFile(w http.ResponseWriter, r *http.Request, name string, modTime time.Time) {
	data, err := fs.ReadFile(s.staticFS, name)
	if err != nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	http.ServeContent(w, r, path.Base(name), modTime, bytes.NewReader(data))
}

func (s *server) clientIP(r *http.Request) string {
	return auth.ClientIPWithOptions(r, s.cfg.TrustedProxies, s.cfg.TrustCFConnectingIP)
}

func (s *server) currentUser(r *http.Request) (*auth.User, bool) {
	token := s.sessions.ReadCookie(r)
	if token == "" {
		return nil, false
	}
	u, err := s.sessions.Lookup(r.Context(), token)
	if err != nil {
		return nil, false
	}
	return &u, true
}

func (s *server) requireAuth(w http.ResponseWriter, r *http.Request) (*auth.User, bool) {
	u, ok := s.currentUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return nil, false
	}
	return u, true
}

func (s *server) requireAdmin(w http.ResponseWriter, r *http.Request) (*auth.User, bool) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return nil, false
	}
	if u.Role != "admin" {
		writeError(w, http.StatusForbidden, "admin access required")
		return nil, false
	}
	return u, true
}

func (s *server) logAudit(ctx context.Context, actorUserID, shareID, action, status, ip, targetPath, details string) {
	if s.audit == nil {
		return
	}
	var actorPtr, sharePtr *string
	if actorUserID != "" {
		v := actorUserID
		actorPtr = &v
	}
	if shareID != "" {
		v := shareID
		sharePtr = &v
	}
	if err := s.audit.Record(ctx, audit.Entry{
		ActorUserID: actorPtr,
		ShareID:     sharePtr,
		Action:      action,
		Status:      status,
		IP:          ip,
		TargetPath:  targetPath,
		Details:     details,
	}); err != nil {
		log.Printf("audit log write failed (%s): %v", action, err)
	}
}

func (s *server) chunkSize() int64 {
	if s.cfg.ChunkBytes > 0 {
		return s.cfg.ChunkBytes
	}
	return storage.DefaultChunkSize
}

func (s *server) getSettingString(ctx context.Context, key, fallback string) string {
	var val string
	if err := s.db.SQL().QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, key).Scan(&val); err != nil {
		return fallback
	}
	return strings.TrimSpace(val)
}

func (s *server) getTrashRetentionDays(ctx context.Context) int {
	fallback := s.cfg.TrashDays
	if fallback < 1 {
		fallback = 30
	}
	raw := s.getSettingString(ctx, "trash_retention_days", "")
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return fallback
	}
	return n
}

func (s *server) getDefaultQuotaBytes(ctx context.Context) int64 {
	raw := s.getSettingString(ctx, "default_quota_bytes", "")
	if raw == "" {
		return db.DefaultUserQuotaBytes
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return db.DefaultUserQuotaBytes
	}
	return n
}

func (s *server) effectiveQuota(ctx context.Context, u *auth.User) int64 {
	if u.QuotaBytes != nil {
		return *u.QuotaBytes
	}
	return s.getDefaultQuotaBytes(ctx)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("write json response: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	return true
}

const streamingDeadline = 5 * time.Minute

func extendDeadlines(w http.ResponseWriter, read, write bool) {
	rc := http.NewResponseController(w)
	deadline := time.Now().Add(streamingDeadline)
	if read {
		_ = rc.SetReadDeadline(deadline)
	}
	if write {
		_ = rc.SetWriteDeadline(deadline)
	}
}

func acquireSem(ctx context.Context, sem chan struct{}) bool {
	select {
	case sem <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

func releaseSem(sem chan struct{}) {
	<-sem
}

type optional[T any] struct {
	Set bool
	Val *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.Set = true
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		o.Val = nil
		return nil
	}
	var v T
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	o.Val = &v
	return nil
}

func (o optional[T]) ptr() **T {
	if !o.Set {
		return nil
	}
	p := o.Val
	return &p
}

func writeStorageErr(w http.ResponseWriter, err error) {
	var maxErr *http.MaxBytesError
	switch {
	case errors.As(err, &maxErr):
		writeError(w, http.StatusRequestEntityTooLarge, "payload too large")
	case errors.Is(err, storage.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, storage.ErrConflict):
		writeError(w, http.StatusConflict, "already exists")
	case errors.Is(err, storage.ErrMoveIntoSelf):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, storage.ErrReadOnlyQuota):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, storage.ErrQuotaExceeded):
		writeError(w, http.StatusInsufficientStorage, err.Error())
	case errors.Is(err, storage.ErrShareUploadLimit):
		writeError(w, http.StatusInsufficientStorage, err.Error())
	case errors.Is(err, storage.ErrUploadIncomplete),
		errors.Is(err, storage.ErrChecksumMismatch),
		errors.Is(err, storage.ErrInvalidChunk):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, storage.ErrInvalidPath):
		if strings.Contains(strings.ToLower(err.Error()), "symlink") {
			writeError(w, http.StatusForbidden, "access denied")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, sql.ErrNoRows):
		writeError(w, http.StatusNotFound, "not found")
	default:
		log.Printf("storage error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
}

func (s *server) reserveUpload(w http.ResponseWriter, r *http.Request) bool {
	ok, wait := s.uploadRL.ReserveWait(auth.RateLimitIP(s.clientIP(r)))
	if ok {
		return true
	}
	secs := int((wait + time.Second - 1) / time.Second)
	if secs < 1 {
		secs = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	writeError(w, http.StatusTooManyRequests, "too many upload requests")
	return false
}

func writeShareErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, shares.ErrNotFound):
		writeError(w, http.StatusNotFound, "share not found")
	case errors.Is(err, shares.ErrGone):
		writeError(w, http.StatusGone, "share is no longer available")
	case errors.Is(err, shares.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, "authentication required")
	case errors.Is(err, shares.ErrForbidden):
		writeError(w, http.StatusForbidden, "access denied")
	case errors.Is(err, shares.ErrInvalidPasscode):
		writeError(w, http.StatusUnauthorized, "invalid passcode")
	case errors.Is(err, shares.ErrDownloadLimit):
		writeError(w, http.StatusGone, "download limit reached")
	case errors.Is(err, shares.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, storage.ErrNotFound):
		writeError(w, http.StatusNotFound, "target not found")
	case errors.Is(err, storage.ErrInvalidPath):
		writeError(w, http.StatusForbidden, "access denied")
	default:
		log.Printf("share error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
}
