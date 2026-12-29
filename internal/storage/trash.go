package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type TrashItem struct {
	ID              string  `json:"id"`
	OwnerID         string  `json:"owner_id"`
	OriginalRelPath string  `json:"original_rel_path"`
	OriginalName    string  `json:"original_name"`
	Kind            string  `json:"kind"`
	SizeBytes       int64   `json:"size_bytes"`
	DeletedByUserID *string `json:"deleted_by_user_id"`
	DeletedAt       string  `json:"deleted_at"`
	PurgeAfter      string  `json:"purge_after"`
}

func (m *Manager) trashDir() string {
	return filepath.Join(m.dataDir, "trash")
}

func (m *Manager) ListTrash(ctx context.Context, ownerID string) ([]TrashItem, error) {
	rows, err := m.db.SQL().QueryContext(
		ctx,
		`SELECT id, owner_id, original_rel_path, original_name, kind, size_bytes, deleted_by_user_id, deleted_at, purge_after
		 FROM trash_items
		 WHERE owner_id = ?
		 ORDER BY deleted_at DESC, id DESC`,
		ownerID,
	)
	if err != nil {
		return nil, fmt.Errorf("list trash: %w", err)
	}
	defer rows.Close()

	items := make([]TrashItem, 0)
	for rows.Next() {
		var item TrashItem
		var deletedBy sql.NullString
		if err := rows.Scan(
			&item.ID, &item.OwnerID, &item.OriginalRelPath, &item.OriginalName,
			&item.Kind, &item.SizeBytes, &deletedBy, &item.DeletedAt, &item.PurgeAfter,
		); err != nil {
			return nil, fmt.Errorf("scan trash item: %w", err)
		}
		if deletedBy.Valid {
			v := deletedBy.String
			item.DeletedByUserID = &v
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate trash: %w", err)
	}
	return items, nil
}

func (m *Manager) MoveToTrash(ctx context.Context, ownerID, relPath, deletedByUserID string, retentionDays int) (TrashItem, int64, error) {
	if err := ctx.Err(); err != nil {
		return TrashItem{}, 0, err
	}
	rel, err := CleanRelPath(relPath)
	if err != nil {
		return TrashItem{}, 0, err
	}
	if rel == "" {
		return TrashItem{}, 0, fmt.Errorf("%w: cannot trash root directory", ErrInvalidPath)
	}
	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return TrashItem{}, 0, err
	}
	defer root.Close()

	srcInfo, err := lstatNoSymlink(root, rel)
	if err != nil {
		return TrashItem{}, 0, err
	}
	kind := "file"
	sizeBytes := srcInfo.Size()
	if srcInfo.IsDir() {
		kind = "dir"
		sizeBytes, err = calcTreeSize(root, rel)
		if err != nil {
			return TrashItem{}, 0, err
		}
	}

	if err := os.MkdirAll(m.trashDir(), 0o750); err != nil {
		return TrashItem{}, 0, fmt.Errorf("create trash dir: %w", err)
	}
	if err := assertRealDir(userDir); err != nil {
		return TrashItem{}, 0, err
	}
	if err := assertRealDir(m.trashDir()); err != nil {
		return TrashItem{}, 0, err
	}
	trashID, err := randomHex(16)
	if err != nil {
		return TrashItem{}, 0, err
	}

	srcAbs := filepath.Join(userDir, filepath.FromSlash(rel))
	dstAbs := filepath.Join(m.trashDir(), trashID)
	if err := movePath(srcAbs, dstAbs); err != nil {
		return TrashItem{}, 0, fmt.Errorf("move to trash: %w", err)
	}

	if retentionDays < 0 {
		retentionDays = 30
	}
	now := time.Now().UTC()
	deletedAt := now.Format(time.RFC3339)
	purgeAfter := now.Add(time.Duration(retentionDays) * 24 * time.Hour).Format(time.RFC3339)

	var deletedByVal any
	var deletedByPtr *string
	if deletedByUserID != "" {
		v := deletedByUserID
		deletedByVal = v
		deletedByPtr = &v
	}

	origName := baseOfRel(rel)
	_, err = m.db.SQL().ExecContext(
		ctx,
		`INSERT INTO trash_items (id, owner_id, original_rel_path, original_name, kind, size_bytes, deleted_by_user_id, deleted_at, purge_after)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		trashID, ownerID, rel, origName, kind, sizeBytes, deletedByVal, deletedAt, purgeAfter,
	)
	if err != nil {
		_ = movePath(dstAbs, srcAbs)
		return TrashItem{}, 0, fmt.Errorf("insert trash record: %w", err)
	}

	item := TrashItem{
		ID:              trashID,
		OwnerID:         ownerID,
		OriginalRelPath: rel,
		OriginalName:    origName,
		Kind:            kind,
		SizeBytes:       sizeBytes,
		DeletedByUserID: deletedByPtr,
		DeletedAt:       deletedAt,
		PurgeAfter:      purgeAfter,
	}
	return item, sizeBytes, nil
}

func (m *Manager) RestoreTrash(ctx context.Context, ownerID, trashID string) (string, int64, error) {
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	if err := ValidateEntryName(trashID); err != nil {
		return "", 0, err
	}

	var origRel, origName string
	var sizeBytes int64
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT original_rel_path, original_name, size_bytes FROM trash_items WHERE id = ? AND owner_id = ?`,
		trashID, ownerID,
	).Scan(&origRel, &origName, &sizeBytes)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", 0, ErrNotFound
		}
		return "", 0, fmt.Errorf("lookup trash item: %w", err)
	}

	cleanOrig, err := CleanRelPath(origRel)
	if err != nil {
		return "", 0, err
	}
	if err := ValidateEntryName(origName); err != nil {
		return "", 0, err
	}

	trashPath := filepath.Join(m.trashDir(), trashID)
	trashInfo, err := os.Lstat(trashPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", 0, ErrNotFound
		}
		return "", 0, fmt.Errorf("stat trash blob: %w", err)
	}
	if trashInfo.Mode()&os.ModeSymlink != 0 {
		return "", 0, fmt.Errorf("%w: trash blob is a symlink", ErrInvalidPath)
	}

	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return "", 0, err
	}
	defer root.Close()

	unlock := m.lockOwnerRename(ownerID)
	defer unlock()

	origParent := parentOfRel(cleanOrig)
	if err := rootMkdirAll(root, origParent); err != nil {
		return "", 0, err
	}
	uniqueName, err := m.ResolveUniqueName(root, origParent, origName)
	if err != nil {
		return "", 0, err
	}
	destRel := joinRel(origParent, uniqueName)
	if err := ensureNoSymlinkAncestors(root, destRel); err != nil {
		return "", 0, err
	}
	if err := assertRealDir(m.trashDir()); err != nil {
		return "", 0, err
	}
	if err := assertRealDir(userDir); err != nil {
		return "", 0, err
	}
	destAbs := filepath.Join(userDir, filepath.FromSlash(destRel))
	if err := movePath(trashPath, destAbs); err != nil {
		return "", 0, fmt.Errorf("restore trash blob: %w", err)
	}

	err = m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		res, err := conn.ExecContext(ctx, `DELETE FROM trash_items WHERE id = ? AND owner_id = ?`, trashID, ownerID)
		if err != nil {
			return fmt.Errorf("delete trash record: %w", err)
		}
		if affected, _ := res.RowsAffected(); affected == 0 {
			return ErrNotFound
		}
		if destRel != cleanOrig && cleanOrig != "" {
			if err := rebindSharesOnRestoreTx(ctx, conn, ownerID, cleanOrig, destRel); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			// Another request already deleted the trash row; remove the restored copy instead of writing back to trashPath.
			_ = rootRemoveAll(root, destRel)
			return "", 0, ErrNotFound
		}
		_ = movePath(destAbs, trashPath)
		return "", 0, err
	}
	return destRel, sizeBytes, nil
}

func (m *Manager) DeleteTrashPermanent(ctx context.Context, ownerID, trashID string) error {
	if err := ValidateEntryName(trashID); err != nil {
		return err
	}
	var exists string
	err := m.db.SQL().QueryRowContext(
		ctx,
		`SELECT id FROM trash_items WHERE id = ? AND owner_id = ?`,
		trashID, ownerID,
	).Scan(&exists)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("lookup trash item: %w", err)
	}

	removed, err := m.removeTrashIDs(ctx, []string{trashID}, ownerID)
	if err != nil {
		return err
	}
	if removed == 0 {
		return ErrNotFound
	}
	return nil
}

func (m *Manager) EmptyTrash(ctx context.Context, ownerID string) (int, error) {
	rows, err := m.db.SQL().QueryContext(ctx, `SELECT id FROM trash_items WHERE owner_id = ?`, ownerID)
	if err != nil {
		return 0, fmt.Errorf("query trash ids: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan trash id: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate trash ids: %w", err)
	}
	rows.Close()

	return m.removeTrashIDs(ctx, ids, ownerID)
}

func (m *Manager) PurgeExpiredTrash(ctx context.Context) (int, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	rows, err := m.db.SQL().QueryContext(ctx, `SELECT id FROM trash_items WHERE purge_after <= ?`, now)
	if err != nil {
		return 0, fmt.Errorf("query expired trash: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan expired trash id: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate expired trash ids: %w", err)
	}
	rows.Close()

	return m.removeTrashIDs(ctx, ids, "")
}

func (m *Manager) removeTrashIDs(ctx context.Context, ids []string, ownerID string) (int, error) {
	removed := 0
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return removed, err
		}
		if err := ValidateEntryName(id); err != nil {
			return removed, err
		}
		if err := os.RemoveAll(filepath.Join(m.trashDir(), id)); err != nil {
			return removed, fmt.Errorf("remove trash blob %s: %w", id, err)
		}

		nowStr := time.Now().UTC().Format(time.RFC3339)
		deleted := false
		txCtx := context.WithoutCancel(ctx)
		err := m.withImmediateTx(txCtx, func(conn *sql.Conn) error {
			var itemOwner, origRel string
			var sizeBytes int64
			var scanErr error
			if ownerID != "" {
				scanErr = conn.QueryRowContext(
					txCtx,
					`SELECT owner_id, original_rel_path, size_bytes FROM trash_items WHERE id = ? AND owner_id = ?`,
					id, ownerID,
				).Scan(&itemOwner, &origRel, &sizeBytes)
			} else {
				scanErr = conn.QueryRowContext(
					txCtx,
					`SELECT owner_id, original_rel_path, size_bytes FROM trash_items WHERE id = ?`,
					id,
				).Scan(&itemOwner, &origRel, &sizeBytes)
			}
			if scanErr != nil {
				if errors.Is(scanErr, sql.ErrNoRows) {
					return nil
				}
				return fmt.Errorf("lookup trash record %s: %w", id, scanErr)
			}

			if _, err := conn.ExecContext(txCtx, `DELETE FROM trash_items WHERE id = ? AND owner_id = ?`, id, itemOwner); err != nil {
				return fmt.Errorf("delete trash record %s: %w", id, err)
			}
			if sizeBytes > 0 {
				if _, err := conn.ExecContext(
					txCtx,
					`UPDATE users SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE id = ?`,
					sizeBytes, nowStr, itemOwner,
				); err != nil {
					return fmt.Errorf("decrement user used_bytes for trash %s: %w", id, err)
				}
			}
			if err := revokeSharesForDeletedPathTx(txCtx, conn, itemOwner, origRel, nowStr); err != nil {
				return err
			}
			deleted = true
			return nil
		})
		if err != nil {
			return removed, err
		}
		if deleted {
			removed++
		}
	}
	return removed, nil
}

var trashLikeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func revokeSharesForDeletedPathTx(ctx context.Context, conn *sql.Conn, ownerID, origRel, nowStr string) error {
	origClean, err := CleanRelPath(origRel)
	if err != nil || origClean == "" {
		return nil
	}
	if _, err := conn.ExecContext(
		ctx,
		`UPDATE shares SET revoked_at = ? WHERE owner_id = ? AND revoked_at IS NULL AND target_rel_path = ?`,
		nowStr, ownerID, origClean,
	); err != nil {
		return fmt.Errorf("revoke exact share for deleted path: %w", err)
	}

	prefix := origClean + "/"
	likePattern := trashLikeEscaper.Replace(prefix) + "%"
	rows, err := conn.QueryContext(
		ctx,
		`SELECT id, target_rel_path FROM shares WHERE owner_id = ? AND revoked_at IS NULL AND target_rel_path LIKE ? ESCAPE '\'`,
		ownerID, likePattern,
	)
	if err != nil {
		return fmt.Errorf("query child shares for deleted path: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id, target string
		if err := rows.Scan(&id, &target); err != nil {
			rows.Close()
			return fmt.Errorf("scan child share for deleted path: %w", err)
		}
		// SQLite LIKE is case-insensitive for ASCII; verify exact prefix before revoking.
		if !strings.HasPrefix(target, prefix) {
			continue
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate child shares for deleted path: %w", err)
	}
	rows.Close()

	for _, id := range ids {
		if _, err := conn.ExecContext(
			ctx,
			`UPDATE shares SET revoked_at = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL`,
			nowStr, id, ownerID,
		); err != nil {
			return fmt.Errorf("revoke child share %s: %w", id, err)
		}
	}
	return nil
}

func rebindSharesOnRestoreTx(ctx context.Context, conn *sql.Conn, ownerID, oldRel, newRel string) error {
	if _, err := conn.ExecContext(
		ctx,
		`UPDATE shares SET target_rel_path = ? WHERE owner_id = ? AND revoked_at IS NULL AND target_rel_path = ?`,
		newRel, ownerID, oldRel,
	); err != nil {
		return fmt.Errorf("rebind exact share on restore: %w", err)
	}

	prefix := oldRel + "/"
	likePattern := trashLikeEscaper.Replace(prefix) + "%"
	rows, err := conn.QueryContext(
		ctx,
		`SELECT id, target_rel_path FROM shares WHERE owner_id = ? AND revoked_at IS NULL AND target_rel_path LIKE ? ESCAPE '\'`,
		ownerID, likePattern,
	)
	if err != nil {
		return fmt.Errorf("query child shares on restore: %w", err)
	}
	type pathUpdate struct {
		id      string
		newPath string
	}
	var updates []pathUpdate
	for rows.Next() {
		var id, target string
		if err := rows.Scan(&id, &target); err != nil {
			rows.Close()
			return fmt.Errorf("scan child share on restore: %w", err)
		}
		if !strings.HasPrefix(target, prefix) {
			continue
		}
		updates = append(updates, pathUpdate{
			id:      id,
			newPath: newRel + strings.TrimPrefix(target, oldRel),
		})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate child shares on restore: %w", err)
	}
	rows.Close()

	for _, upd := range updates {
		if _, err := conn.ExecContext(
			ctx,
			`UPDATE shares SET target_rel_path = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL`,
			upd.newPath, upd.id, ownerID,
		); err != nil {
			return fmt.Errorf("rebind child share %s on restore: %w", upd.id, err)
		}
	}
	return nil
}

func movePath(src, dst string) error {
	err := os.Rename(src, dst)
	if err == nil {
		return nil
	}
	if !errors.Is(err, syscall.EXDEV) {
		return err
	}
	if err := copyPath(src, dst); err != nil {
		_ = os.RemoveAll(dst)
		return err
	}
	return os.RemoveAll(src)
}

func copyPath(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: refusing to copy symlink", ErrInvalidPath)
	}
	if info.IsDir() {
		if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := copyPath(filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm())
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}
