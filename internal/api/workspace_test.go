package api_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"testing"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 37, G: 99, B: 235, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestWorkspacePhotosAndAlbums(t *testing.T) {
	env := newTestEnv(t, nil)
	user := env.createUser("alice", "Alice Doe", "user", "password123", nil)
	env.writeUserFile(user.ID, "Campaigns/hero.png", makeTestPNG(t, 120, 80))
	env.writeUserFile(user.ID, "Docs/readme.txt", []byte("hello"))
	cookies := env.login("alice", "password123")

	rec := env.doJSON(http.MethodGet, "http://satchel.local/api/photos", nil, cookies, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/photos: want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var listResp struct {
		Photos []struct {
			RelPath  string   `json:"rel_path"`
			Width    int      `json:"width"`
			Height   int      `json:"height"`
			AlbumIDs []string `json:"album_ids"`
		} `json:"photos"`
		Albums []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"albums"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode photos: %v", err)
	}
	if len(listResp.Photos) != 1 || listResp.Photos[0].RelPath != "Campaigns/hero.png" {
		t.Fatalf("unexpected photos: %+v", listResp.Photos)
	}
	if listResp.Photos[0].Width != 120 || listResp.Photos[0].Height != 80 {
		t.Fatalf("expected 120x80 dimensions, got %dx%d", listResp.Photos[0].Width, listResp.Photos[0].Height)
	}

	// Create album
	albumRec := env.doJSON(http.MethodPost, "http://satchel.local/api/photos/albums", map[string]string{
		"name": "Campaigns",
	}, cookies, nil)
	if albumRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/photos/albums: want 201, got %d %s", albumRec.Code, albumRec.Body.String())
	}
	var album struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(albumRec.Body.Bytes(), &album); err != nil {
		t.Fatalf("decode album: %v", err)
	}

	// Add photo to album
	addRec := env.doJSON(http.MethodPost, "http://satchel.local/api/photos/albums/"+album.ID+"/items", map[string]string{
		"rel_path": "Campaigns/hero.png",
	}, cookies, nil)
	if addRec.Code != http.StatusOK {
		t.Fatalf("add photo to album: want 200, got %d %s", addRec.Code, addRec.Body.String())
	}

	// Verify membership in GET /api/photos
	rec2 := env.doJSON(http.MethodGet, "http://satchel.local/api/photos", nil, cookies, nil)
	if err := json.Unmarshal(rec2.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode photos 2: %v", err)
	}
	if len(listResp.Albums) != 1 || len(listResp.Photos[0].AlbumIDs) != 1 || listResp.Photos[0].AlbumIDs[0] != album.ID {
		t.Fatalf("expected album membership, got albums=%+v photos=%+v", listResp.Albums, listResp.Photos)
	}

	// Delete album
	delRec := env.doJSON(http.MethodDelete, "http://satchel.local/api/photos/albums/"+album.ID, nil, cookies, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE album: want 200, got %d %s", delRec.Code, delRec.Body.String())
	}
}

func TestWorkspaceCommentsAndNotifications(t *testing.T) {
	env := newTestEnv(t, nil)
	user := env.createUser("martin", "Martin Mickael", "admin", "password123", nil)
	env.writeUserFile(user.ID, "Design/spec.pdf", []byte("%PDF-1.4 test"))
	cookies := env.login("martin", "password123")

	// Post comment
	postRec := env.doJSON(http.MethodPost, "http://satchel.local/api/files/comments", map[string]string{
		"path": "Design/spec.pdf",
		"body": "Lighting and contrast look clean.",
	}, cookies, nil)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("POST comment: want 201, got %d %s", postRec.Code, postRec.Body.String())
	}
	var created struct {
		ID         string `json:"id"`
		Body       string `json:"body"`
		AuthorName string `json:"author_name"`
	}
	if err := json.Unmarshal(postRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode comment: %v", err)
	}
	if created.Body != "Lighting and contrast look clean." || created.AuthorName != "Martin Mickael" {
		t.Fatalf("unexpected created comment: %+v", created)
	}

	// List comments
	listRec := env.doJSON(http.MethodGet, "http://satchel.local/api/files/comments?path=Design/spec.pdf", nil, cookies, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET comments: want 200, got %d %s", listRec.Code, listRec.Body.String())
	}
	var commentsResp struct {
		Comments []struct {
			ID string `json:"id"`
		} `json:"comments"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &commentsResp); err != nil {
		t.Fatalf("decode comments list: %v", err)
	}
	if len(commentsResp.Comments) != 1 || commentsResp.Comments[0].ID != created.ID {
		t.Fatalf("expected 1 comment, got %+v", commentsResp.Comments)
	}

	// Notifications should include the comment event as unread
	notifRec := env.doJSON(http.MethodGet, "http://satchel.local/api/notifications", nil, cookies, nil)
	if notifRec.Code != http.StatusOK {
		t.Fatalf("GET notifications: want 200, got %d %s", notifRec.Code, notifRec.Body.String())
	}
	var notifResp struct {
		UnreadCount   int `json:"unread_count"`
		Notifications []struct {
			ID     string  `json:"id"`
			Kind   string  `json:"kind"`
			ReadAt *string `json:"read_at"`
		} `json:"notifications"`
	}
	if err := json.Unmarshal(notifRec.Body.Bytes(), &notifResp); err != nil {
		t.Fatalf("decode notifications: %v", err)
	}
	if notifResp.UnreadCount < 1 || len(notifResp.Notifications) < 1 {
		t.Fatalf("expected unread notification, got %+v", notifResp)
	}

	// Mark all as read
	readRec := env.doJSON(http.MethodPost, "http://satchel.local/api/notifications/read", map[string]any{
		"all": true,
	}, cookies, nil)
	if readRec.Code != http.StatusOK {
		t.Fatalf("POST notifications/read: want 200, got %d %s", readRec.Code, readRec.Body.String())
	}
	notifRec2 := env.doJSON(http.MethodGet, "http://satchel.local/api/notifications", nil, cookies, nil)
	if err := json.Unmarshal(notifRec2.Body.Bytes(), &notifResp); err != nil {
		t.Fatalf("decode notifications 2: %v", err)
	}
	if notifResp.UnreadCount != 0 {
		t.Fatalf("expected 0 unread after mark all, got %d", notifResp.UnreadCount)
	}

	// Delete comment
	delRec := env.doJSON(http.MethodDelete, "http://satchel.local/api/files/comments/"+created.ID, nil, cookies, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE comment: want 200, got %d %s", delRec.Code, delRec.Body.String())
	}
}

func TestWorkspaceInvitesAndPreferences(t *testing.T) {
	env := newTestEnv(t, nil)
	env.createUser("martin", "Martin Mickael", "admin", "password123", nil)
	cookies := env.login("martin", "password123")

	// Invite member
	invRec := env.doJSON(http.MethodPost, "http://satchel.local/api/workspace/invites", map[string]string{
		"email": "alex.rivera@studio.co",
		"role":  "editor",
		"note":  "Welcome to Satchel",
	}, cookies, nil)
	if invRec.Code != http.StatusCreated {
		t.Fatalf("POST invite: want 201, got %d %s", invRec.Code, invRec.Body.String())
	}
	var inv struct {
		ID     string `json:"id"`
		Email  string `json:"email"`
		Role   string `json:"role"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(invRec.Body.Bytes(), &inv); err != nil {
		t.Fatalf("decode invite: %v", err)
	}
	if inv.Email != "alex.rivera@studio.co" || inv.Role != "editor" || inv.Status != "pending" {
		t.Fatalf("unexpected invite: %+v", inv)
	}

	// List members + invites + invite link
	memRec := env.doJSON(http.MethodGet, "http://satchel.local/api/workspace/members", nil, cookies, nil)
	if memRec.Code != http.StatusOK {
		t.Fatalf("GET workspace members: want 200, got %d %s", memRec.Code, memRec.Body.String())
	}
	var memResp struct {
		InviteLink string `json:"invite_link"`
		Members    []struct {
			Username string `json:"username"`
		} `json:"members"`
		Invites []struct {
			ID string `json:"id"`
		} `json:"invites"`
	}
	if err := json.Unmarshal(memRec.Body.Bytes(), &memResp); err != nil {
		t.Fatalf("decode workspace members: %v", err)
	}
	if memResp.InviteLink == "" || len(memResp.Members) != 1 || len(memResp.Invites) != 1 {
		t.Fatalf("unexpected workspace members payload: %+v", memResp)
	}

	// Revoke invite
	revRec := env.doJSON(http.MethodDelete, "http://satchel.local/api/workspace/invites/"+inv.ID, nil, cookies, nil)
	if revRec.Code != http.StatusOK {
		t.Fatalf("DELETE invite: want 200, got %d %s", revRec.Code, revRec.Body.String())
	}

	// Preferences GET defaults + PUT update
	prefRec := env.doJSON(http.MethodGet, "http://satchel.local/api/auth/preferences", nil, cookies, nil)
	if prefRec.Code != http.StatusOK {
		t.Fatalf("GET preferences: want 200, got %d %s", prefRec.Code, prefRec.Body.String())
	}
	putRec := env.doJSON(http.MethodPut, "http://satchel.local/api/auth/preferences", map[string]any{
		"workspace_name":       "Satchel",
		"job_role":             "Lead Product Designer",
		"language":             "English (US)",
		"timezone":             "UTC-08:00",
		"auto_sync":            false,
		"show_file_extensions": true,
		"show_suggested_files": false,
		"notify_comments":      true,
		"notify_shares":        false,
		"notify_storage_alerts": true,
	}, cookies, nil)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT preferences: want 200, got %d %s", putRec.Code, putRec.Body.String())
	}
	var pref struct {
		JobRole            string `json:"job_role"`
		AutoSync           bool   `json:"auto_sync"`
		ShowSuggestedFiles bool   `json:"show_suggested_files"`
		NotifyShares       bool   `json:"notify_shares"`
	}
	if err := json.Unmarshal(putRec.Body.Bytes(), &pref); err != nil {
		t.Fatalf("decode pref: %v", err)
	}
	if pref.JobRole != "Lead Product Designer" || pref.AutoSync || pref.ShowSuggestedFiles || pref.NotifyShares {
		t.Fatalf("unexpected saved preferences: %+v", pref)
	}
}
