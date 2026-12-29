package api

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"satchel/internal/audit"
	"satchel/internal/auth"
	"satchel/internal/storage"
)

func (s *server) registerAdminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/users", s.handleAdminUsersList)
	mux.HandleFunc("POST /api/admin/users", s.handleAdminUsersCreate)
	mux.HandleFunc("PATCH /api/admin/users/{id}", s.handleAdminUsersUpdate)
	mux.HandleFunc("DELETE /api/admin/users/{id}", s.handleAdminUsersDelete)
	mux.HandleFunc("POST /api/admin/storage/recalculate", s.handleAdminStorageRecalculate)
	mux.HandleFunc("GET /api/admin/settings", s.handleAdminSettingsGet)
	mux.HandleFunc("PUT /api/admin/settings", s.handleAdminSettingsPut)
	mux.HandleFunc("GET /api/admin/audit", s.handleAdminAuditList)
}

type settingsPayload struct {
	TrashRetentionDays   int   `json:"trash_retention_days"`
	DefaultQuotaBytes    int64 `json:"default_quota_bytes"`
	RegistrationDisabled bool  `json:"registration_disabled"`
}

func (s *server) handleAdminUsersList(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	users, err := s.users.ListAll(r.Context())
	if err != nil {
		log.Printf("list users error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *server) handleAdminUsersCreate(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var body struct {
		Username    string `json:"username"`
		DisplayName string `json:"display_name"`
		Role        string `json:"role"`
		Password    string `json:"password"`
		QuotaBytes  *int64 `json:"quota_bytes"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	created, err := s.users.CreateUser(r.Context(), body.Username, body.DisplayName, body.Role, body.Password, body.QuotaBytes)
	if err != nil {
		writeAuthAdminErr(w, err)
		return
	}
	s.logAudit(r.Context(), admin.ID, "", "admin.user.create", "ok", s.clientIP(r), "", created.Username)
	writeJSON(w, http.StatusCreated, created)
}

func (s *server) handleAdminUsersUpdate(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	var body struct {
		DisplayName *string         `json:"display_name"`
		Role        *string         `json:"role"`
		Password    *string         `json:"password"`
		QuotaBytes  optional[int64] `json:"quota_bytes"`
		Disabled    *bool           `json:"disabled"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if id == admin.ID {
		if body.Disabled != nil && *body.Disabled {
			writeError(w, http.StatusBadRequest, "cannot disable your own account")
			return
		}
		if body.Role != nil && *body.Role != "admin" {
			writeError(w, http.StatusBadRequest, "cannot demote your own account")
			return
		}
	}
	updated, err := s.users.UpdateUser(r.Context(), id, auth.UserPatch{
		DisplayName: body.DisplayName,
		Role:        body.Role,
		Password:    body.Password,
		QuotaBytes:  body.QuotaBytes.ptr(),
		Disabled:    body.Disabled,
	})
	if err != nil {
		writeAuthAdminErr(w, err)
		return
	}
	s.logAudit(r.Context(), admin.ID, "", "admin.user.update", "ok", s.clientIP(r), "", updated.Username)
	writeJSON(w, http.StatusOK, updated)
}

func (s *server) handleAdminUsersDelete(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if id == admin.ID {
		writeError(w, http.StatusBadRequest, "cannot delete your own account")
		return
	}
	deleteFilesParam := r.URL.Query().Get("delete_files")
	deleteFiles := deleteFilesParam == "1" || deleteFilesParam == "true"
	if err := s.users.DeleteUser(r.Context(), id); err != nil {
		writeAuthAdminErr(w, err)
		return
	}
	details := id
	if deleteFiles {
		if err := storage.ValidateEntryName(id); err == nil {
			userFilesDir := filepath.Join(s.cfg.DataDir, "files", "users", id)
			userThumbsDir := filepath.Join(s.cfg.DataDir, "thumbs", id)
			if err := os.RemoveAll(userFilesDir); err != nil {
				log.Printf("remove deleted user files %s: %v", id, err)
			}
			_ = os.RemoveAll(userThumbsDir)
			details = id + " (files deleted)"
		}
	}
	s.logAudit(r.Context(), admin.ID, "", "admin.user.delete", "ok", s.clientIP(r), "", details)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "files_deleted": deleteFiles})
}

func (s *server) handleAdminStorageRecalculate(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	users, err := s.users.ListAll(r.Context())
	if err != nil {
		log.Printf("list users for recalculate: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	type recalcItem struct {
		UserID    string `json:"user_id"`
		Username  string `json:"username"`
		UsedBytes int64  `json:"used_bytes"`
	}
	results := make([]recalcItem, 0, len(users))
	extendDeadlines(w, false, true)
	for _, u := range users {
		total, err := s.storage.CalcUserUsage(u.ID)
		if err != nil {
			log.Printf("calc usage for %s: %v", u.ID, err)
			writeError(w, http.StatusInternalServerError, "failed to recalculate storage usage")
			return
		}
		if err := s.users.SetUsedBytes(r.Context(), u.ID, total); err != nil {
			log.Printf("set used_bytes for %s: %v", u.ID, err)
			writeError(w, http.StatusInternalServerError, "failed to update storage usage")
			return
		}
		results = append(results, recalcItem{UserID: u.ID, Username: u.Username, UsedBytes: total})
	}
	s.logAudit(r.Context(), admin.ID, "", "admin.storage.recalculate", "ok", s.clientIP(r), "", fmt.Sprintf("%d users", len(results)))
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func (s *server) handleAdminSettingsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	regRaw := s.getSettingString(r.Context(), "registration_disabled", "1")
	writeJSON(w, http.StatusOK, settingsPayload{
		TrashRetentionDays:   s.getTrashRetentionDays(r.Context()),
		DefaultQuotaBytes:    s.getDefaultQuotaBytes(r.Context()),
		RegistrationDisabled: regRaw != "0" && regRaw != "false",
	})
}

func (s *server) handleAdminSettingsPut(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var raw struct {
		TrashRetentionDays   *int   `json:"trash_retention_days"`
		DefaultQuotaBytes    *int64 `json:"default_quota_bytes"`
		RegistrationDisabled *bool  `json:"registration_disabled"`
	}
	if !decodeJSON(w, r, &raw) {
		return
	}
	regRaw := s.getSettingString(r.Context(), "registration_disabled", "1")
	body := settingsPayload{
		TrashRetentionDays:   s.getTrashRetentionDays(r.Context()),
		DefaultQuotaBytes:    s.getDefaultQuotaBytes(r.Context()),
		RegistrationDisabled: regRaw != "0" && regRaw != "false",
	}
	if raw.TrashRetentionDays != nil {
		body.TrashRetentionDays = *raw.TrashRetentionDays
	}
	if raw.DefaultQuotaBytes != nil {
		body.DefaultQuotaBytes = *raw.DefaultQuotaBytes
	}
	if raw.RegistrationDisabled != nil {
		body.RegistrationDisabled = *raw.RegistrationDisabled
	}
	if body.TrashRetentionDays < 1 {
		writeError(w, http.StatusBadRequest, "trash_retention_days must be >= 1")
		return
	}
	if body.DefaultQuotaBytes < -1 {
		writeError(w, http.StatusBadRequest, "default_quota_bytes must be >= -1")
		return
	}

	regVal := "0"
	if body.RegistrationDisabled {
		regVal = "1"
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		log.Printf("begin settings tx: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	defer tx.Rollback()

	pairs := [][2]string{
		{"trash_retention_days", strconv.Itoa(body.TrashRetentionDays)},
		{"default_quota_bytes", strconv.FormatInt(body.DefaultQuotaBytes, 10)},
		{"registration_disabled", regVal},
	}
	for _, kv := range pairs {
		if _, err := tx.ExecContext(
			r.Context(),
			`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			kv[0], kv[1], now,
		); err != nil {
			log.Printf("upsert setting %s: %v", kv[0], err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		log.Printf("commit settings tx: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	s.logAudit(r.Context(), admin.ID, "", "admin.settings.update", "ok", s.clientIP(r), "", "")
	writeJSON(w, http.StatusOK, body)
}

func (s *server) handleAdminAuditList(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	q := r.URL.Query()
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 1 {
		page = 1
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}

	entries, total, err := s.audit.List(r.Context(), audit.Filter{
		Action: q.Get("action"),
		Status: q.Get("status"),
		Query:  q.Get("q"),
		Page:   page,
		Limit:  limit,
	})
	if err != nil {
		log.Printf("list audit error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": entries,
		"total":   total,
		"page":    page,
		"limit":   limit,
	})
}

func writeAuthAdminErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, auth.ErrDuplicateUsername):
		writeError(w, http.StatusConflict, "username already exists")
	case errors.Is(err, auth.ErrNotFound):
		writeError(w, http.StatusNotFound, "user not found")
	default:
		log.Printf("admin user error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
}
