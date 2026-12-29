package api

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"satchel/internal/storage"
)

var errTargetIsDir = errors.New("target is a directory")

func (s *server) registerFileRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/files/list", s.handleFilesList)
	mux.HandleFunc("GET /api/files/search", s.handleFilesSearch)
	mux.HandleFunc("POST /api/files/mkdir", s.handleFilesMkdir)
	mux.HandleFunc("POST /api/files/rename", s.handleFilesRename)
	mux.HandleFunc("POST /api/files/move", s.handleFilesMove)
	mux.HandleFunc("POST /api/files/copy", s.handleFilesCopy)
	mux.HandleFunc("POST /api/files/delete", s.handleFilesDelete)
	mux.HandleFunc("GET /api/files/download", s.handleFilesDownload)
	mux.HandleFunc("POST /api/files/download-zip", s.handleFilesDownloadZip)
	mux.HandleFunc("GET /api/files/preview", s.handleFilesPreview)

	mux.HandleFunc("POST /api/uploads", s.handleUploadsInit)
	mux.HandleFunc("GET /api/uploads/{id}", s.handleUploadsGet)
	mux.HandleFunc("PUT /api/uploads/{id}/chunks/{index}", s.handleUploadsPutChunk)
	mux.HandleFunc("POST /api/uploads/{id}/complete", s.handleUploadsComplete)
	mux.HandleFunc("DELETE /api/uploads/{id}", s.handleUploadsAbort)

	mux.HandleFunc("GET /api/trash", s.handleTrashList)
	mux.HandleFunc("POST /api/trash/restore", s.handleTrashRestore)
	mux.HandleFunc("DELETE /api/trash/{id}", s.handleTrashDelete)
	mux.HandleFunc("POST /api/trash/empty", s.handleTrashEmpty)
}

func (s *server) handleFilesList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	cleanPath, err := storage.CleanRelPath(q.Get("path"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	entries, err := s.storage.List(r.Context(), u.ID, cleanPath, q.Get("sort"), q.Get("dir"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    cleanPath,
		"entries": entries,
	})
}

func (s *server) handleFilesSearch(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	entries, truncated, err := s.storage.Search(r.Context(), u.ID, q.Get("path"), q.Get("q"), 500, 5*time.Second)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries":   entries,
		"truncated": truncated,
	})
}

func (s *server) handleFilesMkdir(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		ParentPath string `json:"parent_path"`
		Name       string `json:"name"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	created, err := s.storage.Mkdir(r.Context(), u.ID, body.ParentPath, body.Name)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, "", "file.mkdir", "ok", s.clientIP(r), created, "")
	writeJSON(w, http.StatusCreated, map[string]string{"path": created})
}

func (s *server) handleFilesRename(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Path    string `json:"path"`
		NewName string `json:"new_name"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	oldRel, err := storage.CleanRelPath(body.Path)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	newRel, err := s.storage.Rename(r.Context(), u.ID, oldRel, body.NewName)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if oldRel != "" && newRel != oldRel {
		if err := s.shares.SyncPathsOnMove(r.Context(), u.ID, oldRel, newRel); err != nil {
			log.Printf("sync shares on rename (%s -> %s): %v", oldRel, newRel, err)
		}
	}
	s.logAudit(r.Context(), u.ID, "", "file.rename", "ok", s.clientIP(r), newRel, "from "+oldRel)
	writeJSON(w, http.StatusOK, map[string]string{"path": newRel})
}

func (s *server) handleFilesMove(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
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

	type moveResult struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	results := make([]moveResult, 0, len(paths))
	ip := s.clientIP(r)
	for _, raw := range paths {
		oldRel, err := storage.CleanRelPath(raw)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		newRel, err := s.storage.Move(r.Context(), u.ID, oldRel, body.DestDir)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		if oldRel != "" && newRel != oldRel {
			if err := s.shares.SyncPathsOnMove(r.Context(), u.ID, oldRel, newRel); err != nil {
				log.Printf("sync shares on move (%s -> %s): %v", oldRel, newRel, err)
			}
		}
		s.logAudit(r.Context(), u.ID, "", "file.move", "ok", ip, newRel, "from "+oldRel)
		results = append(results, moveResult{From: oldRel, To: newRel})
	}
	writeJSON(w, http.StatusOK, map[string]any{"moved": results})
}

func (s *server) handleFilesCopy(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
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

	effQuota := s.effectiveQuota(r.Context(), u)
	if effQuota == 0 {
		writeStorageErr(w, storage.ErrReadOnlyQuota)
		return
	}
	if effQuota > 0 {
		incoming, err := s.calcPathsSize(u.ID, paths)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		var reserved int64
		nowStr := time.Now().UTC().Format(time.RFC3339)
		if err := s.db.SQL().QueryRowContext(
			r.Context(),
			`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE owner_id = ? AND expires_at > ?`,
			u.ID, nowStr,
		).Scan(&reserved); err != nil {
			log.Printf("sum reserved uploads: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
		if u.UsedBytes > effQuota || reserved > effQuota-u.UsedBytes || incoming > effQuota-u.UsedBytes-reserved {
			writeStorageErr(w, storage.ErrQuotaExceeded)
			return
		}
	}

	type copyResult struct {
		From string `json:"from"`
		To   string `json:"to"`
		Size int64  `json:"size"`
	}
	results := make([]copyResult, 0, len(paths))
	var totalAdded int64
	ip := s.clientIP(r)
	for _, raw := range paths {
		dstRel, added, err := s.storage.Copy(r.Context(), u.ID, raw, body.DestDir)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		if added > 0 {
			if err := s.users.UpdateUsedBytesDelta(r.Context(), u.ID, added); err != nil {
				log.Printf("update used_bytes after copy: %v", err)
			}
		}
		totalAdded += added
		s.logAudit(r.Context(), u.ID, "", "file.copy", "ok", ip, dstRel, "from "+raw)
		results = append(results, copyResult{From: raw, To: dstRel, Size: added})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"copied":      results,
		"bytes_added": totalAdded,
	})
}

func (s *server) handleFilesDelete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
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
	deleted := make([]storage.TrashItem, 0, len(paths))
	ip := s.clientIP(r)
	for _, raw := range paths {
		item, sizeBytes, err := s.storage.MoveToTrash(r.Context(), u.ID, raw, u.ID, retention)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		if sizeBytes > 0 {
			if err := s.users.UpdateUsedBytesDelta(r.Context(), u.ID, -sizeBytes); err != nil {
				log.Printf("decrement used_bytes after delete: %v", err)
			}
		}
		s.logAudit(r.Context(), u.ID, "", "file.delete", "ok", ip, item.OriginalRelPath, "trash "+item.ID)
		deleted = append(deleted, item)
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (s *server) handleFilesDownload(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	if rawPaths := q.Get("paths"); rawPaths != "" {
		parts := splitCommaPaths(rawPaths)
		s.serveUserZip(w, r, u.ID, parts, "satchel-download.zip")
		return
	}
	rel, err := storage.CleanRelPath(q.Get("path"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if rel == "" {
		s.serveUserZip(w, r, u.ID, []string{""}, "satchel-download.zip")
		return
	}
	s.serveUserFileDownload(w, r, u.ID, rel, "")
}

func (s *server) handleFilesDownloadZip(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Paths []string `json:"paths"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "paths is required")
		return
	}
	s.serveUserZip(w, r, u.ID, body.Paths, "satchel-download.zip")
}

func (s *server) serveUserZip(w http.ResponseWriter, r *http.Request, ownerID string, rawPaths []string, zipName string) {
	cleanPaths := make([]string, 0, len(rawPaths))
	for _, raw := range rawPaths {
		rel, err := storage.CleanRelPath(raw)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		if _, err := s.storage.Stat(r.Context(), ownerID, rel); err != nil {
			writeStorageErr(w, err)
			return
		}
		cleanPaths = append(cleanPaths, rel)
	}
	extendDeadlines(w, false, true)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": zipName}))
	if err := s.storage.StreamZip(r.Context(), ownerID, cleanPaths, w); err != nil {
		log.Printf("stream zip error: %v", err)
	}
}

func (s *server) serveUserFileDownload(w http.ResponseWriter, r *http.Request, ownerID, rel, displayName string) {
	root, _, err := s.storage.OpenUserRoot(ownerID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	f, info, err := openRegularNoSymlink(root, rel)
	if errors.Is(err, errTargetIsDir) {
		root.Close()
		name := displayName
		if name == "" {
			name = path.Base(rel)
		}
		s.serveUserZip(w, r, ownerID, []string{rel}, name+".zip")
		return
	}
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer f.Close()

	name := displayName
	if name == "" {
		name = path.Base(rel)
	}
	extendDeadlines(w, false, true)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func (s *server) handleFilesPreview(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rel, err := storage.CleanRelPath(r.URL.Query().Get("path"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if rel == "" {
		writeError(w, http.StatusBadRequest, "cannot preview a directory")
		return
	}
	s.servePreview(w, r, u.ID, rel, path.Base(rel))
}

func (s *server) servePreview(w http.ResponseWriter, r *http.Request, ownerID, rel, displayName string) {
	root, _, err := s.storage.OpenUserRoot(ownerID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	f, info, err := openRegularNoSymlink(root, rel)
	if errors.Is(err, errTargetIsDir) {
		writeError(w, http.StatusBadRequest, "cannot preview a directory")
		return
	}
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer f.Close()

	var head [512]byte
	n, readErr := f.Read(head[:])
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		log.Printf("read preview header: %v", readErr)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		log.Printf("seek preview file: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	if displayName == "" {
		displayName = path.Base(rel)
	}
	extendDeadlines(w, false, true)

	if r.URL.Query().Get("as") == "text" {
		if storage.IsTextPreviewable(displayName) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("Content-Disposition", "inline")
		} else {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": displayName}))
		}
		http.ServeContent(w, r, displayName, info.ModTime(), f)
		return
	}

	preview := storage.ClassifyPreview(displayName, head[:n])
	switch {
	case preview.ForceAttachment:
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": displayName}))
	case preview.IsValidPDF:
		// Allow same-origin <iframe> rendering only for validated %PDF- responses.
		w.Header().Set("Content-Security-Policy", pdfCSP)
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": displayName}))
	default:
		w.Header().Set("Content-Type", preview.ContentType)
		w.Header().Set("Content-Disposition", "inline")
	}
	http.ServeContent(w, r, displayName, info.ModTime(), f)
}

func (s *server) handleUploadsInit(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	ip := s.clientIP(r)
	if !s.uploadRL.Allow(ip) {
		writeError(w, http.StatusTooManyRequests, "too many upload requests")
		return
	}
	s.uploadRL.RecordFailure(ip)

	var body struct {
		DestRelPath    string `json:"dest_rel_path"`
		Filename       string `json:"filename"`
		TotalSize      int64  `json:"total_size"`
		ChunkSize      int64  `json:"chunk_size"`
		ExpectedSHA256 string `json:"expected_sha256"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	chunkSize := body.ChunkSize
	if chunkSize <= 0 {
		chunkSize = s.chunkSize()
	}

	sess, err := s.storage.InitUpload(r.Context(), storage.UploadInitRequest{
		OwnerID:         u.ID,
		DestRelPath:     body.DestRelPath,
		Filename:        body.Filename,
		TotalSize:       body.TotalSize,
		ChunkSize:       chunkSize,
		ExpectedSHA256:  body.ExpectedSHA256,
		CreatedByUserID: u.ID,
		QuotaLimit:      u.QuotaBytes,
	})
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, sess)
}

func (s *server) handleUploadsGet(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	sess, err := s.storage.GetUploadSession(r.Context(), r.PathValue("id"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if sess.OwnerID != u.ID || sess.ShareID != "" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (s *server) handleUploadsPutChunk(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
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
	if sess.OwnerID != u.ID || sess.ShareID != "" {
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

func (s *server) handleUploadsComplete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	sess, err := s.storage.GetUploadSession(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if sess.OwnerID != u.ID || sess.ShareID != "" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	extendDeadlines(w, false, true)
	finalRel, size, err := s.storage.CompleteUpload(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, "", "file.upload", "ok", s.clientIP(r), finalRel, fmt.Sprintf("%d bytes", size))
	writeJSON(w, http.StatusOK, map[string]any{"path": finalRel, "size": size})
}

func (s *server) handleUploadsAbort(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	sess, err := s.storage.GetUploadSession(r.Context(), id)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if sess.OwnerID != u.ID || sess.ShareID != "" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err := s.storage.AbortUpload(r.Context(), id); err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleTrashList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	items, err := s.storage.ListTrash(r.Context(), u.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *server) handleTrashRestore(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	restoredRel, sizeBytes, err := s.storage.RestoreTrash(r.Context(), u.ID, body.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if sizeBytes > 0 {
		if err := s.users.UpdateUsedBytesDelta(r.Context(), u.ID, sizeBytes); err != nil {
			log.Printf("increment used_bytes after restore: %v", err)
		}
	}
	s.logAudit(r.Context(), u.ID, "", "trash.restore", "ok", s.clientIP(r), restoredRel, body.ID)
	writeJSON(w, http.StatusOK, map[string]any{"path": restoredRel, "size": sizeBytes})
}

func (s *server) handleTrashDelete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if err := s.storage.DeleteTrashPermanent(r.Context(), u.ID, id); err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, "", "trash.delete", "ok", s.clientIP(r), "", id)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleTrashEmpty(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	removed, err := s.storage.EmptyTrash(r.Context(), u.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	s.logAudit(r.Context(), u.ID, "", "trash.empty", "ok", s.clientIP(r), "", fmt.Sprintf("%d items", removed))
	writeJSON(w, http.StatusOK, map[string]int{"removed": removed})
}

func (s *server) calcPathsSize(ownerID string, rawPaths []string) (int64, error) {
	root, _, err := s.storage.OpenUserRoot(ownerID)
	if err != nil {
		return 0, err
	}
	defer root.Close()

	var total int64
	for _, raw := range rawPaths {
		rel, err := storage.CleanRelPath(raw)
		if err != nil {
			return 0, err
		}
		if rel == "" {
			return 0, fmt.Errorf("%w: cannot copy root directory", storage.ErrInvalidPath)
		}
		info, err := lstatNoSymlinkRoot(root, rel)
		if err != nil {
			return 0, err
		}
		if info.IsDir() {
			n, err := treeSizeRoot(root, rel)
			if err != nil {
				return 0, err
			}
			total += n
		} else if info.Mode().IsRegular() {
			total += info.Size()
		}
	}
	return total, nil
}

func lstatNoSymlinkRoot(root *os.Root, rel string) (fs.FileInfo, error) {
	if rel != "" {
		parent := path.Dir(rel)
		if parent != "." && parent != "/" {
			cur := ""
			for _, seg := range strings.Split(parent, "/") {
				if cur == "" {
					cur = seg
				} else {
					cur = cur + "/" + seg
				}
				info, err := root.Lstat(filepath.FromSlash(cur))
				if err != nil {
					if errors.Is(err, fs.ErrNotExist) {
						return nil, storage.ErrNotFound
					}
					return nil, err
				}
				if info.Mode()&os.ModeSymlink != 0 {
					return nil, fmt.Errorf("%w: symlink in path", storage.ErrInvalidPath)
				}
				if !info.IsDir() {
					return nil, fmt.Errorf("%w: parent is not a directory", storage.ErrInvalidPath)
				}
			}
		}
	}
	target := "."
	if rel != "" {
		target = filepath.FromSlash(rel)
	}
	info, err := root.Lstat(target)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, storage.ErrNotFound
		}
		return nil, err
	}
	if rel != "" && info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: symlinks are not allowed", storage.ErrInvalidPath)
	}
	return info, nil
}

func openRegularNoSymlink(root *os.Root, rel string) (*os.File, fs.FileInfo, error) {
	linfo, err := lstatNoSymlinkRoot(root, rel)
	if err != nil {
		return nil, nil, err
	}
	if linfo.IsDir() {
		return nil, nil, errTargetIsDir
	}
	if !linfo.Mode().IsRegular() {
		return nil, nil, fmt.Errorf("%w: not a regular file", storage.ErrInvalidPath)
	}
	f, err := root.Open(filepath.FromSlash(rel))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, storage.ErrNotFound
		}
		return nil, nil, err
	}
	finfo, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	if !finfo.Mode().IsRegular() || !os.SameFile(linfo, finfo) {
		_ = f.Close()
		return nil, nil, fmt.Errorf("%w: file changed while opening", storage.ErrInvalidPath)
	}
	return f, finfo, nil
}

func treeSizeRoot(root *os.Root, startRel string) (int64, error) {
	var total int64
	stack := []string{startRel}
	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		target := "."
		if cur != "" {
			target = filepath.FromSlash(cur)
		}
		d, err := root.Open(target)
		if err != nil {
			return 0, err
		}
		entries, readErr := d.ReadDir(-1)
		_ = d.Close()
		if readErr != nil {
			return 0, readErr
		}
		for _, entry := range entries {
			mode := entry.Type()
			if mode&os.ModeSymlink != 0 {
				continue
			}
			child := entry.Name()
			if cur != "" {
				child = cur + "/" + entry.Name()
			}
			if mode.IsDir() {
				stack = append(stack, child)
			} else if mode.IsRegular() {
				info, err := entry.Info()
				if err != nil {
					return 0, err
				}
				total += info.Size()
			}
		}
	}
	return total, nil
}

func collectPaths(list []string, single string) []string {
	if len(list) > 0 {
		return list
	}
	if single != "" {
		return []string{single}
	}
	return nil
}

func splitCommaPaths(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
