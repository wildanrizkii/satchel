package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"syscall"
	"testing"
	"time"

	"satchel/internal/db"
)

func newTestManager(t *testing.T) (*Manager, *db.DB, string, string) {
	t.Helper()
	dataDir := t.TempDir()
	database, err := db.Open(dataDir)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	userID := "user-1"
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := database.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES (?, ?, ?, 'user', 'argon2id', 'aa', 'bb', NULL, 0, 0, ?, ?)`,
		userID, "alice", "Alice", now, now,
	); err != nil {
		t.Fatalf("insert user: %v", err)
	}
	if _, err := database.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES (?, ?, ?, 'user', 'argon2id', 'cc', 'dd', NULL, 0, 0, ?, ?)`,
		"user-2", "bob", "Bob", now, now,
	); err != nil {
		t.Fatalf("insert second user: %v", err)
	}

	return NewManager(database, dataDir), database, dataDir, userID
}

func writeUserFile(t *testing.T, m *Manager, ownerID, relPath string, data []byte) {
	t.Helper()
	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	_ = root.Close()
	full := filepath.Join(userDir, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatalf("mkdir parent: %v", err)
	}
	if err := os.WriteFile(full, data, 0o640); err != nil {
		t.Fatalf("write file %s: %v", relPath, err)
	}
}

func readUserFile(t *testing.T, m *Manager, ownerID, relPath string) []byte {
	t.Helper()
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	defer root.Close()
	f, err := root.Open(filepath.FromSlash(relPath))
	if err != nil {
		t.Fatalf("open %s: %v", relPath, err)
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		t.Fatalf("read %s: %v", relPath, err)
	}
	return data
}

func TestCleanRelPathRejectsTraversal(t *testing.T) {
	rejected := []string{
		"../secret",
		"a/../../b",
		`..\etc`,
		`a\..\b`,
		"\x00",
		"docs/a\x00b.txt",
		"C:/Windows",
		"c:secret",
		"./C:/Windows",
		"./c:secret",
		"a/C:/b",
		"notes.txt:stream",
		"/etc/passwd",
		"/",
		"..",
		"docs/..",
		"docs/\nfile.txt",
	}
	for _, input := range rejected {
		got, err := CleanRelPath(input)
		if !errors.Is(err, ErrInvalidPath) {
			t.Errorf("CleanRelPath(%q) = (%q, %v), want ErrInvalidPath", input, got, err)
		}
	}

	accepted := map[string]string{
		"":                "",
		".":               "",
		"docs":            "docs",
		"docs/":           "docs",
		"docs//sub/a.txt": "docs/sub/a.txt",
		"./docs/a.txt":    "docs/a.txt",
		"a/.../file.txt":  "a/.../file.txt",
	}
	for input, want := range accepted {
		got, err := CleanRelPath(input)
		if err != nil || got != want {
			t.Errorf("CleanRelPath(%q) = (%q, %v), want (%q, nil)", input, got, err, want)
		}
	}

	for _, badName := range []string{"", ".", "..", "a/b", `a\b`, "a\x00b", "a\tb", "notes.txt:stream", "C:"} {
		if err := ValidateEntryName(badName); !errors.Is(err, ErrInvalidPath) {
			t.Errorf("ValidateEntryName(%q) = %v, want ErrInvalidPath", badName, err)
		}
	}
	if err := ValidateEntryName("notes (1).txt"); err != nil {
		t.Errorf("ValidateEntryName valid name returned %v", err)
	}
}

func TestOpenUserRootBlocksSymlinkEscape(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	outside := filepath.Join(dataDir, "secret.txt")
	if err := os.WriteFile(outside, []byte("top-secret"), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	defer root.Close()

	linkPath := filepath.Join(userDir, "escape.txt")
	if err := os.Symlink(outside, linkPath); err != nil {
		if runtime.GOOS == "windows" && (errors.Is(err, syscall.EPERM) || strings.Contains(strings.ToLower(err.Error()), "privilege")) {
			t.Skipf("symlinks require extra privilege on Windows: %v", err)
		}
		t.Fatalf("create symlink: %v", err)
	}

	if _, err := root.Open("escape.txt"); err == nil {
		t.Fatal("expected os.Root.Open to block symlink escape")
	}
	if _, err := m.Stat(ctx, ownerID, "escape.txt"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("Stat symlink = %v, want ErrInvalidPath", err)
	}
	entries, err := m.List(ctx, ownerID, "", "name", "asc")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected symlink to be excluded from List, got %+v", entries)
	}
	var buf bytes.Buffer
	if err := m.StreamZip(ctx, ownerID, []string{"escape.txt"}, &buf); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("StreamZip symlink = %v, want ErrInvalidPath", err)
	}
	if _, _, err := m.MoveToTrash(ctx, ownerID, "escape.txt", ownerID, 30); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("MoveToTrash symlink = %v, want ErrInvalidPath", err)
	}
}

func TestMoveRejectsIntoSelfOrDescendant(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	if _, err := m.Mkdir(ctx, ownerID, "", "docs"); err != nil {
		t.Fatalf("Mkdir docs: %v", err)
	}
	if _, err := m.Mkdir(ctx, ownerID, "docs", "sub"); err != nil {
		t.Fatalf("Mkdir docs/sub: %v", err)
	}

	if _, err := m.Move(ctx, ownerID, "docs", "docs"); !errors.Is(err, ErrMoveIntoSelf) {
		t.Fatalf("Move docs -> docs = %v, want ErrMoveIntoSelf", err)
	}
	if _, err := m.Move(ctx, ownerID, "docs", "docs/sub"); !errors.Is(err, ErrMoveIntoSelf) {
		t.Fatalf("Move docs -> docs/sub = %v, want ErrMoveIntoSelf", err)
	}
	if _, _, err := m.Copy(ctx, ownerID, "docs", "docs"); !errors.Is(err, ErrMoveIntoSelf) {
		t.Fatalf("Copy docs -> docs = %v, want ErrMoveIntoSelf", err)
	}
	if _, _, err := m.Copy(ctx, ownerID, "docs", "docs/sub"); !errors.Is(err, ErrMoveIntoSelf) {
		t.Fatalf("Copy docs -> docs/sub = %v, want ErrMoveIntoSelf", err)
	}

	// Verify case-variant self/descendant paths are caught on case-insensitive filesystems.
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	upperInfo, upperErr := root.Lstat("Docs")
	lowerInfo, lowerErr := root.Lstat("docs")
	_ = root.Close()
	if upperErr == nil && lowerErr == nil && os.SameFile(upperInfo, lowerInfo) {
		if _, err := m.Move(ctx, ownerID, "Docs", "docs"); !errors.Is(err, ErrMoveIntoSelf) {
			t.Fatalf("Move Docs -> docs = %v, want ErrMoveIntoSelf", err)
		}
		if _, err := m.Move(ctx, ownerID, "Docs", "docs/sub"); !errors.Is(err, ErrMoveIntoSelf) {
			t.Fatalf("Move Docs -> docs/sub = %v, want ErrMoveIntoSelf", err)
		}
		if _, _, err := m.Copy(ctx, ownerID, "Docs", "docs"); !errors.Is(err, ErrMoveIntoSelf) {
			t.Fatalf("Copy Docs -> docs = %v, want ErrMoveIntoSelf", err)
		}
		if _, _, err := m.Copy(ctx, ownerID, "Docs", "docs/sub"); !errors.Is(err, ErrMoveIntoSelf) {
			t.Fatalf("Copy Docs -> docs/sub = %v, want ErrMoveIntoSelf", err)
		}
	}
}

func TestRenameHardlinkReturnsConflict(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "orig.txt", []byte("data"))
	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	_ = root.Close()
	if err := os.Link(filepath.Join(userDir, "orig.txt"), filepath.Join(userDir, "link.txt")); err != nil {
		t.Skipf("hardlinks unavailable: %v", err)
	}
	if _, err := m.Rename(ctx, ownerID, "orig.txt", "link.txt"); !errors.Is(err, ErrConflict) {
		t.Fatalf("Rename onto hardlink = %v, want ErrConflict", err)
	}
}

func TestCopyTreeInRootDoesNotRemoveExistingWinnerOnConflict(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "src.txt", []byte("new"))
	writeUserFile(t, m, ownerID, "dst.txt", []byte("winner"))

	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	defer root.Close()

	srcInfo, err := root.Lstat("src.txt")
	if err != nil {
		t.Fatalf("Lstat src.txt: %v", err)
	}
	_, created, err := copyTreeInRoot(ctx, root, "src.txt", "dst.txt", srcInfo)
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("copyTreeInRoot conflict err = %v, want ErrConflict", err)
	}
	if created {
		t.Fatalf("copyTreeInRoot conflict returned created=true, want false")
	}
	if got := string(readUserFile(t, m, ownerID, "dst.txt")); got != "winner" {
		t.Fatalf("existing winner modified: %q", got)
	}
}

func TestRenameMoveCopyAndMkdir(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	docsRel, err := m.Mkdir(ctx, ownerID, "", "docs")
	if err != nil || docsRel != "docs" {
		t.Fatalf("Mkdir docs = (%q, %v)", docsRel, err)
	}
	if _, err := m.Mkdir(ctx, ownerID, "", "docs"); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate Mkdir = %v, want ErrConflict", err)
	}
	if _, err := m.Mkdir(ctx, ownerID, "", "archive"); err != nil {
		t.Fatalf("Mkdir archive: %v", err)
	}

	writeUserFile(t, m, ownerID, "docs/hello.txt", []byte("hello world"))

	renamed, err := m.Rename(ctx, ownerID, "docs/hello.txt", "notes.txt")
	if err != nil || renamed != "docs/notes.txt" {
		t.Fatalf("Rename = (%q, %v), want (docs/notes.txt, nil)", renamed, err)
	}
	if _, err := m.Rename(ctx, ownerID, "", "nope"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("Rename root = %v, want ErrInvalidPath", err)
	}

	writeUserFile(t, m, ownerID, "docs/other.txt", []byte("other"))
	if _, err := m.Rename(ctx, ownerID, "docs/other.txt", "notes.txt"); !errors.Is(err, ErrConflict) {
		t.Fatalf("Rename onto existing = %v, want ErrConflict", err)
	}

	copied, added, err := m.Copy(ctx, ownerID, "docs/notes.txt", "docs")
	if err != nil || copied != "docs/notes (1).txt" || added != int64(len("hello world")) {
		t.Fatalf("Copy collision = (%q, %d, %v)", copied, added, err)
	}
	if got := string(readUserFile(t, m, ownerID, copied)); got != "hello world" {
		t.Fatalf("copied content = %q, want %q", got, "hello world")
	}

	moved, err := m.Move(ctx, ownerID, "docs/notes (1).txt", "archive")
	if err != nil || moved != "archive/notes (1).txt" {
		t.Fatalf("Move = (%q, %v)", moved, err)
	}

	writeUserFile(t, m, ownerID, "archive/notes.txt", []byte("existing"))
	if _, err := m.Move(ctx, ownerID, "docs/notes.txt", "archive"); !errors.Is(err, ErrConflict) {
		t.Fatalf("Move onto existing = %v, want ErrConflict", err)
	}

	list, err := m.List(ctx, ownerID, "", "name", "asc")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 2 || list[0].Name != "archive" || list[0].Kind != "dir" || list[1].Name != "docs" {
		t.Fatalf("unexpected List result: %+v", list)
	}

	usage, err := m.CalcUserUsage(ownerID)
	if err != nil {
		t.Fatalf("CalcUserUsage: %v", err)
	}
	wantUsage := int64(len("hello world") + len("other") + len("hello world") + len("existing"))
	if usage != wantUsage {
		t.Fatalf("CalcUserUsage = %d, want %d", usage, wantUsage)
	}
}

func TestSearchBoundedByLimitAndTimeout(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	for i := 0; i < 12; i++ {
		rel := "items/Report-" + string(rune('a'+i)) + ".txt"
		writeUserFile(t, m, ownerID, rel, []byte("x"))
	}
	writeUserFile(t, m, ownerID, "items/other.txt", []byte("y"))

	results, truncated, err := m.Search(ctx, ownerID, "", "report", 5, 5*time.Second)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(results) != 5 || !truncated {
		t.Fatalf("Search = (%d results, truncated=%v), want (5, true)", len(results), truncated)
	}

	allResults, allTrunc, err := m.Search(ctx, ownerID, "items", "REPORT", 12, 5*time.Second)
	if err != nil {
		t.Fatalf("Search exact count: %v", err)
	}
	if len(allResults) != 12 || allTrunc {
		t.Fatalf("Search exact count = (%d, truncated=%v), want (12, false)", len(allResults), allTrunc)
	}

	expiredCtx, cancel := context.WithDeadline(ctx, time.Now().Add(-time.Second))
	defer cancel()
	_, timeoutTrunc, err := m.Search(expiredCtx, ownerID, "", "report", 50, 5*time.Second)
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Search expired ctx returned unexpected err: %v", err)
	}
	if !timeoutTrunc {
		t.Fatalf("expected truncated=true on expired deadline")
	}
}

func TestTrashMoveRestoreAndConflictSuffix(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "notes.txt", []byte("original"))

	item, sizeBytes, err := m.MoveToTrash(ctx, ownerID, "notes.txt", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash: %v", err)
	}
	if sizeBytes != int64(len("original")) || item.OriginalName != "notes.txt" || item.Kind != "file" {
		t.Fatalf("unexpected trash item: %+v (size=%d)", item, sizeBytes)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "trash", item.ID)); err != nil {
		t.Fatalf("expected trash blob on disk: %v", err)
	}
	if _, err := m.Stat(ctx, ownerID, "notes.txt"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected original file removed, got %v", err)
	}

	// Verify another user cannot delete or restore this trash item.
	if err := m.DeleteTrashPermanent(ctx, "user-2", item.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-user DeleteTrashPermanent = %v, want ErrNotFound", err)
	}

	writeUserFile(t, m, ownerID, "notes.txt", []byte("replacement"))

	restoredRel, restoredBytes, err := m.RestoreTrash(ctx, ownerID, item.ID)
	if err != nil {
		t.Fatalf("RestoreTrash: %v", err)
	}
	if restoredRel != "notes (1).txt" || restoredBytes != int64(len("original")) {
		t.Fatalf("RestoreTrash = (%q, %d), want (notes (1).txt, %d)", restoredRel, restoredBytes, len("original"))
	}
	if got := string(readUserFile(t, m, ownerID, "notes.txt")); got != "replacement" {
		t.Fatalf("replacement modified: %q", got)
	}
	if got := string(readUserFile(t, m, ownerID, "notes (1).txt")); got != "original" {
		t.Fatalf("restored content = %q, want original", got)
	}

	trashList, err := m.ListTrash(ctx, ownerID)
	if err != nil || len(trashList) != 0 {
		t.Fatalf("ListTrash after restore = (%+v, %v), want empty", trashList, err)
	}

	writeUserFile(t, m, ownerID, "folder/sub.txt", []byte("nested"))
	dirItem, dirSize, err := m.MoveToTrash(ctx, ownerID, "folder", ownerID, 30)
	if err != nil || dirItem.Kind != "dir" || dirSize != int64(len("nested")) {
		t.Fatalf("MoveToTrash dir = (%+v, %d, %v)", dirItem, dirSize, err)
	}
	n, err := m.EmptyTrash(ctx, ownerID)
	if err != nil || n != 1 {
		t.Fatalf("EmptyTrash = (%d, %v), want (1, nil)", n, err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "trash", dirItem.ID)); !os.IsNotExist(err) {
		t.Fatalf("expected dir trash blob deleted, err=%v", err)
	}
}

func TestTrashPurgeExpired(t *testing.T) {
	m, database, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "old.txt", []byte("old"))
	writeUserFile(t, m, ownerID, "keep.txt", []byte("keep"))

	oldItem, _, err := m.MoveToTrash(ctx, ownerID, "old.txt", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash old: %v", err)
	}
	keepItem, _, err := m.MoveToTrash(ctx, ownerID, "keep.txt", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash keep: %v", err)
	}

	past := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE trash_items SET purge_after = ? WHERE id = ?`, past, oldItem.ID); err != nil {
		t.Fatalf("backdate purge_after: %v", err)
	}

	purged, err := m.PurgeExpiredTrash(ctx)
	if err != nil || purged != 1 {
		t.Fatalf("PurgeExpiredTrash = (%d, %v), want (1, nil)", purged, err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "trash", oldItem.ID)); !os.IsNotExist(err) {
		t.Fatalf("expected expired blob deleted, err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "trash", keepItem.ID)); err != nil {
		t.Fatalf("expected unexpired blob kept, err=%v", err)
	}
	remaining, err := m.ListTrash(ctx, ownerID)
	if err != nil || len(remaining) != 1 || remaining[0].ID != keepItem.ID {
		t.Fatalf("remaining trash = (%+v, %v), want [%s]", remaining, err, keepItem.ID)
	}
}

func TestClassifyPreviewSecurity(t *testing.T) {
	active := []string{"page.html", "index.htm", "doc.xhtml", "icon.svg", "feed.xml", "app.js", "mod.mjs"}
	for _, name := range active {
		info := ClassifyPreview(name, []byte("<script>alert(1)</script>"))
		if !info.ForceAttachment || info.Kind != "download" || info.ContentType != "application/octet-stream" {
			t.Errorf("ClassifyPreview(%q) = %+v, want forced download", name, info)
		}
		if !IsTextPreviewable(name) {
			t.Errorf("IsTextPreviewable(%q) = false, want true", name)
		}
	}

	fakePDF := ClassifyPreview("evil.pdf", []byte("<html><body>xss</body></html>"))
	if fakePDF.Kind != "download" || fakePDF.IsValidPDF || !fakePDF.ForceAttachment {
		t.Errorf("ClassifyPreview(fake pdf) = %+v, want invalid download", fakePDF)
	}

	realPDF := ClassifyPreview("manual.pdf", []byte("%PDF-1.7\n"))
	if realPDF.Kind != "pdf" || !realPDF.IsValidPDF || realPDF.ForceAttachment || realPDF.ContentType != "application/pdf" {
		t.Errorf("ClassifyPreview(real pdf) = %+v, want valid pdf", realPDF)
	}

	img := ClassifyPreview("photo.png", []byte{0x89, 'P', 'N', 'G'})
	if img.Kind != "image" || img.ForceAttachment || IsTextPreviewable("photo.png") {
		t.Errorf("ClassifyPreview(png) = %+v, want image (not text previewable)", img)
	}

	if vid := ClassifyPreview("clip.mp4", nil); vid.Kind != "video" || vid.ForceAttachment {
		t.Errorf("ClassifyPreview(mp4) = %+v, want video", vid)
	}
	if aud := ClassifyPreview("song.mp3", nil); aud.Kind != "audio" || aud.ForceAttachment {
		t.Errorf("ClassifyPreview(mp3) = %+v, want audio", aud)
	}
	if txt := ClassifyPreview("readme.md", []byte("# hi")); txt.Kind != "text" || txt.ForceAttachment {
		t.Errorf("ClassifyPreview(md) = %+v, want text", txt)
	}
	if bin := ClassifyPreview("archive.bin", []byte{0, 1, 2}); bin.Kind != "download" || !bin.ForceAttachment || IsTextPreviewable("archive.bin") {
		t.Errorf("ClassifyPreview(bin) = %+v, want forced download", bin)
	}
}

func TestStreamZipIncludesNestedFiles(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "docs/a.txt", []byte("alpha"))
	writeUserFile(t, m, ownerID, "docs/nested/b.txt", []byte("beta"))
	writeUserFile(t, m, ownerID, "top.txt", []byte("gamma"))

	var buf bytes.Buffer
	if err := m.StreamZip(ctx, ownerID, []string{"docs", "top.txt"}, &buf); err != nil {
		t.Fatalf("StreamZip: %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}

	got := make(map[string]string, len(zr.File))
	for _, zf := range zr.File {
		rc, err := zf.Open()
		if err != nil {
			t.Fatalf("open zip entry %s: %v", zf.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read zip entry %s: %v", zf.Name, err)
		}
		got[zf.Name] = string(data)
	}

	want := map[string]string{
		"docs/a.txt":        "alpha",
		"docs/nested/b.txt": "beta",
		"top.txt":           "gamma",
	}
	var gotKeys, wantKeys []string
	for k := range got {
		gotKeys = append(gotKeys, k)
	}
	for k := range want {
		wantKeys = append(wantKeys, k)
	}
	sort.Strings(gotKeys)
	sort.Strings(wantKeys)

	if len(got) != len(want) {
		t.Fatalf("zip entries = %v, want %v", gotKeys, wantKeys)
	}
	for k, w := range want {
		if got[k] != w {
			t.Errorf("zip entry %q = %q, want %q", k, got[k], w)
		}
	}

	buf.Reset()
	if err := m.StreamZip(ctx, ownerID, []string{"../secret"}, &buf); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("StreamZip traversal = %v, want ErrInvalidPath", err)
	}

	// Aborting mid-stream must not finalize a readable central directory.
	buf.Reset()
	if err := m.StreamZip(ctx, ownerID, []string{"top.txt", "missing.txt"}, &buf); !errors.Is(err, ErrNotFound) {
		t.Fatalf("StreamZip missing = %v, want ErrNotFound", err)
	}
	if _, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len())); err == nil {
		t.Fatal("expected aborted StreamZip output not to be a valid ZIP archive")
	}
}

func TestRestoreTrashRejectsSymlinkBlob(t *testing.T) {
	m, database, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	outside := filepath.Join(dataDir, "outside.txt")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	trashID := "symlink-trash-id"
	now := time.Now().UTC().Format(time.RFC3339)
	purge := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)
	if _, err := database.Exec(
		`INSERT INTO trash_items (id, owner_id, original_rel_path, original_name, kind, size_bytes, deleted_by_user_id, deleted_at, purge_after)
		 VALUES (?, ?, 'escape.txt', 'escape.txt', 'file', 6, ?, ?, ?)`,
		trashID, ownerID, ownerID, now, purge,
	); err != nil {
		t.Fatalf("insert trash row: %v", err)
	}
	trashPath := filepath.Join(dataDir, "trash", trashID)
	if err := os.Symlink(outside, trashPath); err != nil {
		if runtime.GOOS == "windows" && (errors.Is(err, syscall.EPERM) || strings.Contains(strings.ToLower(err.Error()), "privilege")) {
			t.Skipf("symlinks require extra privilege on Windows: %v", err)
		}
		t.Fatalf("create trash symlink: %v", err)
	}

	if _, _, err := m.RestoreTrash(ctx, ownerID, trashID); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("RestoreTrash symlink = %v, want ErrInvalidPath", err)
	}
}

func TestCalcUserUsageIncludesTrashAndPermanentDeleteUpdatesQuotaAndRevokesShares(t *testing.T) {
	m, database, _, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "live.txt", []byte("12345"))
	writeUserFile(t, m, ownerID, "projects/a.txt", []byte("abcdef"))
	writeUserFile(t, m, ownerID, "projects2/keep.txt", []byte("k"))
	// Leave Projects/case.txt as a DB-only share target so case-insensitive filesystems do not merge it into projects/.
	writeUserFile(t, m, ownerID, "p_100%/wild.txt", []byte("ww"))
	writeUserFile(t, m, ownerID, "px1000/trap.txt", []byte("t"))

	now := time.Now().UTC().Format(time.RFC3339)
	insertShare := func(id, target string) {
		t.Helper()
		if _, err := database.Exec(
			`INSERT INTO shares (id, token, owner_id, target_rel_path, target_kind, mode, permission, created_at)
			 VALUES (?, ?, ?, ?, 'file', 'token', 'viewer', ?)`,
			id, "tok-"+id, ownerID, target, now,
		); err != nil {
			t.Fatalf("insert share %s: %v", id, err)
		}
	}
	isRevoked := func(id string) bool {
		t.Helper()
		var revoked sqlNullString
		if err := database.QueryRow(`SELECT revoked_at FROM shares WHERE id = ?`, id).Scan(&revoked); err != nil {
			t.Fatalf("query share %s: %v", id, err)
		}
		return revoked.Valid && revoked.String != ""
	}

	insertShare("s-root", "projects")
	insertShare("s-child", "projects/a.txt")
	insertShare("s-sibling", "projects2/keep.txt")
	insertShare("s-case", "Projects/case.txt")
	insertShare("s-wild", "p_100%/wild.txt")
	insertShare("s-trap", "px1000/trap.txt")

	initialLive := int64(len("12345") + len("abcdef") + len("k") + len("ww") + len("t"))
	if _, err := database.Exec(`UPDATE users SET used_bytes = ? WHERE id = ?`, initialLive, ownerID); err != nil {
		t.Fatalf("set used_bytes: %v", err)
	}

	projItem, _, err := m.MoveToTrash(ctx, ownerID, "projects", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash projects: %v", err)
	}
	wildItem, _, err := m.MoveToTrash(ctx, ownerID, "p_100%", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash p_100%%: %v", err)
	}

	// CalcUserUsage must include trashed items.
	usage, err := m.CalcUserUsage(ownerID)
	if err != nil {
		t.Fatalf("CalcUserUsage with trash: %v", err)
	}
	if usage != initialLive {
		t.Fatalf("CalcUserUsage with trash = %d, want %d", usage, initialLive)
	}

	// DeleteTrashPermanent decrements used_bytes and revokes exact/child shares only.
	if err := m.DeleteTrashPermanent(ctx, ownerID, projItem.ID); err != nil {
		t.Fatalf("DeleteTrashPermanent projects: %v", err)
	}
	if got := getUserUsedBytes(t, m, ownerID); got != initialLive-int64(len("abcdef")) {
		t.Fatalf("used_bytes after permanent delete = %d, want %d", got, initialLive-int64(len("abcdef")))
	}
	if !isRevoked("s-root") || !isRevoked("s-child") {
		t.Fatalf("expected s-root and s-child revoked, got root=%v child=%v", isRevoked("s-root"), isRevoked("s-child"))
	}
	if isRevoked("s-sibling") || isRevoked("s-case") {
		t.Fatalf("expected sibling/case shares untouched, got sibling=%v case=%v", isRevoked("s-sibling"), isRevoked("s-case"))
	}

	// PurgeExpiredTrash decrements used_bytes and escapes LIKE wildcards.
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE trash_items SET purge_after = ? WHERE id = ?`, past, wildItem.ID); err != nil {
		t.Fatalf("backdate purge_after: %v", err)
	}
	if purged, err := m.PurgeExpiredTrash(ctx); err != nil || purged != 1 {
		t.Fatalf("PurgeExpiredTrash = (%d, %v), want (1, nil)", purged, err)
	}
	if got := getUserUsedBytes(t, m, ownerID); got != initialLive-int64(len("abcdef")+len("ww")) {
		t.Fatalf("used_bytes after purge = %d, want %d", got, initialLive-int64(len("abcdef")+len("ww")))
	}
	if !isRevoked("s-wild") || isRevoked("s-trap") {
		t.Fatalf("expected s-wild revoked and s-trap active, got wild=%v trap=%v", isRevoked("s-wild"), isRevoked("s-trap"))
	}

	// EmptyTrash decrements used_bytes and revokes shares for emptied items.
	insertShare("s-live", "live.txt")
	if _, _, err := m.MoveToTrash(ctx, ownerID, "live.txt", ownerID, 30); err != nil {
		t.Fatalf("MoveToTrash live.txt: %v", err)
	}
	beforeEmpty := getUserUsedBytes(t, m, ownerID)
	if n, err := m.EmptyTrash(ctx, ownerID); err != nil || n != 1 {
		t.Fatalf("EmptyTrash = (%d, %v), want (1, nil)", n, err)
	}
	if got := getUserUsedBytes(t, m, ownerID); got != beforeEmpty-int64(len("12345")) {
		t.Fatalf("used_bytes after EmptyTrash = %d, want %d", got, beforeEmpty-int64(len("12345")))
	}
	if !isRevoked("s-live") {
		t.Fatal("expected s-live revoked after EmptyTrash")
	}
}

type sqlNullString struct {
	String string
	Valid  bool
}

func (n *sqlNullString) Scan(src any) error {
	if src == nil {
		n.String, n.Valid = "", false
		return nil
	}
	switch v := src.(type) {
	case string:
		n.String, n.Valid = v, true
	case []byte:
		n.String, n.Valid = string(v), true
	}
	return nil
}

func TestRestoreTrashCollisionRebindsActiveShares(t *testing.T) {
	m, database, _, ownerID := newTestManager(t)
	ctx := context.Background()

	writeUserFile(t, m, ownerID, "secret/data.txt", []byte("original"))
	writeUserFile(t, m, ownerID, "secret2/keep.txt", []byte("k"))
	writeUserFile(t, m, ownerID, "p_100%/wild.txt", []byte("w"))

	now := time.Now().UTC().Format(time.RFC3339)
	insertShare := func(id, target string) {
		t.Helper()
		if _, err := database.Exec(
			`INSERT INTO shares (id, token, owner_id, target_rel_path, target_kind, mode, permission, created_at)
			 VALUES (?, ?, ?, ?, 'file', 'token', 'viewer', ?)`,
			id, "tok-"+id, ownerID, target, now,
		); err != nil {
			t.Fatalf("insert share %s: %v", id, err)
		}
	}
	getTarget := func(id string) string {
		t.Helper()
		var target string
		if err := database.QueryRow(`SELECT target_rel_path FROM shares WHERE id = ?`, id).Scan(&target); err != nil {
			t.Fatalf("query share %s: %v", id, err)
		}
		return target
	}

	insertShare("s-root", "secret")
	insertShare("s-child", "secret/data.txt")
	insertShare("s-sibling", "secret2/keep.txt")
	insertShare("s-case", "Secret/case.txt")
	insertShare("s-wild", "p_100%/wild.txt")
	insertShare("s-trap", "px1000/trap.txt")

	secretItem, _, err := m.MoveToTrash(ctx, ownerID, "secret", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash secret: %v", err)
	}
	wildItem, _, err := m.MoveToTrash(ctx, ownerID, "p_100%", ownerID, 30)
	if err != nil {
		t.Fatalf("MoveToTrash p_100%%: %v", err)
	}

	// Recreate files at the original paths so restoring triggers collision renames.
	writeUserFile(t, m, ownerID, "secret/data.txt", []byte("new-private"))
	writeUserFile(t, m, ownerID, "p_100%/wild.txt", []byte("new-wild"))

	restoredSecret, _, err := m.RestoreTrash(ctx, ownerID, secretItem.ID)
	if err != nil || restoredSecret != "secret (1)" {
		t.Fatalf("RestoreTrash secret = (%q, %v), want (secret (1), nil)", restoredSecret, err)
	}
	restoredWild, _, err := m.RestoreTrash(ctx, ownerID, wildItem.ID)
	if err != nil || restoredWild != "p_100% (1)" {
		t.Fatalf("RestoreTrash p_100%% = (%q, %v), want (p_100%% (1), nil)", restoredWild, err)
	}

	want := map[string]string{
		"s-root":    "secret (1)",
		"s-child":   "secret (1)/data.txt",
		"s-sibling": "secret2/keep.txt",
		"s-case":    "Secret/case.txt",
		"s-wild":    "p_100% (1)/wild.txt",
		"s-trap":    "px1000/trap.txt",
	}
	for id, w := range want {
		if got := getTarget(id); got != w {
			t.Errorf("share %s target_rel_path = %q, want %q", id, got, w)
		}
	}
}
