package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"log"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"satchel/internal/storage"
)

func (s *server) registerWorkspaceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/photos", s.handlePhotosList)
	mux.HandleFunc("POST /api/photos/albums", s.handlePhotoAlbumCreate)
	mux.HandleFunc("DELETE /api/photos/albums/{id}", s.handlePhotoAlbumDelete)
	mux.HandleFunc("POST /api/photos/albums/{id}/items", s.handlePhotoAlbumAddItem)
	mux.HandleFunc("DELETE /api/photos/albums/{id}/items", s.handlePhotoAlbumRemoveItem)

	mux.HandleFunc("GET /api/files/comments", s.handleFileCommentsList)
	mux.HandleFunc("POST /api/files/comments", s.handleFileCommentsCreate)
	mux.HandleFunc("DELETE /api/files/comments/{id}", s.handleFileCommentsDelete)

	mux.HandleFunc("GET /api/notifications", s.handleNotificationsList)
	mux.HandleFunc("POST /api/notifications/read", s.handleNotificationsRead)

	mux.HandleFunc("GET /api/workspace/members", s.handleWorkspaceMembersList)
	mux.HandleFunc("POST /api/workspace/invites", s.handleWorkspaceInviteCreate)
	mux.HandleFunc("DELETE /api/workspace/invites/{id}", s.handleWorkspaceInviteDelete)

	mux.HandleFunc("GET /api/auth/preferences", s.handlePreferencesGet)
	mux.HandleFunc("PUT /api/auth/preferences", s.handlePreferencesPut)
}

func newRandomID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + "_" + hex.EncodeToString(b[:])
}

func (s *server) recordNotification(ctx context.Context, userID, actorName, kind, message, targetPath, targetName string) {
	if userID == "" || message == "" {
		return
	}
	if actorName == "" {
		actorName = "satchel"
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO notifications (id, user_id, actor_name, kind, message, target_path, target_name, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		newRandomID("ntf"), userID, actorName, kind, message, targetPath, targetName, now,
	)
	if err != nil {
		log.Printf("record notification (%s): %v", kind, err)
	}
}

func isPhotoExt(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp":
		return true
	default:
		return false
	}
}

type photoEntry struct {
	Name     string   `json:"name"`
	RelPath  string   `json:"rel_path"`
	Size     int64    `json:"size"`
	ModTime  string   `json:"mod_time"`
	MimeType string   `json:"mime_type"`
	Width    int      `json:"width"`
	Height   int      `json:"height"`
	Starred  bool     `json:"starred"`
	AlbumIDs []string `json:"album_ids"`
}

type photoAlbum struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Count     int    `json:"count"`
	CreatedAt string `json:"created_at"`
}

func (s *server) handlePhotosList(w http.ResponseWriter, r *http.Request) {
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

	// Load starred set
	starredMap := make(map[string]bool)
	if rows, err := s.db.SQL().QueryContext(r.Context(), `SELECT rel_path FROM favorites WHERE user_id = ?`, u.ID); err == nil {
		for rows.Next() {
			var p string
			if rows.Scan(&p) == nil {
				starredMap[p] = true
			}
		}
		_ = rows.Close()
	}

	// Load albums & item memberships
	albums := make([]photoAlbum, 0)
	albumCounts := make(map[string]int)
	if rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT id, name, created_at FROM photo_albums WHERE user_id = ? ORDER BY name COLLATE NOCASE ASC`,
		u.ID,
	); err == nil {
		for rows.Next() {
			var a photoAlbum
			if rows.Scan(&a.ID, &a.Name, &a.CreatedAt) == nil {
				albums = append(albums, a)
			}
		}
		_ = rows.Close()
	}

	photoAlbumsMap := make(map[string][]string)
	if rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT i.album_id, i.rel_path
		 FROM photo_album_items i
		 JOIN photo_albums a ON a.id = i.album_id
		 WHERE a.user_id = ?`,
		u.ID,
	); err == nil {
		for rows.Next() {
			var aid, rp string
			if rows.Scan(&aid, &rp) == nil {
				photoAlbumsMap[rp] = append(photoAlbumsMap[rp], aid)
			}
		}
		_ = rows.Close()
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	photos := make([]photoEntry, 0)
	var totalBytes int64

	var walk func(dirRel string)
	walk = func(dirRel string) {
		if ctx.Err() != nil {
			return
		}
		target := "."
		if dirRel != "" {
			target = dirRel
		}
		d, err := root.Open(target)
		if err != nil {
			return
		}
		entries, err := d.ReadDir(-1)
		_ = d.Close()
		if err != nil {
			return
		}
		for _, de := range entries {
			if ctx.Err() != nil {
				return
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
				walk(childRel)
				continue
			}
			if !mode.IsRegular() || !isPhotoExt(de.Name()) {
				continue
			}
			info, err := de.Info()
			if err != nil {
				continue
			}

			var wpx, hpx int
			if f, err := root.Open(childRel); err == nil {
				if cfg, _, err := image.DecodeConfig(f); err == nil {
					wpx = cfg.Width
					hpx = cfg.Height
				}
				_ = f.Close()
			}

			aids := photoAlbumsMap[childRel]
			if aids == nil {
				aids = []string{}
			}
			for _, aid := range aids {
				albumCounts[aid]++
			}
			totalBytes += info.Size()
			photos = append(photos, photoEntry{
				Name:     de.Name(),
				RelPath:  childRel,
				Size:     info.Size(),
				ModTime:  info.ModTime().UTC().Format(time.RFC3339),
				MimeType: "image/" + strings.TrimPrefix(strings.ToLower(path.Ext(de.Name())), "."),
				Width:    wpx,
				Height:   hpx,
				Starred:  starredMap[childRel],
				AlbumIDs: aids,
			})
		}
	}
	walk("")

	sort.Slice(photos, func(i, j int) bool {
		if photos[i].ModTime != photos[j].ModTime {
			return photos[i].ModTime > photos[j].ModTime
		}
		return photos[i].RelPath < photos[j].RelPath
	})

	for i := range albums {
		albums[i].Count = albumCounts[albums[i].ID]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"photos":      photos,
		"albums":      albums,
		"total_count": len(photos),
		"total_bytes": totalBytes,
	})
}

func (s *server) handlePhotoAlbumCreate(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len(name) > 64 {
		writeError(w, http.StatusBadRequest, "album name must be between 1 and 64 characters")
		return
	}
	id := newRandomID("alb")
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`INSERT INTO photo_albums (id, user_id, name, created_at) VALUES (?, ?, ?, ?)`,
		id, u.ID, name, now,
	); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			writeError(w, http.StatusConflict, "an album with this name already exists")
			return
		}
		log.Printf("create photo album: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusCreated, photoAlbum{
		ID:        id,
		Name:      name,
		Count:     0,
		CreatedAt: now,
	})
}

func (s *server) handlePhotoAlbumDelete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	res, err := s.db.SQL().ExecContext(
		r.Context(),
		`DELETE FROM photo_albums WHERE id = ? AND user_id = ?`,
		id, u.ID,
	)
	if err != nil {
		log.Printf("delete photo album: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, http.StatusNotFound, "album not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handlePhotoAlbumAddItem(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	albumID := r.PathValue("id")
	var exists int
	if err := s.db.SQL().QueryRowContext(
		r.Context(),
		`SELECT 1 FROM photo_albums WHERE id = ? AND user_id = ?`,
		albumID, u.ID,
	).Scan(&exists); err != nil {
		writeError(w, http.StatusNotFound, "album not found")
		return
	}
	var body struct {
		RelPath string `json:"rel_path"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	clean, err := storage.CleanRelPath(body.RelPath)
	if err != nil || clean == "" {
		writeError(w, http.StatusBadRequest, "invalid file path")
		return
	}
	if _, err := s.storage.Stat(r.Context(), u.ID, clean); err != nil {
		writeStorageErr(w, err)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`INSERT OR IGNORE INTO photo_album_items (album_id, rel_path, added_at) VALUES (?, ?, ?)`,
		albumID, clean, now,
	); err != nil {
		log.Printf("add photo album item: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handlePhotoAlbumRemoveItem(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	albumID := r.PathValue("id")
	clean, err := storage.CleanRelPath(r.URL.Query().Get("path"))
	if err != nil || clean == "" {
		writeError(w, http.StatusBadRequest, "invalid file path")
		return
	}
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`DELETE FROM photo_album_items
		 WHERE album_id = ? AND rel_path = ?
		   AND album_id IN (SELECT id FROM photo_albums WHERE user_id = ?)`,
		albumID, clean, u.ID,
	); err != nil {
		log.Printf("remove photo album item: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type fileComment struct {
	ID             string `json:"id"`
	TargetRelPath  string `json:"target_rel_path"`
	AuthorUserID   string `json:"author_user_id"`
	AuthorUsername string `json:"author_username"`
	AuthorName     string `json:"author_name"`
	Body           string `json:"body"`
	CreatedAt      string `json:"created_at"`
}

func (s *server) handleFileCommentsList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	clean, err := storage.CleanRelPath(r.URL.Query().Get("path"))
	if err != nil || clean == "" {
		writeError(w, http.StatusBadRequest, "invalid file path")
		return
	}
	rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT c.id, c.target_rel_path, c.author_user_id, u.username, u.display_name, c.body, c.created_at
		 FROM file_comments c
		 JOIN users u ON u.id = c.author_user_id
		 WHERE c.owner_id = ? AND c.target_rel_path = ?
		 ORDER BY c.created_at ASC`,
		u.ID, clean,
	)
	if err != nil {
		log.Printf("list file comments: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	defer rows.Close()

	comments := make([]fileComment, 0)
	for rows.Next() {
		var c fileComment
		if err := rows.Scan(&c.ID, &c.TargetRelPath, &c.AuthorUserID, &c.AuthorUsername, &c.AuthorName, &c.Body, &c.CreatedAt); err == nil {
			if c.AuthorName == "" {
				c.AuthorName = c.AuthorUsername
			}
			comments = append(comments, c)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"comments": comments})
}

func (s *server) handleFileCommentsCreate(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Path string `json:"path"`
		Body string `json:"body"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	clean, err := storage.CleanRelPath(body.Path)
	if err != nil || clean == "" {
		writeError(w, http.StatusBadRequest, "invalid file path")
		return
	}
	text := strings.TrimSpace(body.Body)
	if text == "" || len(text) > 2000 {
		writeError(w, http.StatusBadRequest, "comment must be between 1 and 2000 characters")
		return
	}
	if _, err := s.storage.Stat(r.Context(), u.ID, clean); err != nil {
		writeStorageErr(w, err)
		return
	}

	id := newRandomID("cmt")
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`INSERT INTO file_comments (id, owner_id, target_rel_path, author_user_id, body, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		id, u.ID, clean, u.ID, text, now,
	); err != nil {
		log.Printf("create file comment: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	authorName := u.DisplayName
	if authorName == "" {
		authorName = u.Username
	}
	fileName := path.Base(clean)
	snippet := text
	if len(snippet) > 90 {
		snippet = snippet[:90] + "..."
	}
	s.recordNotification(
		r.Context(),
		u.ID,
		authorName,
		"comment",
		fmt.Sprintf("commented on %s: \"%s\"", fileName, snippet),
		clean,
		fileName,
	)

	writeJSON(w, http.StatusCreated, fileComment{
		ID:             id,
		TargetRelPath:  clean,
		AuthorUserID:   u.ID,
		AuthorUsername: u.Username,
		AuthorName:     authorName,
		Body:           text,
		CreatedAt:      now,
	})
}

func (s *server) handleFileCommentsDelete(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	res, err := s.db.SQL().ExecContext(
		r.Context(),
		`DELETE FROM file_comments WHERE id = ? AND (author_user_id = ? OR owner_id = ?)`,
		id, u.ID, u.ID,
	)
	if err != nil {
		log.Printf("delete file comment: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, http.StatusNotFound, "comment not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type notificationItem struct {
	ID         string  `json:"id"`
	ActorName  string  `json:"actor_name"`
	Kind       string  `json:"kind"`
	Message    string  `json:"message"`
	TargetPath string  `json:"target_path"`
	TargetName string  `json:"target_name"`
	ReadAt     *string `json:"read_at"`
	CreatedAt  string  `json:"created_at"`
}

func (s *server) handleNotificationsList(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT id, actor_name, kind, message, target_path, target_name, read_at, created_at
		 FROM notifications
		 WHERE user_id = ?
		 ORDER BY created_at DESC
		 LIMIT 100`,
		u.ID,
	)
	if err != nil {
		log.Printf("list notifications: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	defer rows.Close()

	list := make([]notificationItem, 0)
	unread := 0
	for rows.Next() {
		var n notificationItem
		var readAt sql.NullString
		if err := rows.Scan(&n.ID, &n.ActorName, &n.Kind, &n.Message, &n.TargetPath, &n.TargetName, &readAt, &n.CreatedAt); err == nil {
			if readAt.Valid {
				val := readAt.String
				n.ReadAt = &val
			} else {
				unread++
			}
			list = append(list, n)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"notifications": list,
		"unread_count":  unread,
	})
}

func (s *server) handleNotificationsRead(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		ID  string `json:"id"`
		All bool   `json:"all"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if body.All {
		if _, err := s.db.SQL().ExecContext(
			r.Context(),
			`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`,
			now, u.ID,
		); err != nil {
			log.Printf("mark all notifications read: %v", err)
			writeError(w, http.StatusInternalServerError, "internal server error")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if strings.TrimSpace(body.ID) == "" {
		writeError(w, http.StatusBadRequest, "id or all=true is required")
		return
	}
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?`,
		now, body.ID, u.ID,
	); err != nil {
		log.Printf("mark notification read: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type workspaceMember struct {
	ID          string  `json:"id"`
	Username    string  `json:"username"`
	DisplayName string  `json:"display_name"`
	Email       *string `json:"email"`
	Role        string  `json:"role"`
}

type workspaceInvite struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	Note      string `json:"note"`
	Status    string `json:"status"`
	CreatedAt string `json:"created_at"`
}

func (s *server) ensureWorkspaceInviteToken(ctx context.Context) string {
	token := s.getSettingString(ctx, "workspace_invite_token", "")
	if token != "" {
		return token
	}
	var b [16]byte
	_, _ = rand.Read(b[:])
	token = hex.EncodeToString(b[:])
	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.SQL().ExecContext(
		ctx,
		`INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('workspace_invite_token', ?, ?)`,
		token, now,
	)
	return s.getSettingString(ctx, "workspace_invite_token", token)
}

func (s *server) handleWorkspaceMembersList(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r); !ok {
		return
	}

	users, err := s.users.ListAll(r.Context())
	if err != nil {
		log.Printf("list workspace members: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	members := make([]workspaceMember, 0, len(users))
	for _, u := range users {
		if u.Disabled {
			continue
		}
		members = append(members, workspaceMember{
			ID:          u.ID,
			Username:    u.Username,
			DisplayName: u.DisplayName,
			Email:       u.Email,
			Role:        u.Role,
		})
	}

	rows, err := s.db.SQL().QueryContext(
		r.Context(),
		`SELECT id, email, role, note, status, created_at
		 FROM workspace_invites
		 WHERE status = 'pending'
		 ORDER BY created_at DESC`,
	)
	if err != nil {
		log.Printf("list workspace invites: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	defer rows.Close()

	invites := make([]workspaceInvite, 0)
	for rows.Next() {
		var inv workspaceInvite
		if rows.Scan(&inv.ID, &inv.Email, &inv.Role, &inv.Note, &inv.Status, &inv.CreatedAt) == nil {
			invites = append(invites, inv)
		}
	}

	token := s.ensureWorkspaceInviteToken(r.Context())
	base := strings.TrimRight(s.cfg.BaseURL, "/")
	if base == "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		if r.Host != "" {
			base = scheme + "://" + r.Host
		}
	}
	inviteLink := base + "/invite/" + token

	writeJSON(w, http.StatusOK, map[string]any{
		"members":     members,
		"invites":     invites,
		"invite_link": inviteLink,
	})
}

func (s *server) handleWorkspaceInviteCreate(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Email string `json:"email"`
		Role  string `json:"role"`
		Note  string `json:"note"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	if email == "" || len(email) > 254 || strings.ContainsAny(email, " \t\r\n") || !strings.Contains(email, "@") {
		writeError(w, http.StatusBadRequest, "please enter a valid email address")
		return
	}
	parts := strings.Split(email, "@")
	if len(parts) != 2 || parts[0] == "" || !strings.Contains(parts[1], ".") {
		writeError(w, http.StatusBadRequest, "please enter a valid email address")
		return
	}
	role := strings.ToLower(strings.TrimSpace(body.Role))
	if role == "" {
		role = "editor"
	}
	if role != "admin" && role != "editor" && role != "viewer" {
		writeError(w, http.StatusBadRequest, "role must be admin, editor, or viewer")
		return
	}
	note := strings.TrimSpace(body.Note)
	if len(note) > 300 {
		note = note[:300]
	}

	var existing int
	if err := s.db.SQL().QueryRowContext(
		r.Context(),
		`SELECT 1 FROM workspace_invites WHERE lower(email) = ? AND status = 'pending' LIMIT 1`,
		email,
	).Scan(&existing); err == nil {
		writeError(w, http.StatusConflict, "a pending invite already exists for this email")
		return
	}

	id := newRandomID("inv")
	token := newRandomID("tok")
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`INSERT INTO workspace_invites (id, inviter_user_id, email, role, note, token, status, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
		id, u.ID, email, role, note, token, now,
	); err != nil {
		log.Printf("create workspace invite: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}

	actorName := u.DisplayName
	if actorName == "" {
		actorName = u.Username
	}
	s.recordNotification(
		r.Context(),
		u.ID,
		actorName,
		"invite",
		fmt.Sprintf("invited %s as %s", email, role),
		"",
		email,
	)

	writeJSON(w, http.StatusCreated, workspaceInvite{
		ID:        id,
		Email:     email,
		Role:      role,
		Note:      note,
		Status:    "pending",
		CreatedAt: now,
	})
}

func (s *server) handleWorkspaceInviteDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	res, err := s.db.SQL().ExecContext(
		r.Context(),
		`UPDATE workspace_invites SET status = 'revoked' WHERE id = ? AND status = 'pending'`,
		id,
	)
	if err != nil {
		log.Printf("revoke workspace invite: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, http.StatusNotFound, "pending invite not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

type userPreferences struct {
	WorkspaceName       string `json:"workspace_name"`
	JobRole             string `json:"job_role"`
	Language            string `json:"language"`
	Timezone            string `json:"timezone"`
	AutoSync            bool   `json:"auto_sync"`
	ShowFileExtensions  bool   `json:"show_file_extensions"`
	ShowSuggestedFiles  bool   `json:"show_suggested_files"`
	NotifyComments      bool   `json:"notify_comments"`
	NotifyShares        bool   `json:"notify_shares"`
	NotifyStorageAlerts bool   `json:"notify_storage_alerts"`
}

func defaultUserPreferences() userPreferences {
	return userPreferences{
		WorkspaceName:       "Satchel",
		JobRole:             "",
		Language:            "English (US)",
		Timezone:            "UTC",
		AutoSync:            true,
		ShowFileExtensions:  true,
		ShowSuggestedFiles:  true,
		NotifyComments:      true,
		NotifyShares:        true,
		NotifyStorageAlerts: true,
	}
}

func (s *server) handlePreferencesGet(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	pref := defaultUserPreferences()
	var autoSync, showExt, showSugg, nComments, nShares, nStorage int
	err := s.db.SQL().QueryRowContext(
		r.Context(),
		`SELECT workspace_name, job_role, language, timezone,
		        auto_sync, show_file_extensions, show_suggested_files,
		        notify_comments, notify_shares, notify_storage_alerts
		 FROM user_preferences WHERE user_id = ?`,
		u.ID,
	).Scan(
		&pref.WorkspaceName, &pref.JobRole, &pref.Language, &pref.Timezone,
		&autoSync, &showExt, &showSugg, &nComments, &nShares, &nStorage,
	)
	if err == nil {
		pref.AutoSync = autoSync != 0
		pref.ShowFileExtensions = showExt != 0
		pref.ShowSuggestedFiles = showSugg != 0
		pref.NotifyComments = nComments != 0
		pref.NotifyShares = nShares != 0
		pref.NotifyStorageAlerts = nStorage != 0
	}
	writeJSON(w, http.StatusOK, pref)
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func (s *server) handlePreferencesPut(w http.ResponseWriter, r *http.Request) {
	u, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var body userPreferences
	if !decodeJSON(w, r, &body) {
		return
	}
	body.WorkspaceName = strings.TrimSpace(body.WorkspaceName)
	if body.WorkspaceName == "" {
		body.WorkspaceName = "Satchel"
	}
	if len(body.WorkspaceName) > 80 {
		body.WorkspaceName = body.WorkspaceName[:80]
	}
	body.JobRole = strings.TrimSpace(body.JobRole)
	if len(body.JobRole) > 80 {
		body.JobRole = body.JobRole[:80]
	}
	if strings.TrimSpace(body.Language) == "" {
		body.Language = "English (US)"
	}
	if strings.TrimSpace(body.Timezone) == "" {
		body.Timezone = "UTC"
	}

	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.SQL().ExecContext(
		r.Context(),
		`INSERT INTO user_preferences (
			user_id, workspace_name, job_role, language, timezone,
			auto_sync, show_file_extensions, show_suggested_files,
			notify_comments, notify_shares, notify_storage_alerts, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET
			workspace_name = excluded.workspace_name,
			job_role = excluded.job_role,
			language = excluded.language,
			timezone = excluded.timezone,
			auto_sync = excluded.auto_sync,
			show_file_extensions = excluded.show_file_extensions,
			show_suggested_files = excluded.show_suggested_files,
			notify_comments = excluded.notify_comments,
			notify_shares = excluded.notify_shares,
			notify_storage_alerts = excluded.notify_storage_alerts,
			updated_at = excluded.updated_at`,
		u.ID, body.WorkspaceName, body.JobRole, body.Language, body.Timezone,
		boolToInt(body.AutoSync), boolToInt(body.ShowFileExtensions), boolToInt(body.ShowSuggestedFiles),
		boolToInt(body.NotifyComments), boolToInt(body.NotifyShares), boolToInt(body.NotifyStorageAlerts),
		now,
	); err != nil {
		log.Printf("save user preferences: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
		return
	}
	writeJSON(w, http.StatusOK, body)
}
