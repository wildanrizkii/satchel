package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func int64Ptr(v int64) *int64 {
	return &v
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func getUserUsedBytes(t *testing.T, m *Manager, userID string) int64 {
	t.Helper()
	var used int64
	if err := m.db.QueryRow(`SELECT used_bytes FROM users WHERE id = ?`, userID).Scan(&used); err != nil {
		t.Fatalf("query used_bytes for %s: %v", userID, err)
	}
	return used
}

func getShareUploadedBytes(t *testing.T, m *Manager, shareID string) int64 {
	t.Helper()
	var uploaded int64
	if err := m.db.QueryRow(`SELECT uploaded_bytes FROM shares WHERE id = ?`, shareID).Scan(&uploaded); err != nil {
		t.Fatalf("query uploaded_bytes for %s: %v", shareID, err)
	}
	return uploaded
}

func insertTestShare(t *testing.T, m *Manager, shareID, ownerID string) {
	t.Helper()
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := m.db.Exec(
		`INSERT INTO shares (id, token, owner_id, target_rel_path, target_kind, mode, permission, uploaded_bytes, created_at)
		 VALUES (?, ?, ?, '', 'dir', 'token', 'uploader', 0, ?)`,
		shareID, "tok-"+shareID, ownerID, now,
	); err != nil {
		t.Fatalf("insert share: %v", err)
	}
}

func setSetting(t *testing.T, m *Manager, key, value string) {
	t.Helper()
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := m.db.Exec(
		`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, value, now,
	); err != nil {
		t.Fatalf("set setting %s: %v", key, err)
	}
}

func TestChunkedUploadEndToEndAndResume(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	if _, err := m.Mkdir(ctx, ownerID, "", "docs"); err != nil {
		t.Fatalf("mkdir docs: %v", err)
	}

	payload := bytes.Repeat([]byte("satchel-chunk-data-"), 132) // 2508 bytes across 3 x 1024B chunks
	chunkSize := int64(1024)
	expectedHash := strings.ToUpper(sha256Hex(payload))

	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		DestRelPath:    "docs",
		Filename:       "big.bin",
		TotalSize:      int64(len(payload)),
		ChunkSize:      chunkSize,
		ExpectedSHA256: expectedHash,
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}
	if sess.TotalChunks != 3 {
		t.Fatalf("TotalChunks = %d, want 3", sess.TotalChunks)
	}
	if sess.ChunkSize != chunkSize {
		t.Fatalf("ChunkSize = %d, want %d", sess.ChunkSize, chunkSize)
	}
	if len(sess.ReceivedChunks) != 0 {
		t.Fatalf("ReceivedChunks = %v, want empty", sess.ReceivedChunks)
	}

	// Upload out of order: 2, duplicate 2, 0, then verify incomplete before uploading 1.
	chunk2 := payload[2048:]
	n, err := m.WriteChunk(ctx, sess.ID, 2, bytes.NewReader(chunk2))
	if err != nil || n != int64(len(chunk2)) {
		t.Fatalf("WriteChunk(2) = (%d, %v), want (%d, nil)", n, err, len(chunk2))
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 2, bytes.NewReader(chunk2)); err != nil {
		t.Fatalf("WriteChunk(2) retry: %v", err)
	}
	got, err := m.GetUploadSession(ctx, sess.ID)
	if err != nil {
		t.Fatalf("GetUploadSession after chunk 2: %v", err)
	}
	if !reflect.DeepEqual(got.ReceivedChunks, []int{2}) {
		t.Fatalf("ReceivedChunks = %v, want [2]", got.ReceivedChunks)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:1024])); err != nil {
		t.Fatalf("WriteChunk(0): %v", err)
	}
	got, err = m.GetUploadSession(ctx, sess.ID)
	if err != nil {
		t.Fatalf("GetUploadSession after chunk 0: %v", err)
	}
	if !reflect.DeepEqual(got.ReceivedChunks, []int{0, 2}) {
		t.Fatalf("ReceivedChunks = %v, want [0 2]", got.ReceivedChunks)
	}

	if _, _, err := m.CompleteUpload(ctx, sess.ID); !errors.Is(err, ErrUploadIncomplete) {
		t.Fatalf("CompleteUpload before all chunks = %v, want ErrUploadIncomplete", err)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[1024:2048])); err != nil {
		t.Fatalf("WriteChunk(1): %v", err)
	}
	got, err = m.GetUploadSession(ctx, sess.ID)
	if err != nil {
		t.Fatalf("GetUploadSession after chunk 1: %v", err)
	}
	if !reflect.DeepEqual(got.ReceivedChunks, []int{0, 1, 2}) {
		t.Fatalf("ReceivedChunks = %v, want [0 1 2]", got.ReceivedChunks)
	}

	finalRel, size, err := m.CompleteUpload(ctx, sess.ID)
	if err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if finalRel != "docs/big.bin" || size != int64(len(payload)) {
		t.Fatalf("CompleteUpload = (%q, %d), want (%q, %d)", finalRel, size, "docs/big.bin", len(payload))
	}
	if !bytes.Equal(readUserFile(t, m, ownerID, finalRel), payload) {
		t.Fatal("assembled file content mismatch")
	}
	if _, err := m.GetUploadSession(ctx, sess.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetUploadSession after complete = %v, want ErrNotFound", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "uploads", sess.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temp upload dir still exists after complete: %v", err)
	}
	if used := getUserUsedBytes(t, m, ownerID); used != int64(len(payload)) {
		t.Fatalf("used_bytes = %d, want %d", used, len(payload))
	}
}

func TestUploadZeroByteFile(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		DestRelPath:    "",
		Filename:       "empty.txt",
		TotalSize:      0,
		ChunkSize:      0, // defaults to 8 MB
		ExpectedSHA256: sha256Hex(nil),
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}
	if sess.TotalChunks != 0 {
		t.Fatalf("TotalChunks = %d, want 0", sess.TotalChunks)
	}
	if sess.ChunkSize != 8*1024*1024 {
		t.Fatalf("ChunkSize = %d, want 8 MiB default", sess.ChunkSize)
	}

	finalRel, size, err := m.CompleteUpload(ctx, sess.ID)
	if err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if finalRel != "empty.txt" || size != 0 {
		t.Fatalf("CompleteUpload = (%q, %d), want (\"empty.txt\", 0)", finalRel, size)
	}
	if got := readUserFile(t, m, ownerID, finalRel); len(got) != 0 {
		t.Fatalf("expected empty file, got %d bytes", len(got))
	}
	if _, err := os.Stat(filepath.Join(dataDir, "uploads", sess.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temp upload dir still exists after zero-byte complete: %v", err)
	}
	if used := getUserUsedBytes(t, m, ownerID); used != 0 {
		t.Fatalf("used_bytes = %d, want 0", used)
	}
}

func TestUploadConflictCreatesNumberedSuffix(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	uploadOne := func(content []byte) string {
		sess, err := m.InitUpload(ctx, UploadInitRequest{
			OwnerID:     ownerID,
			DestRelPath: "",
			Filename:    "report.pdf",
			TotalSize:   int64(len(content)),
			ChunkSize:   1024,
		})
		if err != nil {
			t.Fatalf("InitUpload: %v", err)
		}
		if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(content)); err != nil {
			t.Fatalf("WriteChunk: %v", err)
		}
		finalRel, _, err := m.CompleteUpload(ctx, sess.ID)
		if err != nil {
			t.Fatalf("CompleteUpload: %v", err)
		}
		return finalRel
	}

	first := []byte("first report")
	second := []byte("second report!")
	rel1 := uploadOne(first)
	rel2 := uploadOne(second)

	if rel1 != "report.pdf" {
		t.Fatalf("first upload = %q, want %q", rel1, "report.pdf")
	}
	if rel2 != "report (1).pdf" {
		t.Fatalf("second upload = %q, want %q", rel2, "report (1).pdf")
	}
	if !bytes.Equal(readUserFile(t, m, ownerID, rel1), first) {
		t.Fatal("first file content mismatch")
	}
	if !bytes.Equal(readUserFile(t, m, ownerID, rel2), second) {
		t.Fatal("second file content mismatch")
	}
	wantUsed := int64(len(first) + len(second))
	if used := getUserUsedBytes(t, m, ownerID); used != wantUsed {
		t.Fatalf("used_bytes = %d, want %d", used, wantUsed)
	}
}

func TestUploadRejectsQuotaExceededAndReadOnlyZero(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "blocked.txt",
		TotalSize:  1,
		ChunkSize:  64,
		QuotaLimit: int64Ptr(0),
	}); !errors.Is(err, ErrReadOnlyQuota) {
		t.Fatalf("quota=0 (1B) = %v, want ErrReadOnlyQuota", err)
	}
	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "blocked-empty.txt",
		TotalSize:  0,
		ChunkSize:  64,
		QuotaLimit: int64Ptr(0),
	}); !errors.Is(err, ErrReadOnlyQuota) {
		t.Fatalf("quota=0 (0B) = %v, want ErrReadOnlyQuota", err)
	}

	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "too-big.txt",
		TotalSize:  101,
		ChunkSize:  64,
		QuotaLimit: int64Ptr(100),
	}); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("quota=100 (101B) = %v, want ErrQuotaExceeded", err)
	}

	// Active upload reservations must count against quota.
	reserved, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "part1.txt",
		TotalSize:  60,
		ChunkSize:  64,
		QuotaLimit: int64Ptr(100),
	})
	if err != nil {
		t.Fatalf("InitUpload reserved 60B: %v", err)
	}
	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "part2.txt",
		TotalSize:  50,
		ChunkSize:  64,
		QuotaLimit: int64Ptr(100),
	}); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("quota=100 with 60B reserved (50B) = %v, want ErrQuotaExceeded", err)
	}
	if err := m.AbortUpload(ctx, reserved.ID); err != nil {
		t.Fatalf("AbortUpload: %v", err)
	}

	unlimited, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:    ownerID,
		Filename:   "huge.bin",
		TotalSize:  1024 * 1024,
		ChunkSize:  1024,
		QuotaLimit: int64Ptr(-1),
	})
	if err != nil {
		t.Fatalf("quota=-1 = %v, want nil", err)
	}
	_ = m.AbortUpload(ctx, unlimited.ID)

	// nil QuotaLimit reads settings.default_quota_bytes.
	setSetting(t, m, "default_quota_bytes", "50")
	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:   ownerID,
		Filename:  "default-over.bin",
		TotalSize: 51,
		ChunkSize: 64,
	}); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("default_quota_bytes=50 (51B) = %v, want ErrQuotaExceeded", err)
	}
	okSess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:   ownerID,
		Filename:  "default-fit.bin",
		TotalSize: 50,
		ChunkSize: 64,
	})
	if err != nil {
		t.Fatalf("default_quota_bytes=50 (50B) = %v, want nil", err)
	}
	_ = m.AbortUpload(ctx, okSess.ID)

	setSetting(t, m, "default_quota_bytes", "0")
	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:   ownerID,
		Filename:  "default-ro.bin",
		TotalSize: 1,
		ChunkSize: 64,
	}); !errors.Is(err, ErrReadOnlyQuota) {
		t.Fatalf("default_quota_bytes=0 = %v, want ErrReadOnlyQuota", err)
	}
}

func TestConcurrentUploadsRespectShareMaxUploadBytes(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()
	shareID := "share-1"
	insertTestShare(t, m, shareID, ownerID)

	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:             ownerID,
		ShareID:             shareID,
		Filename:            "too-large-file.bin",
		TotalSize:           81,
		ChunkSize:           64,
		ShareMaxFileBytes:   int64Ptr(80),
		ShareMaxUploadBytes: int64Ptr(100),
	}); !errors.Is(err, ErrShareUploadLimit) {
		t.Fatalf("exceeding ShareMaxFileBytes = %v, want ErrShareUploadLimit", err)
	}

	var wg sync.WaitGroup
	start := make(chan struct{})
	type result struct {
		sess UploadSession
		err  error
	}
	results := make([]result, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			sess, err := m.InitUpload(ctx, UploadInitRequest{
				OwnerID:             ownerID,
				ShareID:             shareID,
				Filename:            "shared.bin",
				TotalSize:           60,
				ChunkSize:           64,
				ShareMaxFileBytes:   int64Ptr(80),
				ShareMaxUploadBytes: int64Ptr(100),
			})
			results[idx] = result{sess: sess, err: err}
		}(i)
	}
	close(start)
	wg.Wait()

	var okSess *UploadSession
	limitErrs := 0
	for i := range results {
		if results[i].err == nil {
			s := results[i].sess
			okSess = &s
		} else if errors.Is(results[i].err, ErrShareUploadLimit) {
			limitErrs++
		} else {
			t.Fatalf("unexpected error: %v", results[i].err)
		}
	}
	if okSess == nil || limitErrs != 1 {
		t.Fatalf("expected exactly 1 success and 1 ErrShareUploadLimit, got ok=%v limitErrs=%d", okSess != nil, limitErrs)
	}

	data := bytes.Repeat([]byte("s"), 60)
	if _, err := m.WriteChunk(ctx, okSess.ID, 0, bytes.NewReader(data)); err != nil {
		t.Fatalf("WriteChunk: %v", err)
	}
	if _, _, err := m.CompleteUpload(ctx, okSess.ID); err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if got := getShareUploadedBytes(t, m, shareID); got != 60 {
		t.Fatalf("shares.uploaded_bytes = %d, want 60", got)
	}
	if _, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:             ownerID,
		ShareID:             shareID,
		Filename:            "over-remaining.bin",
		TotalSize:           41,
		ChunkSize:           64,
		ShareMaxUploadBytes: int64Ptr(100),
	}); !errors.Is(err, ErrShareUploadLimit) {
		t.Fatalf("upload exceeding remaining share quota = %v, want ErrShareUploadLimit", err)
	}
}

func TestUploadRejectsInvalidChunkSizeAndSHA256Mismatch(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	payload := []byte("0123456789abcdef") // 16 bytes -> chunks 10 and 6
	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		Filename:       "verify.bin",
		TotalSize:      int64(len(payload)),
		ChunkSize:      10,
		ExpectedSHA256: strings.Repeat("0", 64),
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, -1, bytes.NewReader(payload[:10])); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("negative index = %v, want ErrInvalidChunk", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 2, bytes.NewReader(payload[:6])); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("out-of-range index = %v, want ErrInvalidChunk", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:9])); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("short chunk 0 = %v, want ErrInvalidChunk", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(make([]byte, 11))); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("oversized chunk 0 = %v, want ErrInvalidChunk", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(make([]byte, 7))); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("oversized final chunk = %v, want ErrInvalidChunk", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[10:15])); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("short final chunk = %v, want ErrInvalidChunk", err)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:10])); err != nil {
		t.Fatalf("valid chunk 0: %v", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[10:])); err != nil {
		t.Fatalf("valid chunk 1: %v", err)
	}
	if _, _, err := m.CompleteUpload(ctx, sess.ID); !errors.Is(err, ErrChecksumMismatch) {
		t.Fatalf("CompleteUpload with wrong sha256 = %v, want ErrChecksumMismatch", err)
	}

	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	_ = root.Close()
	entries, err := os.ReadDir(userDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected no final or temp file left in user root, got %d entries", len(entries))
	}
	if used := getUserUsedBytes(t, m, ownerID); used != 0 {
		t.Fatalf("used_bytes = %d, want 0", used)
	}
	if _, err := m.GetUploadSession(ctx, sess.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected session deleted on checksum mismatch, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(m.uploadsDir(), sess.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected upload temp dir deleted on checksum mismatch, got %v", err)
	}
}

func TestCleanupExpiresIdleZeroChunkUploadsAfter30Min(t *testing.T) {
	m, database, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	idleOld, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID: ownerID, Filename: "idle-old.bin", TotalSize: 10, ChunkSize: 10,
	})
	if err != nil {
		t.Fatalf("InitUpload idleOld: %v", err)
	}
	idleFresh, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID: ownerID, Filename: "idle-fresh.bin", TotalSize: 10, ChunkSize: 10,
	})
	if err != nil {
		t.Fatalf("InitUpload idleFresh: %v", err)
	}
	inProgress, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID: ownerID, Filename: "progress.bin", TotalSize: 20, ChunkSize: 10,
	})
	if err != nil {
		t.Fatalf("InitUpload inProgress: %v", err)
	}
	if _, err := m.WriteChunk(ctx, inProgress.ID, 0, bytes.NewReader(make([]byte, 10))); err != nil {
		t.Fatalf("WriteChunk inProgress: %v", err)
	}

	olderThan30m := time.Now().UTC().Add(-31 * time.Minute).Format(time.RFC3339)
	recent := time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE upload_sessions SET created_at = ? WHERE id IN (?, ?)`, olderThan30m, idleOld.ID, inProgress.ID); err != nil {
		t.Fatalf("backdate created_at: %v", err)
	}
	if _, err := database.Exec(`UPDATE upload_sessions SET created_at = ? WHERE id = ?`, recent, idleFresh.ID); err != nil {
		t.Fatalf("set recent created_at: %v", err)
	}

	if _, err := m.CleanupExpiredUploads(ctx); err != nil {
		t.Fatalf("CleanupExpiredUploads: %v", err)
	}
	if _, err := m.GetUploadSession(ctx, idleOld.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected idle >30m session expired, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "uploads", idleOld.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected idle >30m temp dir removed, got %v", err)
	}
	if _, err := m.GetUploadSession(ctx, idleFresh.ID); err != nil {
		t.Fatalf("expected idle <30m session kept, got %v", err)
	}
	if _, err := m.GetUploadSession(ctx, inProgress.ID); err != nil {
		t.Fatalf("expected in-progress session kept, got %v", err)
	}
}

func TestCleanupExpiredUploadsDeletesTempDirs(t *testing.T) {
	m, database, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	expired, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:   ownerID,
		Filename:  "old.bin",
		TotalSize: 10,
		ChunkSize: 10,
	})
	if err != nil {
		t.Fatalf("InitUpload expired: %v", err)
	}
	active, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:   ownerID,
		Filename:  "fresh.bin",
		TotalSize: 10,
		ChunkSize: 10,
	})
	if err != nil {
		t.Fatalf("InitUpload active: %v", err)
	}

	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	if _, err := database.Exec(`UPDATE upload_sessions SET expires_at = ? WHERE id = ?`, past, expired.ID); err != nil {
		t.Fatalf("backdate expired session: %v", err)
	}
	if _, err := m.GetUploadSession(ctx, expired.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetUploadSession expired = %v, want ErrNotFound", err)
	}

	oldOrphan := filepath.Join(dataDir, "uploads", "orphan-old")
	if err := os.MkdirAll(oldOrphan, 0o750); err != nil {
		t.Fatalf("mkdir oldOrphan: %v", err)
	}
	oldTime := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(oldOrphan, oldTime, oldTime); err != nil {
		t.Fatalf("chtimes oldOrphan: %v", err)
	}
	freshOrphan := filepath.Join(dataDir, "uploads", "orphan-fresh")
	if err := os.MkdirAll(freshOrphan, 0o750); err != nil {
		t.Fatalf("mkdir freshOrphan: %v", err)
	}

	removed, err := m.CleanupExpiredUploads(ctx)
	if err != nil {
		t.Fatalf("CleanupExpiredUploads: %v", err)
	}
	if removed < 1 {
		t.Fatalf("removed = %d, want >= 1", removed)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "uploads", expired.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expired temp dir still exists: %v", err)
	}
	if _, err := os.Stat(oldOrphan); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old orphan dir still exists: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "uploads", active.ID)); err != nil {
		t.Fatalf("active temp dir missing: %v", err)
	}
	if _, err := os.Stat(freshOrphan); err != nil {
		t.Fatalf("fresh orphan dir missing: %v", err)
	}
	if _, err := m.GetUploadSession(ctx, active.ID); err != nil {
		t.Fatalf("active session missing: %v", err)
	}
}

func TestConcurrentUploadCompletionCollision(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	payloads := [][]byte{
		[]byte("payload-alpha-111"),
		[]byte("payload-beta-2222"),
	}
	sessions := make([]UploadSession, len(payloads))
	for i, data := range payloads {
		sess, err := m.InitUpload(ctx, UploadInitRequest{
			OwnerID:     ownerID,
			DestRelPath: "",
			Filename:    "same.txt",
			TotalSize:   int64(len(data)),
			ChunkSize:   64,
		})
		if err != nil {
			t.Fatalf("InitUpload %d: %v", i, err)
		}
		if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(data)); err != nil {
			t.Fatalf("WriteChunk %d: %v", i, err)
		}
		sessions[i] = sess
	}

	type completeResult struct {
		rel  string
		size int64
		err  error
	}
	results := make([]completeResult, len(sessions))
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i, sess := range sessions {
		wg.Add(1)
		go func(idx int, id string) {
			defer wg.Done()
			<-start
			rel, size, err := m.CompleteUpload(ctx, id)
			results[idx] = completeResult{rel: rel, size: size, err: err}
		}(i, sess.ID)
	}
	close(start)
	wg.Wait()

	names := make([]string, len(results))
	var totalWritten int64
	for i, res := range results {
		if res.err != nil {
			t.Fatalf("CompleteUpload %d failed: %v", i, res.err)
		}
		names[i] = res.rel
		totalWritten += res.size
		if got := readUserFile(t, m, ownerID, res.rel); !bytes.Equal(got, payloads[i]) {
			t.Fatalf("file %q content = %q, want %q", res.rel, got, payloads[i])
		}
	}
	sort.Strings(names)
	wantNames := []string{"same (1).txt", "same.txt"}
	if !reflect.DeepEqual(names, wantNames) {
		t.Fatalf("final names = %v, want %v", names, wantNames)
	}
	if used := getUserUsedBytes(t, m, ownerID); used != totalWritten {
		t.Fatalf("used_bytes = %d, want %d", used, totalWritten)
	}
}

func TestHasAllChunksConstantSpace(t *testing.T) {
	if hasAllChunks(nil, 1<<40) {
		t.Fatal("expected false for huge totalChunks with nil received")
	}
	short := []int{0, 1}
	if hasAllChunks(short, 1<<40) {
		t.Fatal("expected false for huge totalChunks with short received")
	}
	allocs := testing.AllocsPerRun(100, func() {
		if hasAllChunks(short, 1<<40) {
			t.Fatal("unexpected true")
		}
	})
	if allocs != 0 {
		t.Fatalf("expected 0 allocations, got %v", allocs)
	}

	cases := []struct {
		name     string
		received []int
		total    int
		want     bool
	}{
		{"zero total", nil, 0, true},
		{"negative total", nil, -1, false},
		{"exact match", []int{0, 1, 2}, 3, true},
		{"duplicates and out of range", []int{-1, 0, 0, 1, 2, 99}, 3, true},
		{"gap with duplicate", []int{0, 2, 2}, 3, false},
		{"missing tail with duplicate", []int{0, 1, 1}, 3, false},
	}
	for _, tc := range cases {
		if got := hasAllChunks(tc.received, tc.total); got != tc.want {
			t.Errorf("%s: hasAllChunks(%v, %d) = %v, want %v", tc.name, tc.received, tc.total, got, tc.want)
		}
	}
}

func TestConcurrentCompleteSameUploadID(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	payload := bytes.Repeat([]byte("concurrent-complete-"), 64)
	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		DestRelPath:    "",
		Filename:       "single.bin",
		TotalSize:      int64(len(payload)),
		ChunkSize:      512,
		ExpectedSHA256: sha256Hex(payload),
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}
	for i := 0; i < sess.TotalChunks; i++ {
		start := int64(i) * sess.ChunkSize
		end := start + sess.ChunkSize
		if end > sess.TotalSize {
			end = sess.TotalSize
		}
		if _, err := m.WriteChunk(ctx, sess.ID, i, bytes.NewReader(payload[start:end])); err != nil {
			t.Fatalf("WriteChunk(%d): %v", i, err)
		}
	}

	type res struct {
		rel string
		err error
	}
	results := make([]res, 2)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			rel, _, err := m.CompleteUpload(ctx, sess.ID)
			results[idx] = res{rel: rel, err: err}
		}(i)
	}
	close(start)
	wg.Wait()

	okCount := 0
	notFoundCount := 0
	var finalRel string
	for _, r := range results {
		switch {
		case r.err == nil:
			okCount++
			finalRel = r.rel
		case errors.Is(r.err, ErrNotFound):
			notFoundCount++
		default:
			t.Fatalf("unexpected error: %v", r.err)
		}
	}
	if okCount != 1 || notFoundCount != 1 {
		t.Fatalf("expected 1 success and 1 ErrNotFound, got ok=%d notFound=%d", okCount, notFoundCount)
	}
	if got := readUserFile(t, m, ownerID, finalRel); !bytes.Equal(got, payload) {
		t.Fatal("final file content mismatch")
	}
	if used := getUserUsedBytes(t, m, ownerID); used != int64(len(payload)) {
		t.Fatalf("used_bytes = %d, want %d", used, len(payload))
	}
}

func TestUploadStagesInSinglePartFileWithoutChunkFiles(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	payload := bytes.Repeat([]byte("single-part-stage-"), 150) // 2700 bytes
	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		DestRelPath:    "",
		Filename:       "staged.bin",
		TotalSize:      int64(len(payload)),
		ChunkSize:      1024,
		ExpectedSHA256: sha256Hex(payload),
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, 2, bytes.NewReader(payload[2048:])); err != nil {
		t.Fatalf("WriteChunk(2): %v", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:1024])); err != nil {
		t.Fatalf("WriteChunk(0): %v", err)
	}

	entries, err := os.ReadDir(filepath.Join(dataDir, "uploads", sess.ID))
	if err != nil {
		t.Fatalf("ReadDir session dir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "payload.part" {
		names := make([]string, len(entries))
		for i, e := range entries {
			names[i] = e.Name()
		}
		t.Fatalf("session dir entries = %v, want [payload.part]", names)
	}

	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[1024:2048])); err != nil {
		t.Fatalf("WriteChunk(1): %v", err)
	}
	finalRel, size, err := m.CompleteUpload(ctx, sess.ID)
	if err != nil {
		t.Fatalf("CompleteUpload: %v", err)
	}
	if size != int64(len(payload)) {
		t.Fatalf("size = %d, want %d", size, len(payload))
	}
	if got := readUserFile(t, m, ownerID, finalRel); !bytes.Equal(got, payload) {
		t.Fatal("final file content mismatch")
	}
}

func TestUploadInvalidRetryInvalidatesChunkAndRejectsOversizeGrowth(t *testing.T) {
	m, _, dataDir, ownerID := newTestManager(t)
	ctx := context.Background()

	payload := []byte("0123456789abcdef") // 16 bytes -> chunks 10 and 6
	sess, err := m.InitUpload(ctx, UploadInitRequest{
		OwnerID:        ownerID,
		Filename:       "retry.bin",
		TotalSize:      int64(len(payload)),
		ChunkSize:      10,
		ExpectedSHA256: sha256Hex(payload),
	})
	if err != nil {
		t.Fatalf("InitUpload: %v", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:10])); err != nil {
		t.Fatalf("WriteChunk(0) valid: %v", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[10:])); err != nil {
		t.Fatalf("WriteChunk(1) valid: %v", err)
	}

	// Oversized retry on final chunk must not expand payload.part past TotalSize.
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(bytes.Repeat([]byte("X"), 12))); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("oversized retry = %v, want ErrInvalidChunk", err)
	}
	partInfo, err := os.Stat(filepath.Join(dataDir, "uploads", sess.ID, "payload.part"))
	if err == nil && partInfo.Size() > sess.TotalSize {
		t.Fatalf("payload.part grew to %d bytes, want <= %d", partInfo.Size(), sess.TotalSize)
	}

	// Short retry on chunk 0 invalidates it from received_chunks so CompleteUpload refuses stale data.
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader([]byte("BAD"))); !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("short retry = %v, want ErrInvalidChunk", err)
	}
	got, err := m.GetUploadSession(ctx, sess.ID)
	if err != nil {
		t.Fatalf("GetUploadSession: %v", err)
	}
	if !reflect.DeepEqual(got.ReceivedChunks, []int{}) {
		t.Fatalf("ReceivedChunks after failed retries = %v, want []", got.ReceivedChunks)
	}
	if _, _, err := m.CompleteUpload(ctx, sess.ID); !errors.Is(err, ErrUploadIncomplete) {
		t.Fatalf("CompleteUpload after failed retries = %v, want ErrUploadIncomplete", err)
	}

	// Re-upload both valid chunks and verify complete succeeds with exact payload.
	if _, err := m.WriteChunk(ctx, sess.ID, 0, bytes.NewReader(payload[:10])); err != nil {
		t.Fatalf("WriteChunk(0) re-upload: %v", err)
	}
	if _, err := m.WriteChunk(ctx, sess.ID, 1, bytes.NewReader(payload[10:])); err != nil {
		t.Fatalf("WriteChunk(1) re-upload: %v", err)
	}
	finalRel, size, err := m.CompleteUpload(ctx, sess.ID)
	if err != nil || size != int64(len(payload)) {
		t.Fatalf("CompleteUpload = (%q, %d, %v)", finalRel, size, err)
	}
	if !bytes.Equal(readUserFile(t, m, ownerID, finalRel), payload) {
		t.Fatal("final file content mismatch")
	}
}

func TestCleanupRemovesStaleSatchelUploadTmpFiles(t *testing.T) {
	m, _, _, ownerID := newTestManager(t)
	ctx := context.Background()

	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("OpenUserRoot: %v", err)
	}
	_ = root.Close()

	nested := filepath.Join(userDir, "docs")
	if err := os.MkdirAll(nested, 0o750); err != nil {
		t.Fatalf("mkdir nested: %v", err)
	}
	staleTmp := filepath.Join(nested, ".satchel-upload-deadbeef.tmp")
	freshTmp := filepath.Join(nested, ".satchel-upload-fresh000.tmp")
	keepFile := filepath.Join(nested, "notes.txt")
	for _, p := range []string{staleTmp, freshTmp, keepFile} {
		if err := os.WriteFile(p, []byte("data"), 0o640); err != nil {
			t.Fatalf("write %s: %v", p, err)
		}
	}
	oldTime := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(staleTmp, oldTime, oldTime); err != nil {
		t.Fatalf("chtimes staleTmp: %v", err)
	}

	if _, err := m.CleanupExpiredUploads(ctx); err != nil {
		t.Fatalf("CleanupExpiredUploads: %v", err)
	}
	if _, err := os.Stat(staleTmp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale tmp file still exists: %v", err)
	}
	if _, err := os.Stat(freshTmp); err != nil {
		t.Fatalf("fresh tmp file missing: %v", err)
	}
	if _, err := os.Stat(keepFile); err != nil {
		t.Fatalf("normal file missing: %v", err)
	}
}
