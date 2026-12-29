package api

import (
	"errors"
	"log"
	"net/http"
	"strings"

	"satchel/internal/auth"
)

func (s *server) registerAuthRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/auth/me", s.handleMe)
	mux.HandleFunc("GET /api/users/directory", s.handleUsersDirectory)
}

type authSessionResponse struct {
	User                auth.User `json:"user"`
	EffectiveQuotaBytes int64     `json:"effective_quota_bytes"`
	ChunkSize           int64     `json:"chunk_size"`
	BaseURL             string    `json:"base_url"`
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	if len(body.Username) > 128 {
		writeError(w, http.StatusUnauthorized, "invalid username or password")
		return
	}

	ip := s.clientIP(r)
	rlIP := auth.RateLimitIP(ip)
	loginKey := rlIP + "\x00" + strings.ToLower(strings.TrimSpace(body.Username))
	if !s.loginRL.Reserve(loginKey) || !s.loginIPRL.Reserve(rlIP) {
		writeError(w, http.StatusTooManyRequests, "too many login attempts")
		return
	}

	user, err := s.users.Authenticate(r.Context(), body.Username, body.Password)
	if err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			s.logAudit(r.Context(), "", "", "auth.login", "fail", ip, "", "invalid credentials")
			writeError(w, http.StatusUnauthorized, "invalid username or password")
			return
		}
		log.Printf("authenticate error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	rawToken, exp, err := s.sessions.Create(r.Context(), user.ID, ip, r.UserAgent())
	if err != nil {
		log.Printf("create session error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	s.loginRL.Reset(loginKey)
	s.sessions.SetCookie(w, r, rawToken, exp)
	s.logAudit(r.Context(), user.ID, "", "auth.login", "ok", ip, "", user.Username)

	writeJSON(w, http.StatusOK, authSessionResponse{
		User:                user,
		EffectiveQuotaBytes: s.effectiveQuota(r.Context(), &user),
		ChunkSize:           s.chunkSize(),
		BaseURL:             s.cfg.BaseURL,
	})
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	token := s.sessions.ReadCookie(r)
	var actorID string
	if token != "" {
		if u, err := s.sessions.Lookup(r.Context(), token); err == nil {
			actorID = u.ID
		}
		if err := s.sessions.Delete(r.Context(), token); err != nil {
			log.Printf("delete session error: %v", err)
		}
	}
	s.sessions.ClearCookie(w, r)
	if actorID != "" {
		s.logAudit(r.Context(), actorID, "", "auth.logout", "ok", s.clientIP(r), "", "")
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleMe(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, authSessionResponse{
		User:                *u,
		EffectiveQuotaBytes: s.effectiveQuota(r.Context(), u),
		ChunkSize:           s.chunkSize(),
		BaseURL:             s.cfg.BaseURL,
	})
}

func (s *server) handleUsersDirectory(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	entries, err := s.users.SearchDirectory(r.Context(), r.URL.Query().Get("q"), u.ID, 20)
	if err != nil {
		log.Printf("search directory error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": entries})
}
