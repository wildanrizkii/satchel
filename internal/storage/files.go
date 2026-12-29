package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	defaultSearchLimit   = 500
	defaultSearchTimeout = 5 * time.Second
)

type FileEntry struct {
	Name     string `json:"name"`
	RelPath  string `json:"rel_path"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size"`
	ModTime  string `json:"mod_time"`
	MimeType string `json:"mime_type"`
}

func (m *Manager) List(ctx context.Context, ownerID, relPath, sortBy, sortDir string) ([]FileEntry, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	rel, err := CleanRelPath(relPath)
	if err != nil {
		return nil, err
	}
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	if _, err := lstatNoSymlink(root, rel); err != nil {
		return nil, err
	}
	dirEntries, err := readDirEntries(root, rel)
	if err != nil {
		return nil, err
	}

	type sortableEntry struct {
		entry   FileEntry
		modTime time.Time
	}
	items := make([]sortableEntry, 0, len(dirEntries))
	for _, de := range dirEntries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		mode := de.Type()
		if mode&os.ModeSymlink != 0 || (!mode.IsDir() && !mode.IsRegular()) {
			continue
		}
		info, err := de.Info()
		if err != nil {
			return nil, mapRootErr(err)
		}
		items = append(items, sortableEntry{
			entry:   buildFileEntry(de.Name(), joinRel(rel, de.Name()), info),
			modTime: info.ModTime(),
		})
	}

	switch sortBy {
	case "size", "modtime", "name":
	default:
		sortBy = "name"
	}
	desc := strings.EqualFold(sortDir, "desc")

	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.entry.Kind != b.entry.Kind {
			return a.entry.Kind == "dir"
		}
		var cmp int
		switch sortBy {
		case "size":
			switch {
			case a.entry.Size < b.entry.Size:
				cmp = -1
			case a.entry.Size > b.entry.Size:
				cmp = 1
			}
		case "modtime":
			switch {
			case a.modTime.Before(b.modTime):
				cmp = -1
			case a.modTime.After(b.modTime):
				cmp = 1
			}
		}
		if cmp == 0 {
			al, bl := strings.ToLower(a.entry.Name), strings.ToLower(b.entry.Name)
			switch {
			case al < bl:
				cmp = -1
			case al > bl:
				cmp = 1
			case a.entry.Name < b.entry.Name:
				cmp = -1
			case a.entry.Name > b.entry.Name:
				cmp = 1
			}
		}
		if desc {
			return cmp > 0
		}
		return cmp < 0
	})

	out := make([]FileEntry, len(items))
	for i, it := range items {
		out[i] = it.entry
	}
	return out, nil
}

func (m *Manager) Stat(ctx context.Context, ownerID, relPath string) (FileEntry, error) {
	if err := ctx.Err(); err != nil {
		return FileEntry{}, err
	}
	rel, err := CleanRelPath(relPath)
	if err != nil {
		return FileEntry{}, err
	}
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return FileEntry{}, err
	}
	defer root.Close()

	info, err := lstatNoSymlink(root, rel)
	if err != nil {
		return FileEntry{}, err
	}
	if rel == "" {
		return FileEntry{
			Name:    "",
			RelPath: "",
			Kind:    "dir",
			ModTime: info.ModTime().UTC().Format(time.RFC3339),
		}, nil
	}
	return buildFileEntry(baseOfRel(rel), rel, info), nil
}

func (m *Manager) Mkdir(ctx context.Context, ownerID, parentRel, name string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	parent, err := CleanRelPath(parentRel)
	if err != nil {
		return "", err
	}
	if err := ValidateEntryName(name); err != nil {
		return "", err
	}
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return "", err
	}
	defer root.Close()

	pInfo, err := lstatNoSymlink(root, parent)
	if err != nil {
		return "", err
	}
	if !pInfo.IsDir() {
		return "", fmt.Errorf("%w: parent is not a directory", ErrInvalidPath)
	}
	target := joinRel(parent, name)
	if err := root.Mkdir(toOSPath(target), 0o750); err != nil {
		return "", mapRootErr(err)
	}
	return target, nil
}

func (m *Manager) Rename(ctx context.Context, ownerID, relPath, newName string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	rel, err := CleanRelPath(relPath)
	if err != nil {
		return "", err
	}
	if rel == "" {
		return "", fmt.Errorf("%w: cannot rename root directory", ErrInvalidPath)
	}
	if err := ValidateEntryName(newName); err != nil {
		return "", err
	}
	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return "", err
	}
	defer root.Close()

	unlock := m.lockOwnerRename(ownerID)
	defer unlock()

	srcInfo, err := lstatNoSymlink(root, rel)
	if err != nil {
		return "", err
	}
	newRel := joinRel(parentOfRel(rel), newName)
	if newRel == rel {
		return newRel, nil
	}
	if dstInfo, err := root.Lstat(toOSPath(newRel)); err == nil {
		// Allow case-only renames on case-insensitive filesystems, not hardlinks.
		if !os.SameFile(srcInfo, dstInfo) || !strings.EqualFold(baseOfRel(rel), newName) {
			return "", ErrConflict
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", mapRootErr(err)
	}

	if err := rootRename(root, userDir, rel, newRel); err != nil {
		return "", mapRootErr(err)
	}
	return newRel, nil
}

func (m *Manager) Move(ctx context.Context, ownerID, srcRel, destDirRel string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	src, err := CleanRelPath(srcRel)
	if err != nil {
		return "", err
	}
	if src == "" {
		return "", fmt.Errorf("%w: cannot move root directory", ErrInvalidPath)
	}
	destDir, err := CleanRelPath(destDirRel)
	if err != nil {
		return "", err
	}
	root, userDir, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return "", err
	}
	defer root.Close()

	unlock := m.lockOwnerRename(ownerID)
	defer unlock()

	srcInfo, err := lstatNoSymlink(root, src)
	if err != nil {
		return "", err
	}
	destInfo, err := lstatNoSymlink(root, destDir)
	if err != nil {
		return "", err
	}
	if !destInfo.IsDir() {
		return "", fmt.Errorf("%w: destination is not a directory", ErrInvalidPath)
	}
	if srcInfo.IsDir() {
		intoSelf, err := isSameOrDescendant(root, src, srcInfo, destDir)
		if err != nil {
			return "", err
		}
		if intoSelf {
			return "", ErrMoveIntoSelf
		}
	}

	dstRel := joinRel(destDir, baseOfRel(src))
	if dstRel == src {
		return dstRel, nil
	}
	if _, err := root.Lstat(toOSPath(dstRel)); err == nil {
		return "", ErrConflict
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", mapRootErr(err)
	}

	if err := rootRename(root, userDir, src, dstRel); err != nil {
		return "", mapRootErr(err)
	}
	return dstRel, nil
}

func (m *Manager) Copy(ctx context.Context, ownerID, srcRel, destDirRel string) (string, int64, error) {
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	src, err := CleanRelPath(srcRel)
	if err != nil {
		return "", 0, err
	}
	if src == "" {
		return "", 0, fmt.Errorf("%w: cannot copy root directory", ErrInvalidPath)
	}
	destDir, err := CleanRelPath(destDirRel)
	if err != nil {
		return "", 0, err
	}
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return "", 0, err
	}
	defer root.Close()

	srcInfo, err := lstatNoSymlink(root, src)
	if err != nil {
		return "", 0, err
	}
	destInfo, err := lstatNoSymlink(root, destDir)
	if err != nil {
		return "", 0, err
	}
	if !destInfo.IsDir() {
		return "", 0, fmt.Errorf("%w: destination is not a directory", ErrInvalidPath)
	}
	if srcInfo.IsDir() {
		intoSelf, err := isSameOrDescendant(root, src, srcInfo, destDir)
		if err != nil {
			return "", 0, err
		}
		if intoSelf {
			return "", 0, ErrMoveIntoSelf
		}
	}

	name, err := m.ResolveUniqueName(root, destDir, baseOfRel(src))
	if err != nil {
		return "", 0, err
	}
	dstRel := joinRel(destDir, name)
	bytesAdded, created, err := copyTreeInRoot(ctx, root, src, dstRel, srcInfo)
	if err != nil {
		if created {
			_ = rootRemoveAll(root, dstRel)
		}
		return "", 0, err
	}
	return dstRel, bytesAdded, nil
}

type CopyResult struct {
	From string `json:"from"`
	To   string `json:"to"`
	Size int64  `json:"size"`
}

func (m *Manager) CopyPathsWithQuota(ctx context.Context, ownerID string, rawPaths []string, destDirRel string, quotaLimit *int64) ([]CopyResult, int64, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if len(rawPaths) == 0 {
		return nil, 0, fmt.Errorf("%w: paths is required", ErrInvalidPath)
	}

	// Lock order: always acquire lockOwnerQuota before lockOwnerRename to avoid deadlocks
	// while preventing Move/Rename/RestoreTrash/CompleteUpload from mutating sources mid-copy.
	unlockQuota := m.lockOwnerQuota(ownerID)
	defer unlockQuota()
	unlockRename := m.lockOwnerRename(ownerID)
	defer unlockRename()

	incoming, err := m.calcPathsSize(ownerID, rawPaths)
	if err != nil {
		return nil, 0, err
	}

	nowStr := time.Now().UTC().Format(time.RFC3339)
	var effQuota int64
	if err := m.withImmediateTx(ctx, func(conn *sql.Conn) error {
		var usedBytes int64
		if err := conn.QueryRowContext(
			ctx,
			`SELECT used_bytes FROM users WHERE id = ?`,
			ownerID,
		).Scan(&usedBytes); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("lookup user quota usage: %w", err)
		}
		var qErr error
		effQuota, qErr = resolveEffectiveQuota(ctx, conn, quotaLimit)
		if qErr != nil {
			return qErr
		}
		if effQuota == 0 {
			return ErrReadOnlyQuota
		}
		if effQuota > 0 {
			var reserved int64
			if err := conn.QueryRowContext(
				ctx,
				`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE owner_id = ? AND expires_at > ?`,
				ownerID, nowStr,
			).Scan(&reserved); err != nil {
				return fmt.Errorf("sum active user uploads: %w", err)
			}
			if exceedsCap(effQuota, usedBytes, reserved, incoming) {
				return ErrQuotaExceeded
			}
		}
		if incoming > 0 {
			if _, err := conn.ExecContext(
				ctx,
				`UPDATE users SET used_bytes = MAX(0, used_bytes + ?), updated_at = ? WHERE id = ?`,
				incoming, nowStr, ownerID,
			); err != nil {
				return fmt.Errorf("reserve copy quota: %w", err)
			}
		}
		return nil
	}); err != nil {
		return nil, 0, err
	}

	results := make([]CopyResult, 0, len(rawPaths))
	var totalAdded int64
	var copyErr error
	for _, raw := range rawPaths {
		dstRel, added, err := m.Copy(ctx, ownerID, raw, destDirRel)
		if err != nil {
			copyErr = err
			break
		}
		totalAdded += added
		results = append(results, CopyResult{From: raw, To: dstRel, Size: added})
	}

	if diff := totalAdded - incoming; diff != 0 {
		adjNow := time.Now().UTC().Format(time.RFC3339)
		overQuota := false
		_ = m.withImmediateTx(context.Background(), func(conn *sql.Conn) error {
			if diff > 0 && effQuota > 0 {
				var usedBytes, reserved int64
				if err := conn.QueryRowContext(context.Background(), `SELECT used_bytes FROM users WHERE id = ?`, ownerID).Scan(&usedBytes); err != nil {
					return err
				}
				if err := conn.QueryRowContext(
					context.Background(),
					`SELECT COALESCE(SUM(total_size), 0) FROM upload_sessions WHERE owner_id = ? AND expires_at > ?`,
					ownerID, adjNow,
				).Scan(&reserved); err != nil {
					return err
				}
				if exceedsCap(effQuota, usedBytes, reserved, diff) {
					overQuota = true
					_, err := conn.ExecContext(
						context.Background(),
						`UPDATE users SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE id = ?`,
						incoming, adjNow, ownerID,
					)
					return err
				}
			}
			_, err := conn.ExecContext(
				context.Background(),
				`UPDATE users SET used_bytes = MAX(0, used_bytes + ?), updated_at = ? WHERE id = ?`,
				diff, adjNow, ownerID,
			)
			return err
		})
		if overQuota {
			if root, _, rErr := m.OpenUserRoot(ownerID); rErr == nil {
				for _, res := range results {
					_ = rootRemoveAll(root, res.To)
				}
				_ = root.Close()
			}
			return nil, 0, ErrQuotaExceeded
		}
	}
	if copyErr != nil {
		return results, totalAdded, copyErr
	}
	return results, totalAdded, nil
}

func (m *Manager) calcPathsSize(ownerID string, rawPaths []string) (int64, error) {
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return 0, err
	}
	defer root.Close()

	var total int64
	for _, raw := range rawPaths {
		rel, err := CleanRelPath(raw)
		if err != nil {
			return 0, err
		}
		if rel == "" {
			return 0, fmt.Errorf("%w: cannot copy root directory", ErrInvalidPath)
		}
		info, err := lstatNoSymlink(root, rel)
		if err != nil {
			return 0, err
		}
		if info.IsDir() {
			n, err := calcTreeSize(root, rel)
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

func isSameOrDescendant(root *os.Root, srcRel string, srcInfo fs.FileInfo, destDirRel string) (bool, error) {
	if destDirRel == "" {
		return false, nil
	}
	if destDirRel == srcRel || strings.HasPrefix(destDirRel, srcRel+"/") {
		return true, nil
	}
	parts := strings.Split(destDirRel, "/")
	cur := ""
	for _, seg := range parts {
		cur = joinRel(cur, seg)
		info, err := root.Lstat(toOSPath(cur))
		if err != nil {
			return false, mapRootErr(err)
		}
		if os.SameFile(srcInfo, info) {
			return true, nil
		}
	}
	return false, nil
}

func copyTreeInRoot(ctx context.Context, root *os.Root, srcRel, dstRel string, srcInfo fs.FileInfo) (int64, bool, error) {
	if err := ctx.Err(); err != nil {
		return 0, false, err
	}
	if srcInfo.IsDir() {
		if err := root.Mkdir(toOSPath(dstRel), 0o750); err != nil {
			return 0, false, mapRootErr(err)
		}
		entries, err := readDirEntries(root, srcRel)
		if err != nil {
			return 0, true, err
		}
		var total int64
		for _, entry := range entries {
			mode := entry.Type()
			if mode&os.ModeSymlink != 0 || (!mode.IsDir() && !mode.IsRegular()) {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				return 0, true, mapRootErr(err)
			}
			n, _, err := copyTreeInRoot(ctx, root, joinRel(srcRel, entry.Name()), joinRel(dstRel, entry.Name()), info)
			if err != nil {
				return 0, true, err
			}
			total += n
		}
		return total, true, nil
	}

	if !srcInfo.Mode().IsRegular() {
		return 0, false, nil
	}
	in, err := root.Open(toOSPath(srcRel))
	if err != nil {
		return 0, false, mapRootErr(err)
	}
	defer in.Close()

	out, err := root.OpenFile(toOSPath(dstRel), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return 0, false, mapRootErr(err)
	}
	n, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return 0, true, copyErr
	}
	if closeErr != nil {
		return 0, true, closeErr
	}
	return n, true, nil
}

func (m *Manager) ResolveUniqueName(root *os.Root, dirRel, filename string) (string, error) {
	dir, err := CleanRelPath(dirRel)
	if err != nil {
		return "", err
	}
	if err := ValidateEntryName(filename); err != nil {
		return "", err
	}

	_, err = root.Lstat(toOSPath(joinRel(dir, filename)))
	if errors.Is(err, fs.ErrNotExist) {
		return filename, nil
	}
	if err != nil {
		return "", mapRootErr(err)
	}

	ext := filepath.Ext(filename)
	base := strings.TrimSuffix(filename, ext)
	// Preserve dotfiles such as ".gitignore" as ".gitignore (1)" instead of " (1).gitignore".
	if ext == filename {
		base = filename
		ext = ""
	}
	for i := 1; i <= 10000; i++ {
		candidate := fmt.Sprintf("%s (%d)%s", base, i, ext)
		_, err := root.Lstat(toOSPath(joinRel(dir, candidate)))
		if errors.Is(err, fs.ErrNotExist) {
			return candidate, nil
		}
		if err != nil {
			return "", mapRootErr(err)
		}
	}
	return "", fmt.Errorf("%w: could not allocate unique name for %q", ErrConflict, filename)
}

func (m *Manager) Search(ctx context.Context, ownerID, baseRel, query string, maxResults int, timeout time.Duration) ([]FileEntry, bool, error) {
	if maxResults <= 0 {
		maxResults = defaultSearchLimit
	}
	if timeout <= 0 {
		timeout = defaultSearchTimeout
	}
	base, err := CleanRelPath(baseRel)
	if err != nil {
		return nil, false, err
	}
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return nil, false, err
	}
	defer root.Close()

	baseInfo, err := lstatNoSymlink(root, base)
	if err != nil {
		return nil, false, err
	}
	if !baseInfo.IsDir() {
		return nil, false, fmt.Errorf("%w: search base is not a directory", ErrInvalidPath)
	}

	searchCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	q := strings.ToLower(query)
	results := make([]FileEntry, 0)
	stack := []string{base}

	for len(stack) > 0 {
		if err := searchCtx.Err(); err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				return results, true, nil
			}
			return results, true, err
		}
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]

		entries, err := readDirEntries(root, cur)
		if err != nil {
			return results, false, err
		}
		for _, entry := range entries {
			if err := searchCtx.Err(); err != nil {
				if errors.Is(err, context.DeadlineExceeded) {
					return results, true, nil
				}
				return results, true, err
			}
			mode := entry.Type()
			if mode&os.ModeSymlink != 0 || (!mode.IsDir() && !mode.IsRegular()) {
				continue
			}
			rel := joinRel(cur, entry.Name())
			if strings.Contains(strings.ToLower(entry.Name()), q) {
				if len(results) >= maxResults {
					return results, true, nil
				}
				info, err := entry.Info()
				if err != nil {
					return results, false, mapRootErr(err)
				}
				results = append(results, buildFileEntry(entry.Name(), rel, info))
			}
			if mode.IsDir() {
				stack = append(stack, rel)
			}
		}
	}
	return results, false, nil
}

func (m *Manager) CalcUserUsage(ownerID string) (int64, error) {
	root, _, err := m.OpenUserRoot(ownerID)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	live, err := calcTreeSize(root, "")
	if err != nil {
		return 0, err
	}
	var trashed int64
	if err := m.db.SQL().QueryRow(
		`SELECT COALESCE(SUM(size_bytes), 0) FROM trash_items WHERE owner_id = ?`,
		ownerID,
	).Scan(&trashed); err != nil {
		return 0, fmt.Errorf("sum trash usage: %w", err)
	}
	return live + trashed, nil
}

func calcTreeSize(root *os.Root, startRel string) (int64, error) {
	var total int64
	stack := []string{startRel}
	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		entries, err := readDirEntries(root, cur)
		if err != nil {
			return 0, err
		}
		for _, entry := range entries {
			mode := entry.Type()
			if mode&os.ModeSymlink != 0 {
				continue
			}
			if mode.IsDir() {
				stack = append(stack, joinRel(cur, entry.Name()))
				continue
			}
			if mode.IsRegular() {
				info, err := entry.Info()
				if err != nil {
					return 0, mapRootErr(err)
				}
				total += info.Size()
			}
		}
	}
	return total, nil
}

func buildFileEntry(name, relPath string, info fs.FileInfo) FileEntry {
	if info.IsDir() {
		return FileEntry{
			Name:    name,
			RelPath: relPath,
			Kind:    "dir",
			Size:    0,
			ModTime: info.ModTime().UTC().Format(time.RFC3339),
		}
	}
	mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
	if mt == "" {
		mt = "application/octet-stream"
	}
	return FileEntry{
		Name:     name,
		RelPath:  relPath,
		Kind:     "file",
		Size:     info.Size(),
		ModTime:  info.ModTime().UTC().Format(time.RFC3339),
		MimeType: mt,
	}
}
