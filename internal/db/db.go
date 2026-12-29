package db

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const DefaultUserQuotaBytes int64 = 25 * 1024 * 1024 * 1024

const schemaV1 = `
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	username TEXT NOT NULL UNIQUE COLLATE NOCASE,
	display_name TEXT NOT NULL,
	role TEXT NOT NULL CHECK(role IN ('admin','user')),
	password_kdf TEXT NOT NULL,
	password_salt TEXT NOT NULL,
	password_hash TEXT NOT NULL,
	quota_bytes INTEGER,
	used_bytes INTEGER NOT NULL DEFAULT 0,
	disabled INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
	token_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	ip TEXT NOT NULL,
	user_agent TEXT NOT NULL,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shares (
	id TEXT PRIMARY KEY,
	token TEXT NOT NULL UNIQUE,
	owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	target_rel_path TEXT NOT NULL,
	target_kind TEXT NOT NULL CHECK(target_kind IN ('file','dir')),
	mode TEXT NOT NULL CHECK(mode IN ('token','users')),
	permission TEXT NOT NULL CHECK(permission IN ('viewer','uploader','editor')),
	passcode_hash TEXT,
	expires_at TEXT,
	max_downloads INTEGER,
	download_count INTEGER NOT NULL DEFAULT 0,
	max_upload_bytes INTEGER,
	max_file_size_bytes INTEGER,
	uploaded_bytes INTEGER NOT NULL DEFAULT 0,
	revoked_at TEXT,
	label TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS share_users (
	share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	permission_override TEXT CHECK(permission_override IS NULL OR permission_override IN ('viewer','uploader','editor')),
	PRIMARY KEY (share_id, user_id)
);

CREATE TABLE IF NOT EXISTS upload_sessions (
	id TEXT PRIMARY KEY,
	owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	share_id TEXT REFERENCES shares(id) ON DELETE SET NULL,
	dest_rel_path TEXT NOT NULL,
	filename TEXT NOT NULL,
	total_size INTEGER NOT NULL,
	chunk_size INTEGER NOT NULL,
	total_chunks INTEGER NOT NULL,
	received_chunks TEXT NOT NULL DEFAULT '[]',
	expected_sha256 TEXT,
	created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trash_items (
	id TEXT PRIMARY KEY,
	owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	original_rel_path TEXT NOT NULL,
	original_name TEXT NOT NULL,
	kind TEXT NOT NULL CHECK(kind IN ('file','dir')),
	size_bytes INTEGER NOT NULL DEFAULT 0,
	deleted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	deleted_at TEXT NOT NULL,
	purge_after TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	time TEXT NOT NULL,
	actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	share_id TEXT REFERENCES shares(id) ON DELETE SET NULL,
	action TEXT NOT NULL,
	status TEXT NOT NULL CHECK(status IN ('ok','fail','warn')),
	ip TEXT NOT NULL,
	target_path TEXT NOT NULL DEFAULT '',
	details TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_shares_owner_id ON shares(owner_id);
CREATE INDEX IF NOT EXISTS idx_share_users_user_id ON share_users(user_id);
CREATE INDEX IF NOT EXISTS idx_upload_sessions_expires_at ON upload_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_upload_sessions_owner_id ON upload_sessions(owner_id);
CREATE INDEX IF NOT EXISTS idx_trash_items_owner_id ON trash_items(owner_id);
CREATE INDEX IF NOT EXISTS idx_trash_items_purge_after ON trash_items(purge_after);
CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(time DESC);
`

type DB struct {
	sql     *sql.DB
	dataDir string
}

func Open(dataDir string) (*DB, error) {
	dirs := []string{
		dataDir,
		filepath.Join(dataDir, "files", "users"),
		filepath.Join(dataDir, "uploads"),
		filepath.Join(dataDir, "trash"),
		filepath.Join(dataDir, "thumbs"),
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return nil, fmt.Errorf("create directory %s: %w", dir, err)
		}
	}

	dbPath := filepath.Join(dataDir, "satchel.db")
	dsn, err := sqliteDSN(dbPath)
	if err != nil {
		return nil, err
	}
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite database: %w", err)
	}

	// Pin to a single connection so SQLite writes serialize cleanly.
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)

	var journalMode string
	if err := sqlDB.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("check journal_mode: %w", err)
	}
	if !strings.EqualFold(journalMode, "wal") {
		sqlDB.Close()
		return nil, fmt.Errorf("expected journal_mode wal, got %q", journalMode)
	}

	if err := migrate(sqlDB); err != nil {
		sqlDB.Close()
		return nil, err
	}

	return &DB{sql: sqlDB, dataDir: dataDir}, nil
}

func sqliteDSN(dbPath string) (string, error) {
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		return "", fmt.Errorf("resolve database path: %w", err)
	}
	slashed := filepath.ToSlash(abs)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	u := url.URL{
		Scheme:   "file",
		Path:     slashed,
		RawQuery: q.Encode(),
	}
	return u.String(), nil
}

func migrate(sqlDB *sql.DB) error {
	var version int
	if err := sqlDB.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("read user_version: %w", err)
	}
	if version < 1 {
		tx, err := sqlDB.Begin()
		if err != nil {
			return fmt.Errorf("begin schema migration: %w", err)
		}
		defer tx.Rollback()

		if _, err := tx.Exec(schemaV1); err != nil {
			return fmt.Errorf("apply schema v1: %w", err)
		}

		now := time.Now().UTC().Format(time.RFC3339)
		defaults := [][2]string{
			{"trash_retention_days", "30"},
			{"default_quota_bytes", "26843545600"},
			{"registration_disabled", "1"},
		}
		for _, kv := range defaults {
			if _, err := tx.Exec(
				`INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)`,
				kv[0], kv[1], now,
			); err != nil {
				return fmt.Errorf("seed setting %s: %w", kv[0], err)
			}
		}

		if _, err := tx.Exec("PRAGMA user_version = 1"); err != nil {
			return fmt.Errorf("set user_version: %w", err)
		}

		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit schema migration: %w", err)
		}
	}

	if version < 2 {
		tx, err := sqlDB.Begin()
		if err != nil {
			return fmt.Errorf("begin schema v2 migration: %w", err)
		}
		defer tx.Rollback()

		if _, err := tx.Exec(`ALTER TABLE users ADD COLUMN email TEXT`); err != nil {
			return fmt.Errorf("add users.email column: %w", err)
		}
		if _, err := tx.Exec(
			`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique
			 ON users(email COLLATE NOCASE)
			 WHERE email IS NOT NULL AND email != ''`,
		); err != nil {
			return fmt.Errorf("create idx_users_email_unique: %w", err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 2"); err != nil {
			return fmt.Errorf("set user_version 2: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit schema v2 migration: %w", err)
		}
	}

	if version < 3 {
		tx, err := sqlDB.Begin()
		if err != nil {
			return fmt.Errorf("begin schema v3 migration: %w", err)
		}
		defer tx.Rollback()

		now := time.Now().UTC().Format(time.RFC3339)
		if _, err := tx.Exec(
			`INSERT INTO settings (key, value, updated_at) VALUES ('default_quota_bytes', ?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
			 WHERE settings.value = '-1'`,
			fmt.Sprintf("%d", DefaultUserQuotaBytes), now,
		); err != nil {
			return fmt.Errorf("set default 25GB quota: %w", err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 3"); err != nil {
			return fmt.Errorf("set user_version 3: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit schema v3 migration: %w", err)
		}
	}

	if version < 4 {
		tx, err := sqlDB.Begin()
		if err != nil {
			return fmt.Errorf("begin schema v4 migration: %w", err)
		}
		defer tx.Rollback()

		if _, err := tx.Exec(`
			CREATE TABLE IF NOT EXISTS favorites (
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				rel_path TEXT NOT NULL,
				kind TEXT NOT NULL CHECK(kind IN ('file','dir')),
				created_at TEXT NOT NULL,
				PRIMARY KEY (user_id, rel_path)
			);
			CREATE TABLE IF NOT EXISTS recent_files (
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				rel_path TEXT NOT NULL,
				kind TEXT NOT NULL CHECK(kind IN ('file','dir')),
				last_opened_at TEXT NOT NULL,
				PRIMARY KEY (user_id, rel_path)
			);
			CREATE INDEX IF NOT EXISTS idx_recent_files_user_time ON recent_files(user_id, last_opened_at DESC);
		`); err != nil {
			return fmt.Errorf("apply schema v4: %w", err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 4"); err != nil {
			return fmt.Errorf("set user_version 4: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit schema v4 migration: %w", err)
		}
	}

	if version < 5 {
		tx, err := sqlDB.Begin()
		if err != nil {
			return fmt.Errorf("begin schema v5 migration: %w", err)
		}
		defer tx.Rollback()

		if _, err := tx.Exec(`
			CREATE TABLE IF NOT EXISTS file_comments (
				id TEXT PRIMARY KEY,
				owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				target_rel_path TEXT NOT NULL,
				author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				body TEXT NOT NULL,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_file_comments_target ON file_comments(owner_id, target_rel_path, created_at ASC);

			CREATE TABLE IF NOT EXISTS workspace_invites (
				id TEXT PRIMARY KEY,
				inviter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				email TEXT NOT NULL,
				role TEXT NOT NULL CHECK(role IN ('admin','editor','viewer')),
				note TEXT NOT NULL DEFAULT '',
				token TEXT NOT NULL UNIQUE,
				status TEXT NOT NULL CHECK(status IN ('pending','accepted','revoked')) DEFAULT 'pending',
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_workspace_invites_status ON workspace_invites(status, created_at DESC);

			CREATE TABLE IF NOT EXISTS notifications (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				actor_name TEXT NOT NULL,
				kind TEXT NOT NULL CHECK(kind IN ('comment','share','upload','invite','system')),
				message TEXT NOT NULL,
				target_path TEXT NOT NULL DEFAULT '',
				target_name TEXT NOT NULL DEFAULT '',
				read_at TEXT,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_notifications_user_time ON notifications(user_id, created_at DESC);

			CREATE TABLE IF NOT EXISTS photo_albums (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				name TEXT NOT NULL,
				created_at TEXT NOT NULL,
				UNIQUE(user_id, name COLLATE NOCASE)
			);

			CREATE TABLE IF NOT EXISTS photo_album_items (
				album_id TEXT NOT NULL REFERENCES photo_albums(id) ON DELETE CASCADE,
				rel_path TEXT NOT NULL,
				added_at TEXT NOT NULL,
				PRIMARY KEY (album_id, rel_path)
			);

			CREATE TABLE IF NOT EXISTS user_preferences (
				user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
				workspace_name TEXT NOT NULL DEFAULT 'Satchel',
				job_role TEXT NOT NULL DEFAULT '',
				language TEXT NOT NULL DEFAULT 'English (US)',
				timezone TEXT NOT NULL DEFAULT 'UTC',
				auto_sync INTEGER NOT NULL DEFAULT 1,
				show_file_extensions INTEGER NOT NULL DEFAULT 1,
				show_suggested_files INTEGER NOT NULL DEFAULT 1,
				notify_comments INTEGER NOT NULL DEFAULT 1,
				notify_shares INTEGER NOT NULL DEFAULT 1,
				notify_storage_alerts INTEGER NOT NULL DEFAULT 1,
				updated_at TEXT NOT NULL
			);
		`); err != nil {
			return fmt.Errorf("apply schema v5: %w", err)
		}
		if _, err := tx.Exec("PRAGMA user_version = 5"); err != nil {
			return fmt.Errorf("set user_version 5: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit schema v5 migration: %w", err)
		}
	}

	return nil
}

func (d *DB) SQL() *sql.DB {
	return d.sql
}

func (d *DB) DataDir() string {
	return d.dataDir
}

func (d *DB) Close() error {
	return d.sql.Close()
}

func (d *DB) Exec(query string, args ...any) (sql.Result, error) {
	return d.sql.Exec(query, args...)
}

func (d *DB) Query(query string, args ...any) (*sql.Rows, error) {
	return d.sql.Query(query, args...)
}

func (d *DB) QueryRow(query string, args ...any) *sql.Row {
	return d.sql.QueryRow(query, args...)
}

func (d *DB) BeginTx(ctx context.Context, opts *sql.TxOptions) (*sql.Tx, error) {
	return d.sql.BeginTx(ctx, opts)
}
