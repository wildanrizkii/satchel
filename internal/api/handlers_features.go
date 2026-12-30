package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"satchel/internal/storage"
)

const (
	thumbMaxEdge       = 240
	thumbMaxSourceSize = 25 * 1024 * 1024
	thumbMaxDimension  = 8000
	recentMaxPerUser   = 50
	maxHashFileSize    = 2 * 1024 * 1024 * 1024
	maxHashCacheItems  = 1024
)

var (
	hashCacheMu sync.Mutex
	hashCache   = make(map[string]string)
)

func (s *server) registerFeatureRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/files/thumb", s.handleFilesThumb)
	mux.HandleFunc("GET /api/files/hash", s.handleFilesHash)
	mux.HandleFunc("GET /api/files/starred", s.handleFilesStarredList)
	mux.HandleFunc("POST /api/files/star", s.handleFilesStarSet)
	mux.HandleFunc("GET /api/files/recent", s.handleFilesRecentList)
	mux.HandleFunc("GET /api/storage/summary", s.handleStorageSummary)
}

type storageCategorySummary struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Bytes int64  `json:"bytes"`
	Count int    `json:"count"`
}

type storageLargestFile struct {
	storage.FileEntry
	Category string `json:"category"`
}

func classifyStorageCategory(name string) string {
	ext := strings.ToLower(path.Ext(name))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg", ".ico":
		return "images"
	case ".mp4", ".webm", ".mov", ".m4v", ".ogv", ".mkv", ".avi":
		return "videos"
	case ".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus":
		return "audio"
	case ".pdf", ".txt", ".md", ".doc", ".docx", ".odt", ".xls", ".xlsx", ".ods", ".csv", ".ppt", ".pptx", ".odp", ".rtf":
		return "documents"
	case ".zip", ".tar", ".gz", ".tgz", ".7z", ".rar", ".bz2", ".xz":
		return "archives"
	case ".js", ".mjs", ".ts", ".tsx", ".jsx", ".go", ".py", ".rs", ".json", ".yaml", ".yml", ".toml", ".html", ".htm", ".xml", ".css", ".sql", ".sh", ".env", ".ini", ".conf":
		return "code"
	default:
		return "other"
	}
}

func (s *server) handleStorageSummary(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}

	root, _, err := s.storage.OpenUserRoot(u.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	extendDeadlines(w, false, true)
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	order := []struct {
		key   string
		label string
	}{
		{"images", "Photos"},
		{"videos", "Videos"},
		{"audio", "Audio"},
		{"documents", "Documents"},
		{"archives", "Archives"},
		{"code", "Code"},
		{"other", "Other"},
	}
	catMap := make(map[string]*storageCategorySummary, len(order))
	for _, o := range order {
		catMap[o.key] = &storageCategorySummary{Key: o.key, Label: o.label}
	}

	var totalBytes int64
	var totalFiles int
	var totalFolders int
	var largest []storageLargestFile
	truncated := false

	var walk func(dirRel string) error
	walk = func(dirRel string) error {
		if ctx.Err() != nil {
			truncated = true
			return nil
		}
		target := "."
		if dirRel != "" {
			target = dirRel
		}
		f, err := root.Open(target)
		if err != nil {
			return nil
		}
		entries, err := f.ReadDir(-1)
		_ = f.Close()
		if err != nil {
			return nil
		}
		for _, de := range entries {
			if ctx.Err() != nil {
				truncated = true
				return nil
			}
			mode := de.Type()
			if mode&os.ModeSymlink != 0 {
				continue
			}
			childRel := de.Name()
			if dirRel != "" {
				childRel = dirRel + "/" + de.Name()
			}
			if mode.IsDir() {
				totalFolders++
				if err := walk(childRel); err != nil {
					return err
				}
				continue
			}
			if !mode.IsRegular() {
				continue
			}
			info, err := de.Info()
			if err != nil {
				continue
			}
			sz := info.Size()
			cat := classifyStorageCategory(de.Name())
			catMap[cat].Bytes += sz
			catMap[cat].Count++
			totalBytes += sz
			totalFiles++

			largest = append(largest, storageLargestFile{
				FileEntry: storage.FileEntry{
					Name:    de.Name(),
					RelPath: childRel,
					Kind:    "file",
					Size:    sz,
					ModTime: info.ModTime().UTC().Format(time.RFC3339),
				},
				Category: cat,
			})
		}
		return nil
	}
	_ = walk("")

	sort.Slice(largest, func(i, j int) bool {
		if largest[i].Size != largest[j].Size {
			return largest[i].Size > largest[j].Size
		}
		return largest[i].RelPath < largest[j].RelPath
	})
	if len(largest) > 20 {
		largest = largest[:20]
	}

	var trashBytes int64
	var trashCount int
	_ = s.db.SQL().QueryRowContext(
		r.Context(),
		`SELECT COALESCE(SUM(size_bytes), 0), COUNT(*) FROM trash_items WHERE owner_id = ?`,
		u.ID,
	).Scan(&trashBytes, &trashCount)

	categories := make([]storageCategorySummary, 0, len(order))
	for _, o := range order {
		categories = append(categories, *catMap[o.key])
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"total_bytes":   totalBytes,
		"used_bytes":    u.UsedBytes,
		"quota_bytes":   s.effectiveQuota(r.Context(), u),
		"total_files":   totalFiles,
		"total_folders": totalFolders,
		"trash_bytes":   trashBytes,
		"trash_count":   trashCount,
		"categories":    categories,
		"largest_files": largest,
		"truncated":     truncated,
	})
}

func (s *server) handleFilesHash(w http.ResponseWriter, r *http.Request) {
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
		writeError(w, http.StatusBadRequest, "cannot hash a directory")
		return
	}

	root, _, err := s.storage.OpenUserRoot(u.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	f, info, err := openRegularNoSymlink(root, rel)
	if errors.Is(err, errTargetIsDir) {
		writeError(w, http.StatusBadRequest, "cannot hash a directory")
		return
	}
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer f.Close()

	if info.Size() > maxHashFileSize {
		writeError(w, http.StatusRequestEntityTooLarge, "file too large to hash")
		return
	}

	cacheKey := fmt.Sprintf("%s:%s:%d:%d", u.ID, rel, info.Size(), info.ModTime().UnixNano())
	hashCacheMu.Lock()
	cached, found := hashCache[cacheKey]
	hashCacheMu.Unlock()
	if found {
		writeJSON(w, http.StatusOK, map[string]any{"path": rel, "sha256": cached, "size": info.Size()})
		return
	}

	extendDeadlines(w, false, true)
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		log.Printf("hash file %s: %v", rel, err)
		writeError(w, http.StatusInternalServerError, "failed to compute file hash")
		return
	}
	digest := hex.EncodeToString(h.Sum(nil))

	hashCacheMu.Lock()
	if len(hashCache) >= maxHashCacheItems {
		hashCache = make(map[string]string)
	}
	hashCache[cacheKey] = digest
	hashCacheMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{"path": rel, "sha256": digest, "size": info.Size()})
}

func isThumbSupportedExt(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".gif":
		return true
	default:
		return false
	}
}

func (s *server) handleFilesThumb(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rel, err := storage.CleanRelPath(r.URL.Query().Get("path"))
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	if rel == "" || !isThumbSupportedExt(rel) {
		writeError(w, http.StatusUnsupportedMediaType, "thumbnail not supported for this file type")
		return
	}

	root, _, err := s.storage.OpenUserRoot(u.ID)
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer root.Close()

	f, info, err := openRegularNoSymlink(root, rel)
	if errors.Is(err, errTargetIsDir) {
		writeError(w, http.StatusBadRequest, "cannot thumbnail a directory")
		return
	}
	if err != nil {
		writeStorageErr(w, err)
		return
	}
	defer f.Close()

	if info.Size() <= 0 || info.Size() > thumbMaxSourceSize {
		writeError(w, http.StatusRequestEntityTooLarge, "image too large for thumbnail")
		return
	}

	keySum := sha256.Sum256([]byte(fmt.Sprintf("%s:%d:%d", rel, info.Size(), info.ModTime().UnixNano())))
	thumbDir := filepath.Join(s.cfg.DataDir, "thumbs", u.ID)
	thumbPath := filepath.Join(thumbDir, hex.EncodeToString(keySum[:])+".jpg")

	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")

	if data, err := os.ReadFile(thumbPath); err == nil && len(data) > 0 {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
		return
	}

	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > thumbMaxDimension || cfg.Height > thumbMaxDimension {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported image dimensions or format")
		return
	}
	if _, err := f.Seek(0, 0); err != nil {
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	if !acquireSem(r.Context(), s.thumbSem) {
		return
	}
	defer releaseSem(s.thumbSem)

	src, _, err := image.Decode(f)
	if err != nil {
		writeError(w, http.StatusUnsupportedMediaType, "could not decode image")
		return
	}

	dst := resizeImageFit(src, thumbMaxEdge)
	if err := os.MkdirAll(thumbDir, 0o750); err != nil {
		log.Printf("create thumb dir: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	tmpPath := thumbPath + ".tmp"
	out, err := os.Create(tmpPath)
	if err != nil {
		log.Printf("create thumb tmp: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if err := jpeg.Encode(out, dst, &jpeg.Options{Quality: 78}); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpPath)
		log.Printf("encode thumb jpeg: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmpPath)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	_ = os.Rename(tmpPath, thumbPath)

	http.ServeFile(w, r, thumbPath)
}

func resizeImageFit(src image.Image, maxEdge int) image.Image {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	if sw <= 0 || sh <= 0 {
		return src
	}
	dw, dh := sw, sh
	if sw > maxEdge || sh > maxEdge {
		if sw >= sh {
			dw = maxEdge
			dh = max(1, (sh*maxEdge)/sw)
		} else {
			dh = maxEdge
			dw = max(1, (sw*maxEdge)/sh)
		}
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	bg := color.RGBA{R: 255, G: 255, B: 255, A: 255}
	for y := 0; y < dh; y++ {
		sy := b.Min.Y + (y*sh)/dh
		for x := 0; x < dw; x++ {
			sx := b.Min.X + (x*sw)/dw
			r, g, bl, a := src.At(sx, sy).RGBA()
			if a == 0xffff {
				dst.SetRGBA(x, y, color.RGBA{R: uint8(r >> 8), G: uint8(g >> 8), B: uint8(bl >> 8), A: 255})
			} else {
				alpha := float64(a) / 65535.0
				rr := uint8(float64(r>>8)*alpha + float64(bg.R)*(1-alpha))
				gg := uint8(float64(g>>8)*alpha + float64(bg.G)*(1-alpha))
				bb := uint8(float64(bl>>8)*alpha + float64(bg.B)*(1-alpha))
				dst.SetRGBA(x, y, color.RGBA{R: rr, G: gg, B: bb, A: 255})
			}
		}
	}
	return dst
}

func (s *server) recordRecentFile(ctx context.Context, userID, relPath, kind string) {
	clean, err := storage.CleanRelPath(relPath)
	if err != nil || clean == "" || userID == "" {
		return
	}
	if kind != "file" && kind != "dir" {
		kind = "file"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO recent_files (user_id, rel_path, kind, last_opened_at)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(user_id, rel_path) DO UPDATE SET last_opened_at = excluded.last_opened_at, kind = excluded.kind`,
		userID, clean, kind, now,
	)
	_, _ = s.db.SQL().ExecContext(
		ctx,
		`DELETE FROM recent_files
		 WHERE user_id = ? AND rel_path NOT IN (
		   SELECT rel_path FROM recent_files WHERE user_id = ? ORDER BY last_opened_at DESC LIMIT ?
		 )`,
		userID, userID, recentMaxPerUser,
	)
}

func (s *server) handleFilesStarSet(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Path    string `json:"path"`
		Starred bool   `json:"starred"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	clean, err := storage.CleanRelPath(body.Path)
	if err != nil || clean == "" {
		writeError(w, http.StatusBadRequest, "invalid path")
		return
	}
	if body.Starred {
		entry, err := s.storage.Stat(r.Context(), u.ID, clean)
		if err != nil {
			writeStorageErr(w, err)
			return
		}
		now := time.Now().UTC().Format(time.RFC3339)
		if _, err := s.db.SQL().ExecContext(
			r.Context(),
			`INSERT INTO favorites (user_id, rel_path, kind, created_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(user_id, rel_path) DO UPDATE SET kind = excluded.kind`,
			u.ID, clean, entry.Kind, now,
		); err != nil {
			log.Printf("upsert favorite: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
	} else {
		if _, err := s.db.SQL().ExecContext(
			r.Context(),
			`DELETE FROM favorites WHERE user_id = ? AND rel_path = ?`,
			u.ID, clean,
		); err != nil {
			log.Printf("delete favorite: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": clean, "starred": body.Starred})
}

func (s *server) handleFilesStarredList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT rel_path FROM favorites WHERE user_id = ? ORDER BY created_at DESC`,
		u.ID,
	)
	if err != nil {
		log.Printf("list favorites: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	var paths []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err == nil {
			paths = append(paths, p)
		}
	}
	_ = rows.Close()

	entries := make([]storage.FileEntry, 0, len(paths))
	for _, p := range paths {
		entry, err := s.storage.Stat(r.Context(), u.ID, p)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				_, _ = s.db.SQL().ExecContext(r.Context(), `DELETE FROM favorites WHERE user_id = ? AND rel_path = ?`, u.ID, p)
			}
			continue
		}
		entries = append(entries, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *server) handleFilesRecentList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT rel_path, last_opened_at FROM recent_files WHERE user_id = ? ORDER BY last_opened_at DESC LIMIT ?`,
		u.ID, recentMaxPerUser,
	)
	if err != nil {
		log.Printf("list recent files: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	type recentRow struct {
		path string
		at   string
	}
	var list []recentRow
	for rows.Next() {
		var row recentRow
		if err := rows.Scan(&row.path, &row.at); err == nil {
			list = append(list, row)
		}
	}
	_ = rows.Close()

	type recentEntry struct {
		storage.FileEntry
		LastOpenedAt string `json:"last_opened_at"`
	}
	entries := make([]recentEntry, 0, len(list))
	for _, item := range list {
		entry, err := s.storage.Stat(r.Context(), u.ID, item.path)
		if err != nil {
			if errors.Is(err, storage.ErrNotFound) {
				_, _ = s.db.SQL().ExecContext(r.Context(), `DELETE FROM recent_files WHERE user_id = ? AND rel_path = ?`, u.ID, item.path)
			}
			continue
		}
		entries = append(entries, recentEntry{
			FileEntry:    entry,
			LastOpenedAt: item.at,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}
