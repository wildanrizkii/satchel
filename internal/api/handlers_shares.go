package api

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"satchel/internal/auth"
	"satchel/internal/config"
	"satchel/internal/shares"
	"satchel/internal/storage"
)

const (
	downloadResumeTTL        = 15 * time.Minute
	maxDownloadResumeEntries = 4096
)

type resumeTokenEntry struct {
	shareID    string
	targetPath string
	expiresAt  time.Time
}

type downloadResumeStore struct {
	mu      sync.Mutex
	entries map[string]resumeTokenEntry
}

func newDownloadResumeStore() *downloadResumeStore {
	return &downloadResumeStore{entries: make(map[string]resumeTokenEntry)}
}

func downloadResumeCookieName(token, targetPath string) string {
	sum := sha256.Sum256([]byte(token + "\x00" + targetPath))
	return "satchel_dl_" + hex.EncodeToString(sum[:])[:12]
}

func (d *downloadResumeStore) Issue(w http.ResponseWriter, r *http.Request, cfg config.Config, token, shareID, targetPath string) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		log.Printf("generate download resume token: %v", err)
		return
	}
	val := base64.RawURLEncoding.EncodeToString(raw[:])
	sum := sha256.Sum256([]byte(val))
	key := hex.EncodeToString(sum[:])
	now := time.Now().UTC()
	exp := now.Add(downloadResumeTTL)

	d.mu.Lock()
	if len(d.entries) >= maxDownloadResumeEntries {
		for k, entry := range d.entries {
			if !now.Before(entry.expiresAt) {
				delete(d.entries, k)
			}
		}
		if len(d.entries) >= maxDownloadResumeEntries {
			var oldestKey string
			var oldestExp time.Time
			first := true
			for k, entry := range d.entries {
				if first || entry.expiresAt.Before(oldestExp) {
					oldestKey = k
					oldestExp = entry.expiresAt
					first = false
				}
			}
			if !first {
				delete(d.entries, oldestKey)
			}
		}
	}
	d.entries[key] = resumeTokenEntry{
		shareID:    shareID,
		targetPath: targetPath,
		expiresAt:  exp,
	}
	d.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     downloadResumeCookieName(token, targetPath),
		Value:    val,
		Path:     "/api/s/" + token + "/download",
		Expires:  exp,
		MaxAge:   int(downloadResumeTTL.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   auth.ShouldSetSecureCookie(cfg.CookieSecure, r, cfg.TrustedProxies),
	})
}

func (d *downloadResumeStore) Valid(r *http.Request, token, shareID, targetPath string) bool {
	c, err := r.Cookie(downloadResumeCookieName(token, targetPath))
	if err != nil || c.Value == "" {
		return false
	}
	sum := sha256.Sum256([]byte(c.Value))
	key := hex.EncodeToString(sum[:])
	now := time.Now().UTC()

	d.mu.Lock()
	entry, ok := d.entries[key]
	if ok && !now.Before(entry.expiresAt) {
		delete(d.entries, key)
		ok = false
	}
	d.mu.Unlock()
	if !ok {
		return false
	}
	return entry.shareID == shareID && entry.targetPath == targetPath
}

func (s *server) registerShareRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/shares/by-me", s.handleSharesByMe)
	mux.HandleFunc("GET /api/shares/with-me", s.handleSharesWithMe)
	mux.HandleFunc("POST /api/shares", s.handleSharesCreate)
	mux.HandleFunc("PATCH /api/shares/{id}", s.handleSharesUpdate)
	mux.HandleFunc("DELETE /api/shares/{id}", s.handleSharesDelete)

	mux.HandleFunc("GET /api/s/{token}", s.handlePublicShareMeta)
	mux.HandleFunc("POST /api/s/{token}/unlock", s.handlePublicShareUnlock)
	mux.HandleFunc("GET /api/s/{token}/list", s.handlePublicShareList)
	mux.HandleFunc("GET /api/s/{token}/download", s.handlePublicShareDownload)
	mux.HandleFunc("GET /api/s/{token}/preview", s.handlePublicSharePreview)
	mux.HandleFunc("POST /api/s/{token}/mkdir", s.handlePublicShareMkdir)
	mux.HandleFunc("POST /api/s/{token}/rename", s.handlePublicShareRename)
	mux.HandleFunc("POST /api/s/{token}/move", s.handlePublicShareMove)
	mux.HandleFunc("POST /api/s/{token}/delete", s.handlePublicShareDelete)
	mux.HandleFunc("POST /api/s/{token}/uploads", s.handlePublicShareUploadInit)
	mux.HandleFunc("GET /api/s/{token}/uploads/{id}", s.handlePublicShareUploadGet)
	mux.HandleFunc("PUT /api/s/{token}/uploads/{id}/chunks/{index}", s.handlePublicShareUploadPutChunk)
	mux.HandleFunc("POST /api/s/{token}/uploads/{id}/complete", s.handlePublicShareUploadComplete)
	mux.HandleFunc("DELETE /api/s/{token}/uploads/{id}", s.handlePublicShareUploadAbort)
}

type sharedWithMeItem struct {
	Token         string  `json:"token"`
	OwnerName     string  `json:"owner_name"`
	TargetName    string  `json:"target_name"`
	TargetKind    string  `json:"target_kind"`
	EffectivePerm string  `json:"effective_perm"`
	Label         string  `json:"label"`
	ExpiresAt     *string `json:"expires_at"`
	CreatedAt     string  `json:"created_at"`
}

type publicShareMeta struct {
	Token                         string  `json:"token"`
	Mode                          string  `json:"mode"`
	TargetKind                    string  `json:"target_kind"`
	TargetName                    string  `json:"target_name"`
	EffectivePerm                 string  `json:"effective_perm"`
	RequiresPasscode              bool    `json:"requires_passcode"`
	Unlocked                      bool    `json:"unlocked"`
	RequiresLogin                 bool    `json:"requires_login"`
	ExpiresAt                     *string `json:"expires_at"`
	MaxUploadBytes                *int64  `json:"max_upload_bytes"`
	MaxFileSizeBytes              *int64  `json:"max_file_size_bytes"`
	UploadedBytes                 int64   `json:"uploaded_bytes"`
	OwnerRemainingBytes           *int64  `json:"owner_remaining_bytes,omitempty"`
	EffectiveRemainingUploadBytes *int64  `json:"effective_remaining_upload_bytes,omitempty"`
	ChunkSize                     int64   `json:"chunk_size"`
	Label                         string  `json:"label"`
}

type shareUploadSession struct {
	ID             string `json:"id"`
	DestRelPath    string `json:"dest_rel_path"`
	Filename       string `json:"filename"`
	TotalSize      int64  `json:"total_size"`
	ChunkSize      int64  `json:"chunk_size"`
	TotalChunks    int    `json:"total_chunks"`
	ReceivedChunks []int  `json:"received_chunks"`
	ExpiresAt      string `json:"expires_at"`
}

func (s *server) handleSharesByMe(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	list, err := s.shares.ListByOwner(r.Context(), u.ID)
	if err != nil {
		writeShareErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": list})
}

func (s *server) handleSharesWithMe(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	list, err := s.shares.ListWithUser(r.Context(), u.ID)
	if err != nil {
		writeShareErr(w, err)
		return
	}
	projected := make([]sharedWithMeItem, 0, len(list))
	for _, sh := range list {
		projected = append(projected, sharedWithMeItem{
			Token:         sh.Token,
			OwnerName:     sh.OwnerName,
			TargetName:    targetBaseName(sh.TargetRelPath),
			TargetKind:    sh.TargetKind,
			EffectivePerm: sh.EffectivePerm,
			Label:         sh.Label,
			ExpiresAt:     sh.ExpiresAt,
			CreatedAt:     sh.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": projected})
}

func (s *server) handleSharesCreate(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		TargetRelPath    string                  `json:"target_rel_path"`
		Mode             string                  `json:"mode"`
		Permission       string                  `json:"permission"`
		Passcode         string                  `json:"passcode"`
		ExpiresAt        *string                 `json:"expires_at"`
		MaxDownloads     *int                    `json:"max_downloads"`
		MaxUploadBytes   *int64                  `json:"max_upload_bytes"`
		MaxFileSizeBytes *int64                  `json:"max_file_size_bytes"`
		Label            string                  `json:"label"`
		Users            []shares.ShareUserInput `json:"users"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sh, err := s.shares.Create(r.Context(), shares.CreateRequest{
		OwnerID:          u.ID,
		TargetRelPath:    body.TargetRelPath,
		Mode:             body.Mode,
		Permission:       body.Permission,
		Passcode:         body.Passcode,
		ExpiresAt:        body.ExpiresAt,
		MaxDownloads:     body.MaxDownloads,
		MaxUploadBytes:   body.MaxUploadBytes,
		MaxFileSizeBytes: body.MaxFileSizeBytes,
		Label:            body.Label,
		Users:            body.Users,
	})
	if err != nil {
		writeShareErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, sh.ID, "share.create", "ok", s.clientIP(r), sh.TargetRelPath, sh.Mode+":"+sh.Permission)
	actorName := u.DisplayName
	if actorName == "" {
		actorName = u.Username
	}
	targetName := targetBaseName(sh.TargetRelPath)
	s.recordNotification(
		r.Context(),
		u.ID,
		actorName,
		"share",
		fmt.Sprintf("shared %s with %s access", targetName, sh.Permission),
		sh.TargetRelPath,
		targetName,
	)
	for _, recipient := range sh.Users {
		s.recordNotification(
			r.Context(),
			recipient.UserID,
			actorName,
			"share",
			fmt.Sprintf("shared %s with you", targetName),
			sh.TargetRelPath,
			targetName,
		)
	}
	writeJSON(w, http.StatusCreated, sh)
}

func (s *server) handleSharesUpdate(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	shareID := r.PathValue("id")
	var body struct {
		Permission       *string                  `json:"permission"`
		Passcode         *string                  `json:"passcode"`
		ExpiresAt        optional[string]         `json:"expires_at"`
		MaxDownloads     optional[int]            `json:"max_downloads"`
		MaxUploadBytes   optional[int64]          `json:"max_upload_bytes"`
		MaxFileSizeBytes optional[int64]          `json:"max_file_size_bytes"`
		Label            *string                  `json:"label"`
		Users            *[]shares.ShareUserInput `json:"users"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sh, err := s.shares.Update(r.Context(), u.ID, shareID, shares.UpdateRequest{
		Permission:       body.Permission,
		Passcode:         body.Passcode,
		ExpiresAt:        body.ExpiresAt.ptr(),
		MaxDownloads:     body.MaxDownloads.ptr(),
		MaxUploadBytes:   body.MaxUploadBytes.ptr(),
		MaxFileSizeBytes: body.MaxFileSizeBytes.ptr(),
		Label:            body.Label,
		Users:            body.Users,
	})
	if err != nil {
		writeShareErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, sh.ID, "share.update", "ok", s.clientIP(r), sh.TargetRelPath, "")
	writeJSON(w, http.StatusOK, sh)
}

func (s *server) handleSharesDelete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	shareID := r.PathValue("id")
	if err := s.shares.Revoke(r.Context(), u.ID, shareID); err != nil {
		writeShareErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, shareID, "share.revoke", "ok", s.clientIP(r), "", "")
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handlePublicShareMeta(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	sh, err := s.shares.GetByToken(r.Context(), token)
	if err != nil {
		writeShareErr(w, err)
		return
	}
	if sh.RevokedAt != nil || isShareExpired(sh.ExpiresAt) {
		writeError(w, http.StatusGone, "share is no longer available")
		return
	}
	if _, err := s.storage.Stat(r.Context(), sh.OwnerID, sh.TargetRelPath); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			writeError(w, http.StatusNotFound, "share target not found")
			return
		}
		if errors.Is(err, storage.ErrInvalidPath) {
			writeError(w, http.StatusForbidden, "access denied")
			return
		}
		log.Printf("stat share target: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	user, _ := s.currentUser(r)
	shareCookie := readShareCookie(r, token)
	requiresLogin := sh.Mode == shares.ModeUsers
	requiresPasscode := sh.Mode == shares.ModeToken && sh.HasPasscode
	unlocked := false
	effectivePerm := ""

	access, status, err := s.shares.ResolveAccess(r.Context(), token, user, shareCookie, "")
	if err == nil {
		unlocked = true
		effectivePerm = access.EffectivePerm
	} else if sh.Mode == shares.ModeUsers && status == http.StatusForbidden {
		writeError(w, http.StatusForbidden, "access denied")
		return
	} else if status == http.StatusNotFound {
		writeError(w, http.StatusNotFound, "share target not found")
		return
	} else if status >= 500 {
		log.Printf("resolve share meta: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	var ownerRemaining *int64
	var effectiveRemaining *int64
	if unlocked && sh.TargetKind == "dir" && (effectivePerm == shares.PermUploader || effectivePerm == shares.PermEditor) {
		if owner, err := s.users.GetByID(r.Context(), sh.OwnerID); err == nil {
			quota := s.effectiveQuota(r.Context(), &owner)
			if quota >= 0 {
				var reserved int64
				nowStr := time.Now().UTC().Format(time.RFC3339)
				_ = s.db.SQL().QueryRowContext(
					r.Context(),
					`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE owner_id = ? AND expires_at > ?`,
					sh.OwnerID, nowStr,
				).Scan(&reserved)
				rem := quota - owner.UsedBytes - reserved
				if rem < 0 {
					rem = 0
				}
				ownerRemaining = &rem
			}
		}

		var shareRemaining *int64
		if sh.MaxUploadBytes != nil && *sh.MaxUploadBytes >= 0 {
			rem := *sh.MaxUploadBytes - sh.UploadedBytes
			if rem < 0 {
				rem = 0
			}
			shareRemaining = &rem
		}
		switch {
		case ownerRemaining != nil && shareRemaining != nil:
			v := *ownerRemaining
			if *shareRemaining < v {
				v = *shareRemaining
			}
			effectiveRemaining = &v
		case ownerRemaining != nil:
			v := *ownerRemaining
			effectiveRemaining = &v
		case shareRemaining != nil:
			v := *shareRemaining
			effectiveRemaining = &v
		}
	}

	meta := publicShareMeta{
		Token:            sh.Token,
		Mode:             sh.Mode,
		TargetKind:       sh.TargetKind,
		EffectivePerm:    effectivePerm,
		RequiresPasscode: requiresPasscode,
		Unlocked:         unlocked,
		RequiresLogin:    requiresLogin,
		ExpiresAt:        sh.ExpiresAt,
		ChunkSize:        s.chunkSize(),
	}
	if unlocked {
		meta.TargetName = targetBaseName(sh.TargetRelPath)
		meta.Label = sh.Label
		meta.MaxUploadBytes = sh.MaxUploadBytes
		meta.MaxFileSizeBytes = sh.MaxFileSizeBytes
		meta.UploadedBytes = sh.UploadedBytes
		meta.OwnerRemainingBytes = ownerRemaining
		meta.EffectiveRemainingUploadBytes = effectiveRemaining
	}
	writeJSON(w, http.StatusOK, meta)
}

func (s *server) handlePublicShareUnlock(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	var body struct {
		Passcode string `json:"passcode"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}

	ip := s.clientIP(r)
	rlIP := auth.RateLimitIP(ip)
	shareKey := rlIP + "\x00" + token
	if !s.shareRL.Reserve(shareKey) || !s.shareIPRL.Reserve(rlIP) {
		writeError(w, http.StatusTooManyRequests, "too many passcode attempts")
		return
	}

	cookieVal, err := s.shares.VerifyPasscode(r.Context(), token, body.Passcode)
	if err != nil {
		if errors.Is(err, shares.ErrInvalidPasscode) {
			s.logAudit(r.Context(), "", "", "share.unlock", "fail", ip, "", "invalid passcode")
		}
		writeShareErr(w, err)
		return
	}

	s.shareRL.Reset(shareKey)
	exp := time.Now().UTC().Add(shareCookieTTL)
	http.SetCookie(w, &http.Cookie{
		Name:     shares.ShareCookieName(token),
		Value:    cookieVal,
		Path:     "/api/s/" + token,
		Expires:  exp,
		MaxAge:   int(shareCookieTTL.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   auth.ShouldSetSecureCookie(s.cfg.CookieSecure, r, s.cfg.TrustedProxies),
	})
	s.logAudit(r.Context(), "", "", "share.unlock", "ok", ip, "", "")
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) resolveShare(w http.ResponseWriter, r *http.Request, subPath string) (shares.ResolvedAccess, *auth.User, bool) {
	token := r.PathValue("token")
	user, _ := s.currentUser(r)
	access, status, err := s.shares.ResolveAccess(r.Context(), token, user, readShareCookie(r, token), subPath)
	if err != nil {
		if status >= 500 {
			log.Printf("resolve share access: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return shares.ResolvedAccess{}, nil, false
		}
		writeError(w, status, err.Error())
		return shares.ResolvedAccess{}, nil, false
	}
	return access, user, true
}

func (s *server) handlePublicShareList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	access, _, ok := s.resolveShare(w, r, q.Get("path"))
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermViewer && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}

	sh := access.Share
	if sh.TargetKind == "file" {
		entry, err := s.storage.Stat(r.Context(), sh.OwnerID, sh.TargetRelPath)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		entry.Name = targetBaseName(sh.TargetRelPath)
		entry.RelPath = ""
		writeJSON(w, http.StatusOK, map[string]any{
			"path":    "",
			"entries": []storage.FileEntry{entry},
		})
		return
	}

	entries, err := s.storage.List(r.Context(), sh.OwnerID, access.SubRelPath, q.Get("sort"), q.Get("dir"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	for i := range entries {
		entries[i].RelPath = stripSharePrefix(sh.TargetRelPath, entries[i].RelPath)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    stripSharePrefix(sh.TargetRelPath, access.SubRelPath),
		"entries": entries,
	})
}

func (s *server) handlePublicShareDownload(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if rawPaths := q.Get("paths"); rawPaths != "" {
		access, _, ok := s.resolveShare(w, r, "")
		if !ok {
			return
		}
		if access.EffectivePerm != shares.PermViewer && access.EffectivePerm != shares.PermEditor {
			writeError(w, http.StatusForbidden, "access denied")
			return
		}
		sh := access.Share
		parts := splitCommaPaths(rawPaths)
		if len(parts) == 0 {
			writeError(w, http.StatusBadRequest, "paths is required")
			return
		}
		fullPaths := make([]string, 0, len(parts))
		for _, sub := range parts {
			resolved, _, ok := s.resolveShare(w, r, sub)
			if !ok {
				return
			}
			if _, err := s.storage.Stat(r.Context(), sh.OwnerID, resolved.SubRelPath); err != nil {
				writeStorageErr(w, err)
				return
			}
			fullPaths = append(fullPaths, resolved.SubRelPath)
		}
		if r.Method != http.MethodHead {
			if err := s.shares.IncrementDownload(r.Context(), sh.ID); err != nil {
				writeShareErr(w, err)
				return
			}
		}
		s.serveShareZip(w, r, sh, fullPaths, targetBaseName(sh.TargetRelPath))
		return
	}

	access, _, ok := s.resolveShare(w, r, q.Get("path"))
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermViewer && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	sh := access.Share

	root, _, err := s.storage.OpenUserRoot(sh.OwnerID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	f, info, err := openRegularNoSymlink(root, access.SubRelPath)
	if errors.Is(err, errTargetIsDir) {
		root.Close()
		if r.Method != http.MethodHead {
			if err := s.shares.IncrementDownload(r.Context(), sh.ID); err != nil {
				writeShareErr(w, err)
				return
			}
		}
		s.serveShareZip(w, r, sh, []string{access.SubRelPath}, targetBaseName(access.SubRelPath))
		return
	}
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer f.Close()

	// Allow Range continuation on capped shares only with the resume cookie issued on a counted download.
	if r.Method != http.MethodHead {
		if isContinuationRange(r.Header.Get("Range")) {
			if sh.MaxDownloads != nil && (*sh.MaxDownloads == 0 || sh.DownloadCount == 0 || !s.dlResume.Valid(r, sh.Token, sh.ID, access.SubRelPath)) {
				writeError(w, http.StatusGone, "download limit reached")
				return
			}
		} else {
			if err := s.shares.IncrementDownload(r.Context(), sh.ID); err != nil {
				writeShareErr(w, err)
				return
			}
			if sh.MaxDownloads != nil {
				s.dlResume.Issue(w, r, s.cfg, sh.Token, sh.ID, access.SubRelPath)
			}
		}
	}

	name := targetBaseName(access.SubRelPath)
	extendDeadlines(w, false, true)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func (s *server) serveShareZip(w http.ResponseWriter, r *http.Request, sh shares.Share, fullPaths []string, baseName string) {
	zipName := baseName
	if zipName == "" {
		zipName = targetBaseName(sh.TargetRelPath)
	}
	if zipName == "" {
		zipName = "satchel-share"
	}
	zipName += ".zip"

	extendDeadlines(w, false, true)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": zipName}))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	if err := s.streamShareZip(r.Context(), sh.OwnerID, sh.TargetRelPath, fullPaths, w); err != nil {
		log.Printf("stream share zip error: %v", err)
	}
}

func (s *server) streamShareZip(ctx context.Context, ownerID, shareRootRel string, fullPaths []string, w io.Writer) error {
	root, _, err := s.storage.OpenUserRoot(ownerID)
	if err != nil {
		return err
	}
	defer root.Close()

	zw := zip.NewWriter(w)
	seen := make(map[string]struct{})
	for _, full := range fullPaths {
		info, err := lstatNoSymlinkRoot(root, full)
		if err != nil {
			return err
		}
		if info.IsDir() {
			if err := zipShareDir(ctx, root, zw, shareRootRel, full, seen); err != nil {
				return err
			}
			continue
		}
		if info.Mode().IsRegular() {
			if err := zipShareFile(ctx, root, zw, shareRootRel, full, seen); err != nil {
				return err
			}
		}
	}
	return zw.Close()
}

func zipShareDir(ctx context.Context, root *os.Root, zw *zip.Writer, shareRootRel, dirRel string, seen map[string]struct{}) error {
	target := "."
	if dirRel != "" {
		target = filepath.FromSlash(dirRel)
	}
	d, err := root.Open(target)
	if err != nil {
		return err
	}
	entries, readErr := d.ReadDir(-1)
	_ = d.Close()
	if readErr != nil {
		return readErr
	}

	if len(entries) == 0 {
		zipName := stripSharePrefix(shareRootRel, dirRel)
		if zipName != "" {
			zipName += "/"
			if _, dup := seen[zipName]; !dup {
				seen[zipName] = struct{}{}
				if _, err := zw.Create(zipName); err != nil {
					return err
				}
			}
		}
		return nil
	}

	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		mode := entry.Type()
		if mode&os.ModeSymlink != 0 || (!mode.IsDir() && !mode.IsRegular()) {
			continue
		}
		child := entry.Name()
		if dirRel != "" {
			child = dirRel + "/" + entry.Name()
		}
		if mode.IsDir() {
			if err := zipShareDir(ctx, root, zw, shareRootRel, child, seen); err != nil {
				return err
			}
		} else {
			if err := zipShareFile(ctx, root, zw, shareRootRel, child, seen); err != nil {
				return err
			}
		}
	}
	return nil
}

func zipShareFile(ctx context.Context, root *os.Root, zw *zip.Writer, shareRootRel, fileRel string, seen map[string]struct{}) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	zipName := stripSharePrefix(shareRootRel, fileRel)
	if zipName == "" {
		zipName = targetBaseName(fileRel)
	}
	if _, dup := seen[zipName]; dup {
		return nil
	}
	f, info, err := openRegularNoSymlink(root, fileRel)
	if err != nil {
		return err
	}
	defer f.Close()

	header, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	header.Name = zipName
	header.Method = zip.Deflate

	ew, err := zw.CreateHeader(header)
	if err != nil {
		return err
	}
	if _, err := io.Copy(ew, f); err != nil {
		return err
	}
	seen[zipName] = struct{}{}
	return nil
}

func (s *server) handlePublicSharePreview(w http.ResponseWriter, r *http.Request) {
	access, _, ok := s.resolveShare(w, r, r.URL.Query().Get("path"))
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermViewer && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	if access.SubRelPath == "" {
		writeError(w, http.StatusBadRequest, "cannot preview a directory")
		return
	}
	sh := access.Share
	if sh.MaxDownloads != nil && (*sh.MaxDownloads == 0 || sh.DownloadCount >= *sh.MaxDownloads) {
		writeError(w, http.StatusGone, "download limit reached")
		return
	}
	s.servePreview(w, r, sh.OwnerID, access.SubRelPath, targetBaseName(access.SubRelPath), sh.MaxDownloads != nil)
}

func (s *server) handlePublicShareMkdir(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ParentPath string `json:"parent_path"`
		Name       string `json:"name"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	access, user, ok := s.resolveShare(w, r, body.ParentPath)
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	if access.Share.TargetKind != "dir" {
		writeError(w, http.StatusForbidden, "cannot create folders in a file share")
		return
	}
	created, err := s.storage.Mkdir(r.Context(), access.Share.OwnerID, access.SubRelPath, body.Name)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), userIDOrEmpty(user), access.Share.ID, "share.mkdir", "ok", s.clientIP(r), created, "")
	writeJSON(w, http.StatusCreated, map[string]string{"path": stripSharePrefix(access.Share.TargetRelPath, created)})
}

func (s *server) handlePublicShareRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		NewName string `json:"new_name"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	access, user, ok := s.resolveShare(w, r, body.Path)
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	if access.SubRelPath == access.Share.TargetRelPath {
		writeError(w, http.StatusForbidden, "cannot rename share root")
		return
	}
	newRel, err := s.storage.Rename(r.Context(), access.Share.OwnerID, access.SubRelPath, body.NewName)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if newRel != access.SubRelPath {
		if err := s.shares.SyncPathsOnMove(r.Context(), access.Share.OwnerID, access.SubRelPath, newRel); err != nil {
			log.Printf("sync shares on shared rename: %v", err)
		}
	}
	s.logAudit(r.Context(), userIDOrEmpty(user), access.Share.ID, "share.rename", "ok", s.clientIP(r), newRel, "")
	writeJSON(w, http.StatusOK, map[string]string{"path": stripSharePrefix(access.Share.TargetRelPath, newRel)})
}

func (s *server) handlePublicShareMove(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string   `json:"path"`
		Paths   []string `json:"paths"`
		DestDir string   `json:"dest_dir"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	paths := collectPaths(body.Paths, body.Path)
	if len(paths) == 0 {
		writeError(w, http.StatusBadRequest, "paths is required")
		return
	}
	destAccess, user, ok := s.resolveShare(w, r, body.DestDir)
	if !ok {
		return
	}
	if destAccess.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	if destAccess.Share.TargetKind != "dir" {
		writeError(w, http.StatusForbidden, "destination is not inside a directory share")
		return
	}

	type moveResult struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	results := make([]moveResult, 0, len(paths))
	ip := s.clientIP(r)
	sh := destAccess.Share
	for _, raw := range paths {
		srcAccess, _, ok := s.resolveShare(w, r, raw)
		if !ok {
			return
		}
		if srcAccess.SubRelPath == sh.TargetRelPath {
			writeError(w, http.StatusForbidden, "cannot move share root")
			return
		}
		newRel, err := s.storage.Move(r.Context(), sh.OwnerID, srcAccess.SubRelPath, destAccess.SubRelPath)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		if newRel != srcAccess.SubRelPath {
			if err := s.shares.SyncPathsOnMove(r.Context(), sh.OwnerID, srcAccess.SubRelPath, newRel); err != nil {
				log.Printf("sync shares on shared move: %v", err)
			}
		}
		s.logAudit(r.Context(), userIDOrEmpty(user), sh.ID, "share.move", "ok", ip, newRel, "")
		results = append(results, moveResult{
			From: stripSharePrefix(sh.TargetRelPath, srcAccess.SubRelPath),
			To:   stripSharePrefix(sh.TargetRelPath, newRel),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"moved": results})
}

func (s *server) handlePublicShareDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path  string   `json:"path"`
		Paths []string `json:"paths"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	paths := collectPaths(body.Paths, body.Path)
	if len(paths) == 0 {
		writeError(w, http.StatusBadRequest, "paths is required")
		return
	}
	retention := s.getTrashRetentionDays(r.Context())
	ip := s.clientIP(r)
	deleted := make([]string, 0, len(paths))
	for _, raw := range paths {
		access, user, ok := s.resolveShare(w, r, raw)
		if !ok {
			return
		}
		if access.EffectivePerm != shares.PermEditor {
			writeError(w, http.StatusForbidden, "access denied")
			return
		}
		if access.SubRelPath == access.Share.TargetRelPath {
			writeError(w, http.StatusForbidden, "cannot delete share root")
			return
		}
		item, _, err := s.storage.MoveToTrash(r.Context(), access.Share.OwnerID, access.SubRelPath, userIDOrEmpty(user), retention)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		s.logAudit(r.Context(), userIDOrEmpty(user), access.Share.ID, "share.delete", "ok", ip, item.OriginalRelPath, "trash "+item.ID)
		deleted = append(deleted, stripSharePrefix(access.Share.TargetRelPath, access.SubRelPath))
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (s *server) handlePublicShareUploadInit(w http.ResponseWriter, r *http.Request) {
	if !s.uploadRL.Reserve(auth.RateLimitIP(s.clientIP(r))) {
		writeError(w, http.StatusTooManyRequests, "too many upload requests")
		return
	}

	var body struct {
		DestRelPath    string `json:"dest_rel_path"`
		Filename       string `json:"filename"`
		TotalSize      int64  `json:"total_size"`
		ExpectedSHA256 string `json:"expected_sha256"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	access, user, ok := s.resolveShare(w, r, body.DestRelPath)
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	sh := access.Share
	if sh.TargetKind != "dir" {
		writeError(w, http.StatusForbidden, "cannot upload to a file share")
		return
	}
	owner, err := s.users.GetByID(r.Context(), sh.OwnerID)
	if err != nil {
		log.Printf("load share owner: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	sess, err := s.storage.InitUpload(r.Context(), storage.UploadInitRequest{
		OwnerID:             sh.OwnerID,
		ShareID:             sh.ID,
		DestRelPath:         access.SubRelPath,
		Filename:            body.Filename,
		TotalSize:           body.TotalSize,
		ChunkSize:           s.chunkSize(),
		ExpectedSHA256:      body.ExpectedSHA256,
		CreatedByUserID:     userIDOrEmpty(user),
		QuotaLimit:          owner.QuotaBytes,
		ShareMaxUploadBytes: sh.MaxUploadBytes,
		ShareMaxFileBytes:   sh.MaxFileSizeBytes,
	})
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, projectShareUpload(sh.TargetRelPath, sess))
}

func (s *server) handlePublicShareUploadGet(w http.ResponseWriter, r *http.Request) {
	access, _, ok := s.resolveShare(w, r, "")
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	sess, err := s.storage.GetUploadSession(r.Context(), r.PathValue("id"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if !isShareUploadInScope(sess, access.Share) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	writeJSON(w, http.StatusOK, projectShareUpload(access.Share.TargetRelPath, sess))
}

func (s *server) handlePublicShareUploadPutChunk(w http.ResponseWriter, r *http.Request) {
	access, _, ok := s.resolveShare(w, r, "")
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	id := r.PathValue("id")
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		writeError(w, http.StatusBadRequest, "invalid chunk index")
		return
	}
	sess, err := s.storage.GetUploadSession(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if !isShareUploadInScope(sess, access.Share) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	extendDeadlines(w, true, true)
	r.Body = http.MaxBytesReader(w, r.Body, sess.ChunkSize+1024)
	written, err := s.storage.WriteChunk(r.Context(), id, index, r.Body)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"index": index, "received": written})
}

func (s *server) handlePublicShareUploadComplete(w http.ResponseWriter, r *http.Request) {
	if !s.uploadRL.Reserve(auth.RateLimitIP(s.clientIP(r))) {
		writeError(w, http.StatusTooManyRequests, "too many upload requests")
		return
	}
	access, user, ok := s.resolveShare(w, r, "")
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	id := r.PathValue("id")
	sess, err := s.storage.GetUploadSession(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if !isShareUploadInScope(sess, access.Share) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	extendDeadlines(w, false, true)
	finalRel, size, err := s.storage.CompleteUpload(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), userIDOrEmpty(user), access.Share.ID, "share.upload", "ok", s.clientIP(r), finalRel, fmt.Sprintf("%d bytes", size))
	writeJSON(w, http.StatusOK, map[string]any{
		"path": stripSharePrefix(access.Share.TargetRelPath, finalRel),
		"size": size,
	})
}

func (s *server) handlePublicShareUploadAbort(w http.ResponseWriter, r *http.Request) {
	access, _, ok := s.resolveShare(w, r, "")
	if !ok {
		return
	}
	if access.EffectivePerm != shares.PermUploader && access.EffectivePerm != shares.PermEditor {
		writeError(w, http.StatusForbidden, "access denied")
		return
	}
	id := r.PathValue("id")
	sess, err := s.storage.GetUploadSession(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if !isShareUploadInScope(sess, access.Share) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err := s.storage.AbortUpload(r.Context(), id); err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func isShareUploadInScope(sess storage.UploadSession, sh shares.Share) bool {
	if sess.ShareID != sh.ID || sess.OwnerID != sh.OwnerID {
		return false
	}
	dest, err := storage.CleanRelPath(sess.DestRelPath)
	if err != nil {
		return false
	}
	if sh.TargetRelPath == "" {
		return true
	}
	return dest == sh.TargetRelPath || strings.HasPrefix(dest, sh.TargetRelPath+"/")
}

func projectShareUpload(shareRootRel string, sess storage.UploadSession) shareUploadSession {
	return shareUploadSession{
		ID:             sess.ID,
		DestRelPath:    stripSharePrefix(shareRootRel, sess.DestRelPath),
		Filename:       sess.Filename,
		TotalSize:      sess.TotalSize,
		ChunkSize:      sess.ChunkSize,
		TotalChunks:    sess.TotalChunks,
		ReceivedChunks: sess.ReceivedChunks,
		ExpiresAt:      sess.ExpiresAt,
	}
}

func readShareCookie(r *http.Request, token string) string {
	c, err := r.Cookie(shares.ShareCookieName(token))
	if err != nil {
		return ""
	}
	return c.Value
}

func targetBaseName(rel string) string {
	if rel == "" {
		return ""
	}
	return path.Base(rel)
}

func stripSharePrefix(shareRootRel, fullRel string) string {
	if shareRootRel == "" {
		return fullRel
	}
	if fullRel == shareRootRel {
		return ""
	}
	return strings.TrimPrefix(fullRel, shareRootRel+"/")
}

func isShareExpired(expiresAt *string) bool {
	if expiresAt == nil || *expiresAt == "" {
		return false
	}
	exp, err := time.Parse(time.RFC3339, *expiresAt)
	if err != nil {
		return true
	}
	return !time.Now().UTC().Before(exp)
}

func isContinuationRange(hdr string) bool {
	hdr = strings.TrimSpace(hdr)
	if hdr == "" {
		return false
	}
	if !strings.HasPrefix(strings.ToLower(hdr), "bytes=") {
		return false
	}
	spec := strings.TrimSpace(hdr[len("bytes="):])
	if spec == "" {
		return false
	}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		startStr, _, hasDash := strings.Cut(part, "-")
		if !hasDash {
			return false
		}
		startStr = strings.TrimSpace(startStr)
		// Suffix ranges ("bytes=-500") do not represent a continuation offset > 0.
		if startStr == "" {
			return false
		}
		start, err := strconv.ParseInt(startStr, 10, 64)
		if err != nil || start <= 0 {
			return false
		}
	}
	return true
}

func userIDOrEmpty(u *auth.User) string {
	if u == nil {
		return ""
	}
	return u.ID
}
