package storage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	DefaultChunkSize     int64 = 8 * 1024 * 1024
	MaxChunkSize         int64 = 64 * 1024 * 1024
	uploadPartFilename         = "payload.part"
	uploadSessionTTL           = 24 * time.Hour
	idleUploadSessionTTL       = 30 * time.Minute
)

var (
	ErrQuotaExceeded    = errors.New("storage quota exceeded")
	ErrReadOnlyQuota    = errors.New("account quota is read-only")
	ErrShareUploadLimit = errors.New("share upload limit exceeded")
	ErrUploadIncomplete = errors.New("upload is missing chunks")
	ErrChecksumMismatch = errors.New("upload checksum mismatch")
	ErrInvalidChunk     = errors.New("invalid upload chunk")
)

type UploadInitRequest struct {
	OwnerID             string
	ShareID             string
	DestRelPath         string
	Filename            string
	TotalSize           int64
	ChunkSize           int64
	ExpectedSHA256      string
	CreatedByUserID     string
	QuotaLimit          *int64
	ShareMaxUploadBytes *int64
	ShareMaxFileBytes   *int64
}

type UploadSession struct {
	ID             string `json:"id"`
	OwnerID        string `json:"owner_id"`
	ShareID        string `json:"share_id,omitempty"`
	DestRelPath    string `json:"dest_rel_path"`
	Filename       string `json:"filename"`
	TotalSize      int64  `json:"total_size"`
	ChunkSize      int64  `json:"chunk_size"`
	TotalChunks    int    `json:"total_chunks"`
	ReceivedChunks []int  `json:"received_chunks"`
	ExpiresAt      string `json:"expires_at"`
}

type uploadSessionRecord struct {
	UploadSession
	ExpectedSHA256 string
}

type keyedLock struct {
	mu   sync.Mutex
	refs int
}

var (
	ownerRenameLocksMu sync.Mutex
	ownerRenameLocks   = make(map[string]*keyedLock)
)

func (m *Manager) lockOwnerRename(ownerID string) func() {
	return m.lockOwnerKey("rename", ownerID)
}

func (m *Manager) lockOwnerQuota(ownerID string) func() {
	return m.lockOwnerKey("quota", ownerID)
}

func (m *Manager) lockUpload(uploadID string) func() {
	return m.lockOwnerKey("upload", uploadID)
}

func (m *Manager) lockChunk(uploadID string, index int) func() {
	return m.lockOwnerKey("chunk", uploadID+"\x00"+strconv.Itoa(index))
}

func (m *Manager) lockOwnerKey(scope, ownerID string) func() {
	key := scope + "\x00" + filepath.Clean(m.dataDir) + "\x00" + ownerID
	ownerRenameLocksMu.Lock()
	kl := ownerRenameLocks[key]
	if kl == nil {
		kl = &keyedLock{}
		ownerRenameLocks[key] = kl
	}
	kl.refs++
	ownerRenameLocksMu.Unlock()

	kl.mu.Lock()
	return func() {
		kl.mu.Unlock()
		ownerRenameLocksMu.Lock()
		kl.refs--
		if kl.refs == 0 {
			delete(ownerRenameLocks, key)
		}
		ownerRenameLocksMu.Unlock()
	}
}

func (m *Manager) uploadsDir() string {
	return filepath.Join(m.dataDir, "uploads")
}

func (m *Manager) uploadSessionDir(uploadID string) string {
	return filepath.Join(m.uploadsDir(), uploadID)
}

func (m *Manager) uploadPartPath(uploadID string) string {
	return filepath.Join(m.uploadSessionDir(uploadID), uploadPartFilename)
}

func syncDir(dirPath string) error {
	// NTFS directory handles opened via os.Open do not support fsync on Windows.
	if runtime.GOOS == "windows" {
		return nil
	}
	d, err := os.Open(dirPath)
	if err != nil {
		return fmt.Errorf("open dir for sync: %w", err)
	}
	syncErr := d.Sync()
	closeErr := d.Close()
	if syncErr != nil {
		return fmt.Errorf("sync dir: %w", syncErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close dir after sync: %w", closeErr)
	}
	return nil
}

func (m *Manager) InitUpload(ctx context.Context, req UploadInitRequest) (UploadSession, error) {
	if err := ctx.Err(); err != nil {
		return UploadSession{}, err
	}
	if err := ValidateEntryName(req.OwnerID); err != nil {
		return UploadSession{}, fmt.Errorf("%w: invalid owner id", ErrInvalidPath)
	}
	destRel, err := CleanRelPath(req.DestRelPath)
	if err != nil {
		return UploadSession{}, err
	}
	if err := ValidateEntryName(req.Filename); err != nil {
		return UploadSession{}, err
	}
	if req.TotalSize < 0 {
		return UploadSession{}, fmt.Errorf("%w: total size must be non-negative", ErrInvalidChunk)
	}

	chunkSize := req.ChunkSize
	if chunkSize == 0 {
		chunkSize = DefaultChunkSize
	} else if chunkSize < 0 {
		return UploadSession{}, fmt.Errorf("%w: chunk size must be positive", ErrInvalidChunk)
	} else if chunkSize > MaxChunkSize {
		chunkSize = MaxChunkSize
	}

	expectedSHA256 := strings.ToLower(strings.TrimSpace(req.ExpectedSHA256))
	if expectedSHA256 != "" {
		if len(expectedSHA256) != 64 {
			return UploadSession{}, fmt.Errorf("%w: expected sha256 must be 64 hex characters", ErrChecksumMismatch)
		}
		if _, err := hex.DecodeString(expectedSHA256); err != nil {
			return UploadSession{}, fmt.Errorf("%w: expected sha256 is not valid hex", ErrChecksumMismatch)
		}
	}

	totalChunks, err := calcTotalChunks(req.TotalSize, chunkSize)
	if err != nil {
		return UploadSession{}, err
	}

	root, _, err := m.OpenUserRoot(req.OwnerID)
	if err != nil {
		return UploadSession{}, err
	}
	defer root.Close()

	destInfo, err := lstatNoSymlink(root, destRel)
	if err != nil {
		return UploadSession{}, err
	}
	if !destInfo.IsDir() {
		return UploadSession{}, fmt.Errorf("%w: destination is not a directory", ErrInvalidPath)
	}

	uploadID, err := randomHex(16)
	if err != nil {
		return UploadSession{}, err
	}

	now := time.Now().UTC()
	createdAt := now.Format(time.RFC3339)
	expiresAt := now.Add(uploadSessionTTL).Format(time.RFC3339)

	err = m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		var usedBytes int64
		if err := conn.QueryRowContext(
			ctx,
			`SELECT used_bytes FROM users WHERE id = ?`,
			req.OwnerID,
		).Scan(&usedBytes); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("lookup user quota usage: %w", err)
		}

		effectiveQuota, err := resolveEffectiveQuota(ctx, conn, req.QuotaLimit)
		if err != nil {
			return err
		}
		if effectiveQuota == 0 {
			return ErrReadOnlyQuota
		}
		if effectiveQuota > 0 {
			var reserved int64
			if err := conn.QueryRowContext(
				ctx,
				`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE owner_id = ? AND expires_at > ?`,
				req.OwnerID, createdAt,
			).Scan(&reserved); err != nil {
				return fmt.Errorf("sum active user uploads: %w", err)
			}
			if exceedsCap(effectiveQuota, usedBytes, reserved, req.TotalSize) {
				return ErrQuotaExceeded
			}
		}

		if req.ShareID != "" {
			var shareUploaded int64
			if err := conn.QueryRowContext(
				ctx,
				`SELECT uploaded_bytes FROM shares WHERE id = ?`,
				req.ShareID,
			).Scan(&shareUploaded); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return ErrNotFound
				}
				return fmt.Errorf("lookup share upload usage: %w", err)
			}
			if req.ShareMaxFileBytes != nil && *req.ShareMaxFileBytes >= 0 && req.TotalSize > *req.ShareMaxFileBytes {
				return ErrShareUploadLimit
			}
			if req.ShareMaxUploadBytes != nil && *req.ShareMaxUploadBytes >= 0 {
				var shareReserved int64
				if err := conn.QueryRowContext(
					ctx,
					`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE share_id = ? AND expires_at > ?`,
					req.ShareID, createdAt,
				).Scan(&shareReserved); err != nil {
					return fmt.Errorf("sum active share uploads: %w", err)
				}
				if exceedsCap(*req.ShareMaxUploadBytes, shareUploaded, shareReserved, req.TotalSize) {
					return ErrShareUploadLimit
				}
			}
		}

		_, err = conn.ExecContext(
			ctx,
			`INSERT INTO upload_sessions (
				id, owner_id, share_id, dest_rel_path, filename, total_size, chunk_size,
				total_chunks, received_chunks, expected_sha256, created_by_user_id, created_at, expires_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)`,
			uploadID,
			req.OwnerID,
			nullableString(req.ShareID),
			destRel,
			req.Filename,
			req.TotalSize,
			chunkSize,
			totalChunks,
			nullableString(expectedSHA256),
			nullableString(req.CreatedByUserID),
			createdAt,
			expiresAt,
		)
		if err != nil {
			return fmt.Errorf("insert upload session: %w", err)
		}
		return nil
	})
	if err != nil {
		return UploadSession{}, err
	}

	if err := os.MkdirAll(m.uploadsDir(), 0o750); err != nil {
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		return UploadSession{}, fmt.Errorf("create uploads base dir: %w", err)
	}
	if err := assertRealDir(m.uploadsDir()); err != nil {
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		return UploadSession{}, err
	}
	sessionDir := m.uploadSessionDir(uploadID)
	if err := os.Mkdir(sessionDir, 0o750); err != nil {
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		return UploadSession{}, fmt.Errorf("create upload session dir: %w", err)
	}
	partPath := m.uploadPartPath(uploadID)
	partFile, err := os.OpenFile(partPath, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o640)
	if err != nil {
		_ = os.RemoveAll(sessionDir)
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		return UploadSession{}, fmt.Errorf("create upload staging file: %w", err)
	}
	syncErr := partFile.Sync()
	closeErr := partFile.Close()
	if syncErr != nil || closeErr != nil {
		_ = os.RemoveAll(sessionDir)
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		if syncErr != nil {
			return UploadSession{}, fmt.Errorf("sync upload staging file: %w", syncErr)
		}
		return UploadSession{}, fmt.Errorf("close upload staging file: %w", closeErr)
	}
	if err := syncDir(sessionDir); err != nil {
		_ = os.RemoveAll(sessionDir)
		_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
		return UploadSession{}, err
	}

	return UploadSession{
		ID:             uploadID,
		OwnerID:        req.OwnerID,
		ShareID:        req.ShareID,
		DestRelPath:    destRel,
		Filename:       req.Filename,
		TotalSize:      req.TotalSize,
		ChunkSize:      chunkSize,
		TotalChunks:    totalChunks,
		ReceivedChunks: []int{},
		ExpiresAt:      expiresAt,
	}, nil
}

func (m *Manager) GetUploadSession(ctx context.Context, uploadID string) (UploadSession, error) {
	if err := ctx.Err(); err != nil {
		return UploadSession{}, err
	}
	rec, err := m.loadActiveUploadSession(ctx, uploadID)
	if err != nil {
		return UploadSession{}, err
	}
	return rec.UploadSession, nil
}

func (m *Manager) WriteChunk(ctx context.Context, uploadID string, index int, r io.Reader) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if r == nil {
		return 0, fmt.Errorf("%w: nil chunk reader", ErrInvalidChunk)
	}
	if index < 0 {
		return 0, fmt.Errorf("%w: chunk index must be non-negative", ErrInvalidChunk)
	}

	rec, err := m.loadActiveUploadSession(ctx, uploadID)
	if err != nil {
		return 0, err
	}
	if rec.TotalChunks <= 0 || index >= rec.TotalChunks {
		return 0, fmt.Errorf("%w: chunk index %d out of range [0, %d)", ErrInvalidChunk, index, rec.TotalChunks)
	}

	expectedSize := expectedChunkSize(rec.TotalSize, rec.ChunkSize, index)
	if err := assertRealDir(m.uploadsDir()); err != nil {
		return 0, err
	}
	sessionDir := m.uploadSessionDir(uploadID)
	if err := assertRealDir(sessionDir); err != nil {
		return 0, err
	}

	unlockChunk := m.lockChunk(uploadID, index)
	defer unlockChunk()

	partPath := m.uploadPartPath(uploadID)
	f, err := openRegularFileReadWrite(partPath, os.O_WRONLY)
	if err != nil {
		return 0, fmt.Errorf("open upload staging file: %w", err)
	}

	ow := io.NewOffsetWriter(f, int64(index)*rec.ChunkSize)
	written, copyErr := io.Copy(ow, io.LimitReader(r, expectedSize))
	var extra [1]byte
	nExtra := 0
	var extraErr error
	if copyErr == nil && written == expectedSize {
		nExtra, extraErr = r.Read(extra[:])
	}
	if copyErr != nil {
		_ = f.Close()
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("stream chunk %d: %w", index, copyErr)
	}
	if written != expectedSize {
		_ = f.Close()
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("%w: chunk %d size %d does not match expected %d", ErrInvalidChunk, index, written, expectedSize)
	}
	if nExtra > 0 {
		_ = f.Close()
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("%w: chunk %d exceeds expected size %d", ErrInvalidChunk, index, expectedSize)
	}
	if extraErr != nil && !errors.Is(extraErr, io.EOF) {
		_ = f.Close()
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("stream chunk %d trailing check: %w", index, extraErr)
	}

	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("sync chunk %d: %w", index, err)
	}
	if err := f.Close(); err != nil {
		_ = m.invalidateReceivedChunk(ctx, uploadID, index)
		return 0, fmt.Errorf("close chunk %d: %w", index, err)
	}

	err = m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		var rawChunks, expiresAt string
		if err := conn.QueryRowContext(
			ctx,
			`SELECT received_chunks, expires_at FROM upload_sessions WHERE id = ?`,
			uploadID,
		).Scan(&rawChunks, &expiresAt); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("read upload session chunks: %w", err)
		}
		if isUploadExpired(expiresAt, time.Now().UTC()) {
			return ErrNotFound
		}

		chunks, err := parseReceivedChunks(rawChunks)
		if err != nil {
			return err
		}
		chunks = addSortedUnique(chunks, index)
		encoded, err := json.Marshal(chunks)
		if err != nil {
			return fmt.Errorf("encode received chunks: %w", err)
		}

		if _, err := conn.ExecContext(
			ctx,
			`UPDATE upload_sessions SET received_chunks = ? WHERE id = ?`,
			string(encoded), uploadID,
		); err != nil {
			return fmt.Errorf("update received chunks: %w", err)
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return written, nil
}

func (m *Manager) CompleteUpload(ctx context.Context, uploadID string) (string, int64, error) {
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	if err := ValidateEntryName(uploadID); err != nil {
		return "", 0, fmt.Errorf("%w: invalid upload id", ErrInvalidPath)
	}
	unlockUpload := m.lockUpload(uploadID)
	defer unlockUpload()

	rec, err := m.loadActiveUploadSession(ctx, uploadID)
	if err != nil {
		return "", 0, err
	}
	if !hasAllChunks(rec.ReceivedChunks, rec.TotalChunks) {
		return "", 0, ErrUploadIncomplete
	}

	destRel, err := CleanRelPath(rec.DestRelPath)
	if err != nil {
		return "", 0, err
	}
	if err := ValidateEntryName(rec.Filename); err != nil {
		return "", 0, err
	}

	sessionDir := m.uploadSessionDir(uploadID)
	if err := assertRealDir(m.uploadsDir()); err != nil {
		return "", 0, err
	}
	if err := assertRealDir(sessionDir); err != nil {
		return "", 0, err
	}

	partPath := m.uploadPartPath(uploadID)
	partFile, err := openRegularFileReadWrite(partPath, os.O_RDONLY)
	if err != nil {
		return "", 0, err
	}
	partInfo, err := partFile.Stat()
	if err != nil {
		_ = partFile.Close()
		return "", 0, fmt.Errorf("stat upload staging file: %w", err)
	}
	if partInfo.Size() != rec.TotalSize {
		_ = partFile.Close()
		return "", 0, fmt.Errorf("%w: staged size %d does not match expected %d", ErrInvalidChunk, partInfo.Size(), rec.TotalSize)
	}

	hasher := sha256.New()
	written, copyErr := io.Copy(hasher, io.LimitReader(partFile, rec.TotalSize+1))
	closeErr := partFile.Close()
	if copyErr != nil {
		return "", 0, fmt.Errorf("verify upload staging file: %w", copyErr)
	}
	if closeErr != nil {
		return "", 0, fmt.Errorf("close upload staging file: %w", closeErr)
	}
	if written != rec.TotalSize {
		return "", 0, fmt.Errorf("%w: staged size %d does not match expected %d", ErrInvalidChunk, written, rec.TotalSize)
	}
	if rec.ExpectedSHA256 != "" {
		gotHex := hex.EncodeToString(hasher.Sum(nil))
		if !strings.EqualFold(gotHex, rec.ExpectedSHA256) {
			// Delete the session and staging file immediately so callers cannot replay /complete to re-hash large files.
			_, _ = m.db.SQL().ExecContext(context.Background(), `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
			_ = m.removeUploadDirSafe(uploadID)
			return "", 0, fmt.Errorf("%w: expected %s, got %s", ErrChecksumMismatch, strings.ToLower(rec.ExpectedSHA256), gotHex)
		}
	}

	root, userDir, err := m.OpenUserRoot(rec.OwnerID)
	if err != nil {
		return "", 0, err
	}
	defer root.Close()

	destInfo, err := lstatNoSymlink(root, destRel)
	if err != nil {
		return "", 0, err
	}
	if !destInfo.IsDir() {
		return "", 0, fmt.Errorf("%w: destination is not a directory", ErrInvalidPath)
	}

	var finalRel string
	cleanupRel := ""
	defer func() {
		if cleanupRel != "" {
			_ = root.Remove(toOSPath(cleanupRel))
		}
	}()

	if err := func() error {
		unlock := m.lockOwnerRename(rec.OwnerID)
		defer unlock()

		uniqueName, err := m.ResolveUniqueName(root, destRel, rec.Filename)
		if err != nil {
			return err
		}
		finalRel = joinRel(destRel, uniqueName)
		if err := ensureNoSymlinkAncestors(root, finalRel); err != nil {
			return err
		}
		if err := assertRealDir(userDir); err != nil {
			return err
		}
		finalAbs := filepath.Join(userDir, filepath.FromSlash(finalRel))
		if err := os.Rename(partPath, finalAbs); err != nil {
			return mapRootErr(err)
		}
		cleanupRel = finalRel
		return nil
	}(); err != nil {
		return "", 0, err
	}

	destAbs := filepath.Join(userDir, filepath.FromSlash(destRel))
	if err := syncDir(destAbs); err != nil {
		return "", 0, err
	}

	nowStr := time.Now().UTC().Format(time.RFC3339)
	err = m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		res, err := conn.ExecContext(
			ctx,
			`DELETE FROM upload_sessions WHERE id = ? AND expires_at > ?`,
			uploadID, nowStr,
		)
		if err != nil {
			return fmt.Errorf("delete completed upload session: %w", err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("check deleted upload session rows: %w", err)
		}
		if affected == 0 {
			return ErrNotFound
		}

		if _, err := conn.ExecContext(
			ctx,
			`UPDATE users SET used_bytes = MAX(0, used_bytes + ?), updated_at = ? WHERE id = ?`,
			written, nowStr, rec.OwnerID,
		); err != nil {
			return fmt.Errorf("increment user used_bytes: %w", err)
		}

		if rec.ShareID != "" {
			if _, err := conn.ExecContext(
				ctx,
				`UPDATE shares SET uploaded_bytes = uploaded_bytes + ? WHERE id = ?`,
				written, rec.ShareID,
			); err != nil {
				return fmt.Errorf("increment share uploaded_bytes: %w", err)
			}
		}
		return nil
	})
	if err != nil {
		return "", 0, err
	}
	cleanupRel = ""

	// Do not turn an already-committed upload into a 500 error if temp dir cleanup fails.
	if err := m.removeUploadDirSafe(uploadID); err != nil {
		log.Printf("cleanup upload dir %s after commit: %v", uploadID, err)
	}
	return finalRel, written, nil
}

func (m *Manager) AbortUpload(ctx context.Context, uploadID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := ValidateEntryName(uploadID); err != nil {
		return fmt.Errorf("%w: invalid upload id", ErrInvalidPath)
	}
	unlockUpload := m.lockUpload(uploadID)
	defer unlockUpload()

	res, err := m.db.SQL().ExecContext(ctx, `DELETE FROM upload_sessions WHERE id = ?`, uploadID)
	if err != nil {
		return fmt.Errorf("delete upload session: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check aborted upload rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	if err := m.removeUploadDirSafe(uploadID); err != nil {
		return err
	}
	return nil
}

func (m *Manager) CleanupExpiredUploads(ctx context.Context) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339)
	idleCutoff := now.Add(-idleUploadSessionTTL).Format(time.RFC3339)

	rows, err := m.db.SQL().QueryContext(
		ctx,
		`SELECT id FROM upload_sessions WHERE expires_at <= ? OR (received_chunks = '[]' AND created_at <= ?)`,
		nowStr, idleCutoff,
	)
	if err != nil {
		return 0, fmt.Errorf("query expired uploads: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan expired upload id: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate expired uploads: %w", err)
	}
	rows.Close()

	removed := 0
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return removed, err
		}
		if err := ValidateEntryName(id); err != nil {
			return removed, fmt.Errorf("%w: invalid expired upload id", ErrInvalidPath)
		}
		// Re-check expiry/idle state inside DELETE so a session receiving chunk 0 right at 30m is spared.
		res, err := m.db.SQL().ExecContext(
			ctx,
			`DELETE FROM upload_sessions WHERE id = ? AND (expires_at <= ? OR (received_chunks = '[]' AND created_at <= ?))`,
			id, nowStr, idleCutoff,
		)
		if err != nil {
			return removed, fmt.Errorf("delete expired upload %s: %w", id, err)
		}
		if affected, _ := res.RowsAffected(); affected == 0 {
			continue
		}
		if err := m.removeUploadDirSafe(id); err != nil {
			return removed, err
		}
		removed++
	}

	orphans, err := m.cleanupOrphanUploadDirs(ctx, now)
	if err != nil {
		return removed + orphans, err
	}
	staleTmps, tmpErr := m.cleanupStaleAssemblyTmpFiles(ctx, now)
	return removed + orphans + staleTmps, tmpErr
}

func (m *Manager) cleanupStaleAssemblyTmpFiles(ctx context.Context, now time.Time) (int, error) {
	usersBase := filepath.Join(m.dataDir, "files", "users")
	info, err := os.Lstat(usersBase)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, fmt.Errorf("stat users base dir: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return 0, nil
	}

	removed := 0
	stack := []string{usersBase}
	for len(stack) > 0 {
		if err := ctx.Err(); err != nil {
			return removed, err
		}
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		entries, err := os.ReadDir(cur)
		if err != nil {
			return removed, fmt.Errorf("read dir during stale tmp cleanup: %w", err)
		}
		for _, entry := range entries {
			mode := entry.Type()
			if mode&os.ModeSymlink != 0 {
				continue
			}
			full := filepath.Join(cur, entry.Name())
			if mode.IsDir() {
				stack = append(stack, full)
				continue
			}
			if !mode.IsRegular() {
				continue
			}
			name := entry.Name()
			if !strings.HasPrefix(name, ".satchel-upload-") || !strings.HasSuffix(name, ".tmp") {
				continue
			}
			fInfo, err := entry.Info()
			if err != nil || now.Sub(fInfo.ModTime()) < uploadSessionTTL {
				continue
			}
			if err := os.Remove(full); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return removed, fmt.Errorf("remove stale upload tmp %s: %w", full, err)
			}
			removed++
		}
	}
	return removed, nil
}

func (m *Manager) cleanupOrphanUploadDirs(ctx context.Context, now time.Time) (int, error) {
	base := m.uploadsDir()
	info, err := os.Lstat(base)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, fmt.Errorf("stat uploads dir: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return 0, fmt.Errorf("%w: uploads dir is not a real directory", ErrInvalidPath)
	}

	entries, err := os.ReadDir(base)
	if err != nil {
		return 0, fmt.Errorf("read uploads dir: %w", err)
	}
	removed := 0
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return removed, err
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.IsDir() {
			continue
		}
		name := entry.Name()
		if ValidateEntryName(name) != nil {
			continue
		}
		dirInfo, err := entry.Info()
		if err != nil || now.Sub(dirInfo.ModTime()) < uploadSessionTTL {
			continue
		}
		var exists int
		err = m.db.SQL().QueryRowContext(ctx, `SELECT 1 FROM upload_sessions WHERE id = ?`, name).Scan(&exists)
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return removed, fmt.Errorf("check orphan upload %s: %w", name, err)
		}
		if err := os.RemoveAll(filepath.Join(base, name)); err != nil {
			return removed, fmt.Errorf("remove orphan upload dir %s: %w", name, err)
		}
		removed++
	}
	return removed, nil
}

func (m *Manager) removeUploadDirSafe(uploadID string) error {
	base := m.uploadsDir()
	info, err := os.Lstat(base)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("stat uploads dir: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("%w: uploads dir is not a real directory", ErrInvalidPath)
	}
	if err := os.RemoveAll(filepath.Join(base, uploadID)); err != nil {
		return fmt.Errorf("remove upload temp dir %s: %w", uploadID, err)
	}
	return nil
}

func (m *Manager) loadActiveUploadSession(ctx context.Context, uploadID string) (uploadSessionRecord, error) {
	if err := ValidateEntryName(uploadID); err != nil {
		return uploadSessionRecord{}, fmt.Errorf("%w: invalid upload id", ErrInvalidPath)
	}

	var rec uploadSessionRecord
	var shareID, expectedSHA, rawChunks sql.NullString
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, owner_id, share_id, dest_rel_path, filename, total_size, chunk_size,
		        total_chunks, received_chunks, expected_sha256, expires_at
		 FROM upload_sessions WHERE id = ?`,
		uploadID,
	).Scan(
		&rec.ID,
		&rec.OwnerID,
		&shareID,
		&rec.DestRelPath,
		&rec.Filename,
		&rec.TotalSize,
		&rec.ChunkSize,
		&rec.TotalChunks,
		&rawChunks,
		&expectedSHA,
		&rec.ExpiresAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return uploadSessionRecord{}, ErrNotFound
		}
		return uploadSessionRecord{}, fmt.Errorf("lookup upload session: %w", err)
	}
	if isUploadExpired(rec.ExpiresAt, time.Now().UTC()) {
		return uploadSessionRecord{}, ErrNotFound
	}
	if shareID.Valid {
		rec.ShareID = shareID.String
	}
	if expectedSHA.Valid {
		rec.ExpectedSHA256 = expectedSHA.String
	}
	chunks, err := parseReceivedChunks(rawChunks.String)
	if err != nil {
		return uploadSessionRecord{}, err
	}
	rec.ReceivedChunks = chunks
	return rec, nil
}

func (m *Manager) withImmediateTx(ctx context.Context, fn func(conn *sql.Conn) error) error {
	conn, err := m.db.SQL().Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire sqlite conn: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return fmt.Errorf("begin immediate tx: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	if err := fn(conn); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return fmt.Errorf("commit tx: %w", err)
	}
	committed = true
	return nil
}

func resolveEffectiveQuota(ctx context.Context, conn *sql.Conn, reqLimit *int64) (int64, error) {
	if reqLimit != nil {
		return *reqLimit, nil
	}
	var raw string
	err := conn.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'default_quota_bytes'`).Scan(&raw)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return -1, nil
		}
		return 0, fmt.Errorf("read default_quota_bytes: %w", err)
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return -1, nil
	}
	val, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("parse default_quota_bytes %q: %w", raw, err)
	}
	return val, nil
}

func exceedsCap(capVal, current, reserved, incoming int64) bool {
	if capVal < 0 {
		return false
	}
	if current > capVal || reserved > capVal-current {
		return true
	}
	return incoming > capVal-current-reserved
}

func calcTotalChunks(totalSize, chunkSize int64) (int, error) {
	if totalSize == 0 {
		return 0, nil
	}
	chunks := totalSize / chunkSize
	if totalSize%chunkSize != 0 {
		chunks++
	}
	if chunks > int64(math.MaxInt) {
		return 0, fmt.Errorf("%w: total chunk count overflows int", ErrInvalidChunk)
	}
	return int(chunks), nil
}

func expectedChunkSize(totalSize, chunkSize int64, index int) int64 {
	remaining := totalSize - int64(index)*chunkSize
	if remaining > chunkSize {
		return chunkSize
	}
	return remaining
}

func openRegularFileReadWrite(path string, flag int) (*os.File, error) {
	info, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ErrUploadIncomplete
		}
		return nil, fmt.Errorf("stat upload staging file: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: upload staging file is not a regular file", ErrInvalidPath)
	}
	f, err := os.OpenFile(path, flag, 0)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ErrUploadIncomplete
		}
		return nil, fmt.Errorf("open upload staging file: %w", err)
	}
	fInfo, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("stat open upload staging file: %w", err)
	}
	if fInfo.Mode()&os.ModeSymlink != 0 || !fInfo.Mode().IsRegular() || !os.SameFile(info, fInfo) {
		_ = f.Close()
		return nil, fmt.Errorf("%w: upload staging file changed while opening", ErrInvalidPath)
	}
	return f, nil
}

func (m *Manager) invalidateReceivedChunk(ctx context.Context, uploadID string, index int) error {
	return m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		var rawChunks string
		if err := conn.QueryRowContext(
			ctx,
			`SELECT received_chunks FROM upload_sessions WHERE id = ?`,
			uploadID,
		).Scan(&rawChunks); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		chunks, err := parseReceivedChunks(rawChunks)
		if err != nil {
			return err
		}
		filtered := removeChunkIndex(chunks, index)
		if len(filtered) == len(chunks) {
			return nil
		}
		encoded, err := json.Marshal(filtered)
		if err != nil {
			return err
		}
		_, err = conn.ExecContext(
			ctx,
			`UPDATE upload_sessions SET received_chunks = ? WHERE id = ?`,
			string(encoded), uploadID,
		)
		return err
	})
}

func removeChunkIndex(chunks []int, index int) []int {
	i := sort.SearchInts(chunks, index)
	if i >= len(chunks) || chunks[i] != index {
		return chunks
	}
	out := make([]int, 0, len(chunks)-1)
	out = append(out, chunks[:i]...)
	out = append(out, chunks[i+1:]...)
	return out
}

func parseReceivedChunks(raw string) ([]int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []int{}, nil
	}
	var chunks []int
	if err := json.Unmarshal([]byte(raw), &chunks); err != nil {
		return nil, fmt.Errorf("parse received chunks: %w", err)
	}
	if chunks == nil {
		return []int{}, nil
	}
	sort.Ints(chunks)
	return chunks, nil
}

func addSortedUnique(chunks []int, index int) []int {
	i := sort.SearchInts(chunks, index)
	if i < len(chunks) && chunks[i] == index {
		return chunks
	}
	chunks = append(chunks, 0)
	copy(chunks[i+1:], chunks[i:])
	chunks[i] = index
	return chunks
}

func hasAllChunks(received []int, totalChunks int) bool {
	if totalChunks == 0 {
		return true
	}
	if totalChunks < 0 || len(received) < totalChunks {
		return false
	}
	expected := 0
	for _, idx := range received {
		if idx < expected {
			continue
		}
		if idx != expected {
			return false
		}
		expected++
		if expected == totalChunks {
			return true
		}
	}
	return expected == totalChunks
}

func isUploadExpired(expiresAt string, now time.Time) bool {
	t, err := time.Parse(time.RFC3339, expiresAt)
	if err != nil {
		return true
	}
	return !t.After(now)
}

func nullableString(s string) any {
	if s == "" {
		return nil
	}
	return s
}
