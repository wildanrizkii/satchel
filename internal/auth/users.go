package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"satchel/internal/db"
)

var (
	ErrNotFound           = errors.New("not found")
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrDuplicateUsername  = errors.New("username already exists")
	ErrInvalidInput       = errors.New("invalid input")
)

const (
	defaultDirLimit = 20
	maxDirLimit     = 50
)

type User struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Role        string `json:"role"`
	QuotaBytes  *int64 `json:"quota_bytes"`
	UsedBytes   int64  `json:"used_bytes"`
	Disabled    bool   `json:"disabled"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
}

type DirectoryEntry struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

// UserPatch treats nil outer pointers as unchanged; a non-nil QuotaBytes pointing to nil clears quota to SQL NULL.
type UserPatch struct {
	DisplayName *string
	Role        *string
	Password    *string
	QuotaBytes  **int64
	Disabled    *bool
}

type UserStore struct {
	db *db.DB
}

func NewUserStore(database *db.DB) *UserStore {
	return &UserStore{db: database}
}

func (s *UserStore) Count(ctx context.Context) (int, error) {
	var count int
	if err := s.db.SQL().QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count users: %w", err)
	}
	return count, nil
}

func (s *UserStore) BootstrapAdmin(ctx context.Context, username, password string) error {
	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin bootstrap tx: %w", err)
	}
	defer tx.Rollback()

	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return fmt.Errorf("count users: %w", err)
	}
	if count > 0 {
		return nil
	}

	id, err := randomHex(16)
	if err != nil {
		return err
	}
	kdf, saltHex, hashHex, err := HashPassword(password)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES (?, ?, ?, 'admin', ?, ?, ?, NULL, 0, 0, ?, ?)`,
		id, username, username, kdf, saltHex, hashHex, now, now,
	); err != nil {
		return fmt.Errorf("insert bootstrap admin: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit bootstrap admin: %w", err)
	}
	return nil
}

func (s *UserStore) CreateUser(ctx context.Context, username, displayName, role, password string, quotaBytes *int64) (User, error) {
	username = strings.TrimSpace(username)
	if username == "" {
		return User{}, fmt.Errorf("%w: username is required", ErrInvalidInput)
	}
	if password == "" {
		return User{}, fmt.Errorf("%w: password is required", ErrInvalidInput)
	}
	if role != "admin" && role != "user" {
		return User{}, fmt.Errorf("%w: role must be admin or user", ErrInvalidInput)
	}
	if quotaBytes != nil && *quotaBytes < -1 {
		return User{}, fmt.Errorf("%w: quota must be >= -1", ErrInvalidInput)
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = username
	}

	id, err := randomHex(16)
	if err != nil {
		return User{}, err
	}
	kdf, saltHex, hashHex, err := HashPassword(password)
	if err != nil {
		return User{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)

	var quotaVal any
	var quotaCopy *int64
	if quotaBytes != nil {
		v := *quotaBytes
		quotaVal = v
		quotaCopy = &v
	}

	_, err = s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
		id, username, displayName, role, kdf, saltHex, hashHex, quotaVal, now, now,
	)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return User{}, ErrDuplicateUsername
		}
		return User{}, fmt.Errorf("create user: %w", err)
	}

	return User{
		ID:          id,
		Username:    username,
		DisplayName: displayName,
		Role:        role,
		QuotaBytes:  quotaCopy,
		UsedBytes:   0,
		Disabled:    false,
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

func (s *UserStore) UpdateUser(ctx context.Context, id string, patch UserPatch) (User, error) {
	var sets []string
	var args []any

	if patch.DisplayName != nil {
		name := strings.TrimSpace(*patch.DisplayName)
		if name == "" {
			return User{}, fmt.Errorf("%w: display name cannot be empty", ErrInvalidInput)
		}
		sets = append(sets, "display_name = ?")
		args = append(args, name)
	}
	if patch.Role != nil {
		if *patch.Role != "admin" && *patch.Role != "user" {
			return User{}, fmt.Errorf("%w: role must be admin or user", ErrInvalidInput)
		}
		sets = append(sets, "role = ?")
		args = append(args, *patch.Role)
	}
	if patch.Password != nil {
		if *patch.Password == "" {
			return User{}, fmt.Errorf("%w: password cannot be empty", ErrInvalidInput)
		}
		kdf, saltHex, hashHex, err := HashPassword(*patch.Password)
		if err != nil {
			return User{}, err
		}
		sets = append(sets, "password_kdf = ?", "password_salt = ?", "password_hash = ?")
		args = append(args, kdf, saltHex, hashHex)
	}
	if patch.QuotaBytes != nil {
		if *patch.QuotaBytes == nil {
			sets = append(sets, "quota_bytes = NULL")
		} else {
			if **patch.QuotaBytes < -1 {
				return User{}, fmt.Errorf("%w: quota must be >= -1", ErrInvalidInput)
			}
			sets = append(sets, "quota_bytes = ?")
			args = append(args, **patch.QuotaBytes)
		}
	}
	if patch.Disabled != nil {
		val := 0
		if *patch.Disabled {
			val = 1
		}
		sets = append(sets, "disabled = ?")
		args = append(args, val)
	}

	if len(sets) == 0 {
		return s.GetByID(ctx, id)
	}

	revokeSessions := patch.Password != nil || (patch.Disabled != nil && *patch.Disabled)

	sets = append(sets, "updated_at = ?")
	args = append(args, time.Now().UTC().Format(time.RFC3339), id)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return User{}, fmt.Errorf("begin update user tx: %w", err)
	}
	defer tx.Rollback()

	res, err := tx.ExecContext(
		ctx,
		"UPDATE users SET "+strings.Join(sets, ", ")+" WHERE id = ?",
		args...,
	)
	if err != nil {
		return User{}, fmt.Errorf("update user: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return User{}, fmt.Errorf("check updated user rows: %w", err)
	}
	if affected == 0 {
		return User{}, ErrNotFound
	}
	if revokeSessions {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, id); err != nil {
			return User{}, fmt.Errorf("revoke user sessions: %w", err)
		}
	}
	u, err := scanUser(tx.QueryRowContext(
		ctx,
		`SELECT id, username, display_name, role, quota_bytes, used_bytes, disabled, created_at, updated_at
		 FROM users WHERE id = ?`,
		id,
	))
	if err != nil {
		return User{}, fmt.Errorf("read updated user: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return User{}, fmt.Errorf("commit update user: %w", err)
	}
	return u, nil
}

func (s *UserStore) DeleteUser(ctx context.Context, id string) error {
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM users WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete user: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check deleted user rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *UserStore) Authenticate(ctx context.Context, username, password string) (User, error) {
	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return User{}, ErrInvalidCredentials
	}

	var u User
	var quota sql.NullInt64
	var disabled int
	var kdf, saltHex, hashHex string
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, username, display_name, role, quota_bytes, used_bytes, disabled, created_at, updated_at,
		        password_kdf, password_salt, password_hash
		 FROM users WHERE username = ?`,
		username,
	).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &quota, &u.UsedBytes, &disabled, &u.CreatedAt, &u.UpdatedAt,
		&kdf, &saltHex, &hashHex,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrInvalidCredentials
		}
		return User{}, fmt.Errorf("lookup user for auth: %w", err)
	}

	// Verify password before rejecting disabled users to avoid leaking account status.
	if !VerifyPassword(password, kdf, saltHex, hashHex) {
		return User{}, ErrInvalidCredentials
	}
	u.Disabled = disabled != 0
	if u.Disabled {
		return User{}, ErrInvalidCredentials
	}
	if quota.Valid {
		v := quota.Int64
		u.QuotaBytes = &v
	}
	return u, nil
}

func (s *UserStore) GetByID(ctx context.Context, id string) (User, error) {
	row := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, username, display_name, role, quota_bytes, used_bytes, disabled, created_at, updated_at
		 FROM users WHERE id = ?`,
		id,
	)
	u, err := scanUser(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("get user: %w", err)
	}
	return u, nil
}

func (s *UserStore) ListAll(ctx context.Context) ([]User, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, username, display_name, role, quota_bytes, used_bytes, disabled, created_at, updated_at
		 FROM users ORDER BY username ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	defer rows.Close()

	users := make([]User, 0)
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, fmt.Errorf("scan user: %w", err)
		}
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate users: %w", err)
	}
	return users, nil
}

func (s *UserStore) SearchDirectory(ctx context.Context, query, excludeID string, limit int) ([]DirectoryEntry, error) {
	if limit <= 0 {
		limit = defaultDirLimit
	}
	if limit > maxDirLimit {
		limit = maxDirLimit
	}

	clauses := []string{"disabled = 0"}
	var args []any
	if excludeID != "" {
		clauses = append(clauses, "id != ?")
		args = append(args, excludeID)
	}
	if q := strings.TrimSpace(query); q != "" {
		pattern := "%" + escapeLike(q) + "%"
		clauses = append(clauses, `(username LIKE ? ESCAPE '\' OR display_name LIKE ? ESCAPE '\')`)
		args = append(args, pattern, pattern)
	}
	args = append(args, limit)

	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT id, username, display_name FROM users WHERE `+strings.Join(clauses, " AND ")+` ORDER BY username ASC LIMIT ?`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("search directory: %w", err)
	}
	defer rows.Close()

	entries := make([]DirectoryEntry, 0)
	for rows.Next() {
		var entry DirectoryEntry
		if err := rows.Scan(&entry.ID, &entry.Username, &entry.DisplayName); err != nil {
			return nil, fmt.Errorf("scan directory entry: %w", err)
		}
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate directory: %w", err)
	}
	return entries, nil
}

func (s *UserStore) UpdateUsedBytesDelta(ctx context.Context, userID string, delta int64) error {
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE users SET used_bytes = MAX(0, used_bytes + ?), updated_at = ? WHERE id = ?`,
		delta, now, userID,
	)
	if err != nil {
		return fmt.Errorf("update used bytes delta: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check used bytes delta rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *UserStore) SetUsedBytes(ctx context.Context, userID string, total int64) error {
	if total < 0 {
		total = 0
	}
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE users SET used_bytes = ?, updated_at = ? WHERE id = ?`,
		total, now, userID,
	)
	if err != nil {
		return fmt.Errorf("set used bytes: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check set used bytes rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanUser(scanner rowScanner) (User, error) {
	var u User
	var quota sql.NullInt64
	var disabled int
	if err := scanner.Scan(&u.ID, &u.Username, &u.DisplayName, &u.Role, &quota, &u.UsedBytes, &disabled, &u.CreatedAt, &u.UpdatedAt); err != nil {
		return User{}, err
	}
	u.Disabled = disabled != 0
	if quota.Valid {
		v := quota.Int64
		u.QuotaBytes = &v
	}
	return u, nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate random bytes: %w", err)
	}
	return hex.EncodeToString(b), nil
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func escapeLike(s string) string {
	return likeEscaper.Replace(s)
}
