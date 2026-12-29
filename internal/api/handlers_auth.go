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
	mux.HandleFunc("PATCH /api/auth/profile", s.handleUpdateProfile)
	mux.HandleFunc("POST /api/auth/password", s.handleChangePassword)
	mux.HandleFunc("GET /api/auth/sessions", s.handleAuthSessionsList)
	mux.HandleFunc("DELETE /api/auth/sessions/{id}", s.handleAuthSessionRevoke)
	mux.HandleFunc("POST /api/auth/sessions/revoke-others", s.handleAuthSessionsRevokeOthers)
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

func (s *server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		DisplayName     *string          `json:"display_name"`
		Username        *string          `json:"username"`
		Email           optional[string] `json:"email"`
		CurrentPassword string           `json:"current_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	usernameChanged := body.Username != nil && strings.TrimSpace(*body.Username) != u.Username
	emailChanged := false
	if body.Email.Set {
		currentEmail := ""
		if u.Email != nil {
			currentEmail = strings.ToLower(strings.TrimSpace(*u.Email))
		}
		nextEmail := ""
		if body.Email.Val != nil {
			nextEmail = strings.ToLower(strings.TrimSpace(*body.Email.Val))
		}
		emailChanged = nextEmail != currentEmail
	}

	ip := s.clientIP(r)
	if usernameChanged || emailChanged {
		rlIP := auth.RateLimitIP(ip)
		if !s.pwRL.Reserve(u.ID) || !s.pwIPRL.Reserve(rlIP) {
			writeError(w, http.StatusTooManyRequests, "too many password attempts")
			return
		}
		match, err := s.users.VerifyUserPassword(r.Context(), u.ID, body.CurrentPassword)
		if err != nil {
			log.Printf("verify profile password error: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
		if !match {
			s.logAudit(r.Context(), u.ID, "", "auth.profile.update", "fail", ip, "", "invalid current password")
			writeError(w, http.StatusForbidden, "invalid current password")
			return
		}
		s.pwRL.Reset(u.ID)
	}

	updated, err := s.users.UpdateProfile(r.Context(), u.ID, auth.ProfilePatch{
		DisplayName: body.DisplayName,
		Username:    body.Username,
		Email:       body.Email.ptr(),
	})
	if err != nil {
		writeProfileErr(w, err)
		return
	}

	var changed []string
	if body.DisplayName != nil {
		changed = append(changed, "display_name")
	}
	if usernameChanged {
		changed = append(changed, "username")
	}
	if emailChanged {
		changed = append(changed, "email")
	}
	s.logAudit(r.Context(), u.ID, "", "auth.profile.update", "ok", ip, "", strings.Join(changed, ","))

	writeJSON(w, http.StatusOK, authSessionResponse{
		User:                updated,
		EffectiveQuotaBytes: s.effectiveQuota(r.Context(), &updated),
		ChunkSize:           s.chunkSize(),
		BaseURL:             s.cfg.BaseURL,
	})
}

func (s *server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.NewPassword) < 8 {
		writeError(w, http.StatusBadRequest, "password must be at least 8 characters")
		return
	}

	ip := s.clientIP(r)
	rlIP := auth.RateLimitIP(ip)
	if !s.pwRL.Reserve(u.ID) || !s.pwIPRL.Reserve(rlIP) {
		writeError(w, http.StatusTooManyRequests, "too many password attempts")
		return
	}
	match, err := s.users.VerifyUserPassword(r.Context(), u.ID, body.CurrentPassword)
	if err != nil {
		log.Printf("verify current password error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if !match {
		s.logAudit(r.Context(), u.ID, "", "auth.password.change", "fail", ip, "", "invalid current password")
		writeError(w, http.StatusForbidden, "invalid current password")
		return
	}

	if err := s.users.ChangePassword(r.Context(), u.ID, body.NewPassword, s.sessions.ReadCookie(r)); err != nil {
		writeProfileErr(w, err)
		return
	}
	s.pwRL.Reset(u.ID)
	s.logAudit(r.Context(), u.ID, "", "auth.password.change", "ok", ip, "", "")
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleAuthSessionsList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	list, err := s.sessions.ListByUser(r.Context(), u.ID, s.sessions.ReadCookie(r))
	if err != nil {
		log.Printf("list sessions error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": list})
}

func (s *server) handleAuthSessionRevoke(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	sessionID := r.PathValue("id")
	if err := s.sessions.RevokeByID(r.Context(), u.ID, sessionID); err != nil {
		if errors.Is(err, auth.ErrNotFound) {
			writeError(w, http.StatusNotFound, "session not found")
			return
		}
		log.Printf("revoke session error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	s.logAudit(r.Context(), u.ID, "", "auth.session.revoke", "ok", s.clientIP(r), "", sessionID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleAuthSessionsRevokeOthers(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	removed, err := s.sessions.RevokeOthers(r.Context(), u.ID, s.sessions.ReadCookie(r))
	if err != nil {
		log.Printf("revoke other sessions error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	s.logAudit(r.Context(), u.ID, "", "auth.session.revoke", "ok", s.clientIP(r), "", "others")
	writeJSON(w, http.StatusOK, map[string]int64{"removed": removed})
}

func writeProfileErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, auth.ErrDuplicateUsername):
		writeError(w, http.StatusConflict, "username already exists")
	case errors.Is(err, auth.ErrDuplicateEmail):
		writeError(w, http.StatusConflict, "email already exists")
	case errors.Is(err, auth.ErrNotFound):
		writeError(w, http.StatusNotFound, "user not found")
	default:
		log.Printf("profile update error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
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
