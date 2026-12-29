package storage

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"satchel/internal/db"
)

var (
	ErrInvalidPath  = errors.New("invalid path")
	ErrNotFound     = errors.New("not found")
	ErrConflict     = errors.New("already exists")
	ErrMoveIntoSelf = errors.New("cannot move or copy directory into itself or descendant")
)

type Manager struct {
	db      *db.DB
	dataDir string
}

func NewManager(database *db.DB, dataDir string) *Manager {
	return &Manager{
		db:      database,
		dataDir: dataDir,
	}
}

func CleanRelPath(p string) (string, error) {
	if strings.ContainsRune(p, 0) {
		return "", fmt.Errorf("%w: null byte", ErrInvalidPath)
	}
	if strings.ContainsRune(p, '\\') {
		return "", fmt.Errorf("%w: backslash not allowed", ErrInvalidPath)
	}
	if hasDrivePrefix(p) || strings.HasPrefix(p, "/") {
		return "", fmt.Errorf("%w: absolute path not allowed", ErrInvalidPath)
	}
	if p == "" || p == "." {
		return "", nil
	}

	rawParts := strings.Split(p, "/")
	parts := make([]string, 0, len(rawParts))
	for _, seg := range rawParts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", fmt.Errorf("%w: parent traversal not allowed", ErrInvalidPath)
		}
		if hasDrivePrefix(seg) {
			return "", fmt.Errorf("%w: drive prefix not allowed", ErrInvalidPath)
		}
		if err := ValidateEntryName(seg); err != nil {
			return "", err
		}
		parts = append(parts, seg)
	}
	return strings.Join(parts, "/"), nil
}

func ValidateEntryName(name string) error {
	if name == "" || name == "." || name == ".." {
		return fmt.Errorf("%w: invalid entry name", ErrInvalidPath)
	}
	if strings.ContainsAny(name, `/\:`) {
		return fmt.Errorf("%w: entry name cannot contain path separators or colons", ErrInvalidPath)
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("%w: control character in entry name", ErrInvalidPath)
		}
	}
	return nil
}

func (m *Manager) UserDir(ownerID string) (string, error) {
	if err := ValidateEntryName(ownerID); err != nil {
		return "", fmt.Errorf("%w: invalid owner id", ErrInvalidPath)
	}
	return filepath.Join(m.dataDir, "files", "users", ownerID), nil
}

func (m *Manager) OpenUserRoot(ownerID string) (*os.Root, string, error) {
	dir, err := m.UserDir(ownerID)
	if err != nil {
		return nil, "", err
	}
	usersBase := filepath.Join(m.dataDir, "files", "users")
	if err := os.MkdirAll(usersBase, 0o750); err != nil {
		return nil, "", fmt.Errorf("create users base dir: %w", err)
	}

	if err := ensureRealDir(dir); err != nil {
		return nil, "", err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, "", fmt.Errorf("open user root: %w", err)
	}
	return root, dir, nil
}

func assertRealDir(dir string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return mapRootErr(err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("%w: path is not a real directory", ErrInvalidPath)
	}
	return nil
}

func ensureRealDir(dir string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("stat user dir: %w", err)
		}
		if mkErr := os.Mkdir(dir, 0o750); mkErr != nil && !errors.Is(mkErr, fs.ErrExist) {
			return fmt.Errorf("create user dir: %w", mkErr)
		}
		info, err = os.Lstat(dir)
		if err != nil {
			return fmt.Errorf("stat user dir after create: %w", err)
		}
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("%w: user root is not a real directory", ErrInvalidPath)
	}
	return nil
}

func hasDrivePrefix(p string) bool {
	if len(p) < 2 || p[1] != ':' {
		return false
	}
	c := p[0]
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
}

func toOSPath(rel string) string {
	if rel == "" {
		return "."
	}
	return filepath.FromSlash(rel)
}

func joinRel(parent, name string) string {
	if parent == "" {
		return name
	}
	return parent + "/" + name
}

func parentOfRel(rel string) string {
	p := path.Dir(rel)
	if p == "." || p == "/" {
		return ""
	}
	return p
}

func baseOfRel(rel string) string {
	return path.Base(rel)
}

func mapRootErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, fs.ErrNotExist) {
		return ErrNotFound
	}
	if errors.Is(err, fs.ErrExist) {
		return ErrConflict
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "escapes from parent") || strings.Contains(msg, "outside root") || strings.Contains(msg, "symlink") {
		return fmt.Errorf("%w: %v", ErrInvalidPath, err)
	}
	return err
}

func lstatNoSymlink(root *os.Root, rel string) (fs.FileInfo, error) {
	if rel != "" {
		if err := ensureNoSymlinkAncestors(root, rel); err != nil {
			return nil, err
		}
	}
	info, err := root.Lstat(toOSPath(rel))
	if err != nil {
		return nil, mapRootErr(err)
	}
	if rel != "" && info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: symlinks are not allowed", ErrInvalidPath)
	}
	return info, nil
}

func ensureNoSymlinkAncestors(root *os.Root, rel string) error {
	parent := parentOfRel(rel)
	if parent == "" {
		return nil
	}
	parts := strings.Split(parent, "/")
	cur := ""
	for _, seg := range parts {
		cur = joinRel(cur, seg)
		info, err := root.Lstat(toOSPath(cur))
		if err != nil {
			return mapRootErr(err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%w: symlink in path", ErrInvalidPath)
		}
		if !info.IsDir() {
			return fmt.Errorf("%w: parent is not a directory", ErrInvalidPath)
		}
	}
	return nil
}

func readDirEntries(root *os.Root, rel string) ([]fs.DirEntry, error) {
	f, err := root.Open(toOSPath(rel))
	if err != nil {
		return nil, mapRootErr(err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, mapRootErr(err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%w: not a directory", ErrInvalidPath)
	}
	entries, err := f.ReadDir(-1)
	if err != nil {
		return nil, mapRootErr(err)
	}
	return entries, nil
}

func rootMkdirAll(root *os.Root, rel string) error {
	if rel == "" {
		return nil
	}
	parts := strings.Split(rel, "/")
	cur := ""
	for _, seg := range parts {
		cur = joinRel(cur, seg)
		info, err := root.Lstat(toOSPath(cur))
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				return mapRootErr(err)
			}
			if mkErr := root.Mkdir(toOSPath(cur), 0o750); mkErr != nil {
				return mapRootErr(mkErr)
			}
			continue
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("%w: path component is not a directory", ErrInvalidPath)
		}
	}
	return nil
}

// Keep os.Root operations within the Go 1.24 API surface; Root.RemoveAll arrived in Go 1.25.
func rootRemoveAll(root *os.Root, rel string) error {
	if rel == "" {
		return fmt.Errorf("%w: refusing to remove user root", ErrInvalidPath)
	}
	info, err := root.Lstat(toOSPath(rel))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return mapRootErr(err)
	}
	if info.Mode()&os.ModeSymlink == 0 && info.IsDir() {
		entries, err := readDirEntries(root, rel)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := rootRemoveAll(root, joinRel(rel, entry.Name())); err != nil {
				return err
			}
		}
	}
	if err := root.Remove(toOSPath(rel)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return mapRootErr(err)
	}
	return nil
}

// Keep os.Root operations within the Go 1.24 API surface; Root.Rename arrived in Go 1.25.
func rootRename(root *os.Root, userDir, oldRel, newRel string) error {
	if oldRel == "" || newRel == "" {
		return fmt.Errorf("%w: cannot rename user root", ErrInvalidPath)
	}
	if _, err := lstatNoSymlink(root, oldRel); err != nil {
		return err
	}
	if err := ensureNoSymlinkAncestors(root, newRel); err != nil {
		return err
	}
	if err := assertRealDir(userDir); err != nil {
		return err
	}
	oldAbs := filepath.Join(userDir, filepath.FromSlash(oldRel))
	newAbs := filepath.Join(userDir, filepath.FromSlash(newRel))
	return os.Rename(oldAbs, newAbs)
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate random bytes: %w", err)
	}
	return hex.EncodeToString(b), nil
}
