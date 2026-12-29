package db

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestDBOpenCreatesSchemaAndWAL(t *testing.T) {
	dir := t.TempDir()

	database, err := Open(dir)
	if err != nil {
		t.Fatalf("Open() unexpected error: %v", err)
	}
	defer database.Close()

	if database.DataDir() != dir {
		t.Errorf("DataDir() = %q, want %q", database.DataDir(), dir)
	}
	if database.SQL() == nil {
		t.Fatal("SQL() returned nil")
	}
	if stats := database.SQL().Stats(); stats.MaxOpenConnections != 1 {
		t.Errorf("MaxOpenConnections = %d, want 1", stats.MaxOpenConnections)
	}

	for _, sub := range []string{filepath.Join("files", "users"), "uploads", "trash"} {
		info, err := os.Stat(filepath.Join(dir, sub))
		if err != nil {
			t.Fatalf("expected dir %s to exist: %v", sub, err)
		}
		if !info.IsDir() {
			t.Fatalf("expected %s to be a directory", sub)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "satchel.db")); err != nil {
		t.Fatalf("expected satchel.db to exist: %v", err)
	}

	var journalMode string
	if err := database.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil {
		t.Fatalf("PRAGMA journal_mode query failed: %v", err)
	}
	if strings.ToLower(journalMode) != "wal" {
		t.Errorf("journal_mode = %q, want wal", journalMode)
	}

	var foreignKeys int
	if err := database.QueryRow("PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		t.Fatalf("PRAGMA foreign_keys query failed: %v", err)
	}
	if foreignKeys != 1 {
		t.Errorf("foreign_keys = %d, want 1", foreignKeys)
	}

	var busyTimeout int
	if err := database.QueryRow("PRAGMA busy_timeout").Scan(&busyTimeout); err != nil {
		t.Fatalf("PRAGMA busy_timeout query failed: %v", err)
	}
	if busyTimeout != 5000 {
		t.Errorf("busy_timeout = %d, want 5000", busyTimeout)
	}

	var userVersion int
	if err := database.QueryRow("PRAGMA user_version").Scan(&userVersion); err != nil {
		t.Fatalf("PRAGMA user_version query failed: %v", err)
	}
	if userVersion != 5 {
		t.Errorf("user_version = %d, want 5", userVersion)
	}

	wantTables := map[string][]string{
		"users": {
			"id", "username", "display_name", "role",
			"password_kdf", "password_salt", "password_hash",
			"quota_bytes", "used_bytes", "disabled",
			"created_at", "updated_at", "email",
		},
		"sessions": {
			"token_hash", "user_id", "ip", "user_agent",
			"created_at", "expires_at", "last_seen_at",
		},
		"shares": {
			"id", "token", "owner_id", "target_rel_path", "target_kind",
			"mode", "permission", "passcode_hash", "expires_at",
			"max_downloads", "download_count", "max_upload_bytes",
			"max_file_size_bytes", "uploaded_bytes", "revoked_at",
			"label", "created_at",
		},
		"share_users": {
			"share_id", "user_id", "permission_override",
		},
		"upload_sessions": {
			"id", "owner_id", "share_id", "dest_rel_path", "filename",
			"total_size", "chunk_size", "total_chunks", "received_chunks",
			"expected_sha256", "created_by_user_id", "created_at", "expires_at",
		},
		"trash_items": {
			"id", "owner_id", "original_rel_path", "original_name", "kind",
			"size_bytes", "deleted_by_user_id", "deleted_at", "purge_after",
		},
		"audit_logs": {
			"id", "time", "actor_user_id", "share_id", "action",
			"status", "ip", "target_path", "details",
		},
		"settings": {
			"key", "value", "updated_at",
		},
		"favorites": {
			"user_id", "rel_path", "kind", "created_at",
		},
		"recent_files": {
			"user_id", "rel_path", "kind", "last_opened_at",
		},
		"file_comments": {
			"id", "owner_id", "target_rel_path", "author_user_id", "body", "created_at",
		},
		"workspace_invites": {
			"id", "inviter_user_id", "email", "role", "note", "token", "status", "created_at",
		},
		"notifications": {
			"id", "user_id", "actor_name", "kind", "message", "target_path", "target_name", "read_at", "created_at",
		},
		"photo_albums": {
			"id", "user_id", "name", "created_at",
		},
		"photo_album_items": {
			"album_id", "rel_path", "added_at",
		},
		"user_preferences": {
			"user_id", "workspace_name", "job_role", "language", "timezone",
			"auto_sync", "show_file_extensions", "show_suggested_files",
			"notify_comments", "notify_shares", "notify_storage_alerts", "updated_at",
		},
	}

	for table, wantCols := range wantTables {
		rows, err := database.Query("PRAGMA table_info(" + table + ")")
		if err != nil {
			t.Fatalf("PRAGMA table_info(%s) failed: %v", table, err)
		}
		var gotCols []string
		for rows.Next() {
			var cid, notNull, pk int
			var name, colType string
			var dflt any
			if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
				rows.Close()
				t.Fatalf("scan table_info(%s): %v", table, err)
			}
			gotCols = append(gotCols, name)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			t.Fatalf("iterate table_info(%s): %v", table, err)
		}
		rows.Close()
		if !reflect.DeepEqual(gotCols, wantCols) {
			t.Errorf("table %s columns = %v, want %v", table, gotCols, wantCols)
		}
	}

	wantIndexes := []string{
		"idx_sessions_user_id",
		"idx_sessions_expires_at",
		"idx_shares_owner_id",
		"idx_share_users_user_id",
		"idx_upload_sessions_expires_at",
		"idx_upload_sessions_owner_id",
		"idx_trash_items_owner_id",
		"idx_trash_items_purge_after",
		"idx_audit_logs_time",
		"idx_users_email_unique",
		"idx_recent_files_user_time",
		"idx_file_comments_target",
		"idx_workspace_invites_status",
		"idx_notifications_user_time",
	}
	idxRows, err := database.Query(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'`)
	if err != nil {
		t.Fatalf("query indexes failed: %v", err)
	}
	gotIndexes := make(map[string]bool)
	for idxRows.Next() {
		var name string
		if err := idxRows.Scan(&name); err != nil {
			idxRows.Close()
			t.Fatalf("scan index name: %v", err)
		}
		gotIndexes[name] = true
	}
	if err := idxRows.Err(); err != nil {
		idxRows.Close()
		t.Fatalf("iterate indexes: %v", err)
	}
	idxRows.Close()
	for _, want := range wantIndexes {
		if !gotIndexes[want] {
			t.Errorf("missing expected index %q (got %v)", want, gotIndexes)
		}
	}

	wantSettings := map[string]string{
		"trash_retention_days":  "30",
		"default_quota_bytes":   "26843545600",
		"registration_disabled": "1",
	}
	for k, want := range wantSettings {
		var got string
		if err := database.QueryRow("SELECT value FROM settings WHERE key = ?", k).Scan(&got); err != nil {
			t.Fatalf("missing default setting %q: %v", k, err)
		}
		if got != want {
			t.Errorf("setting %q = %q, want %q", k, got, want)
		}
	}

	tx, err := database.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatalf("BeginTx() failed: %v", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatalf("tx.Rollback() failed: %v", err)
	}
}

func TestDBOpenIdempotent(t *testing.T) {
	dir := t.TempDir()

	first, err := Open(dir)
	if err != nil {
		t.Fatalf("first Open() failed: %v", err)
	}
	if _, err := first.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES ('u1', 'alice', 'Alice', 'user', 'pbkdf2', 'aa', 'bb', NULL, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
	); err != nil {
		first.Close()
		t.Fatalf("insert user failed: %v", err)
	}
	if _, err := first.Exec(
		`UPDATE settings SET value = '14' WHERE key = 'trash_retention_days'`,
	); err != nil {
		first.Close()
		t.Fatalf("update setting failed: %v", err)
	}
	if err := first.Close(); err != nil {
		t.Fatalf("first Close() failed: %v", err)
	}

	second, err := Open(dir)
	if err != nil {
		t.Fatalf("second Open() failed: %v", err)
	}
	defer second.Close()

	var userVersion int
	if err := second.QueryRow("PRAGMA user_version").Scan(&userVersion); err != nil {
		t.Fatalf("PRAGMA user_version query failed: %v", err)
	}
	if userVersion != 5 {
		t.Errorf("user_version = %d, want 5", userVersion)
	}

	var username string
	if err := second.QueryRow("SELECT username FROM users WHERE id = 'u1'").Scan(&username); err != nil {
		t.Fatalf("user row lost on reopen: %v", err)
	}
	if username != "alice" {
		t.Errorf("username = %q, want alice", username)
	}

	var retention string
	if err := second.QueryRow("SELECT value FROM settings WHERE key = 'trash_retention_days'").Scan(&retention); err != nil {
		t.Fatalf("setting lost on reopen: %v", err)
	}
	if retention != "14" {
		t.Errorf("trash_retention_days = %q, want 14 (should not be overwritten)", retention)
	}
}

func TestDBConstraintsAndSpecialPath(t *testing.T) {
	dsn, err := sqliteDSN(filepath.Join(t.TempDir(), "my dir#1%2?q", "satchel.db"))
	if err != nil {
		t.Fatalf("sqliteDSN() failed: %v", err)
	}
	for _, want := range []string{"file:///", "my%20dir%231%252%3Fq", "_pragma=foreign_keys%281%29", "_pragma=busy_timeout%285000%29", "_pragma=journal_mode%28WAL%29"} {
		if !strings.Contains(dsn, want) {
			t.Errorf("sqliteDSN() = %q, missing %q", dsn, want)
		}
	}

	dir := filepath.Join(t.TempDir(), "satchel data #1 %20")
	database, err := Open(dir)
	if err != nil {
		t.Fatalf("Open() with special path failed: %v", err)
	}
	defer database.Close()

	if _, err := database.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, created_at, updated_at)
		 VALUES ('u1', 'alice', 'Alice', 'user', 'pbkdf2', 'aa', 'bb', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
	); err != nil {
		t.Fatalf("insert user failed: %v", err)
	}

	if _, err := database.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, created_at, updated_at)
		 VALUES ('u2', 'Alice', 'Alice 2', 'user', 'pbkdf2', 'aa', 'bb', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
	); err == nil {
		t.Fatal("expected COLLATE NOCASE unique error for duplicate username 'Alice'")
	}

	if _, err := database.Exec(
		`INSERT INTO sessions (token_hash, user_id, ip, user_agent, created_at, expires_at, last_seen_at)
		 VALUES ('th1', 'u1', '127.0.0.1', 'test', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z')`,
	); err != nil {
		t.Fatalf("insert session failed: %v", err)
	}
	if _, err := database.Exec(
		`INSERT INTO shares (id, token, owner_id, target_rel_path, target_kind, mode, permission, created_at)
		 VALUES ('s1', 'tok1', 'u1', 'docs', 'dir', 'users', 'viewer', '2026-01-01T00:00:00Z')`,
	); err != nil {
		t.Fatalf("insert share failed: %v", err)
	}
	if _, err := database.Exec(
		`INSERT INTO share_users (share_id, user_id) VALUES ('s1', 'u1')`,
	); err != nil {
		t.Fatalf("insert share_users failed: %v", err)
	}

	if _, err := database.Exec(`DELETE FROM users WHERE id = 'u1'`); err != nil {
		t.Fatalf("delete user failed: %v", err)
	}

	for _, table := range []string{"sessions", "shares", "share_users"} {
		var count int
		if err := database.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
			t.Fatalf("count %s failed: %v", table, err)
		}
		if count != 0 {
			t.Errorf("expected ON DELETE CASCADE to clear %s, got %d rows", table, count)
		}
	}
}

func TestDBMigrateV1ToV2(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "satchel.db")
	dsn, err := sqliteDSN(dbPath)
	if err != nil {
		t.Fatalf("sqliteDSN() failed: %v", err)
	}

	raw, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatalf("open raw v1 db: %v", err)
	}
	if _, err := raw.Exec(schemaV1 + "PRAGMA user_version = 1;"); err != nil {
		raw.Close()
		t.Fatalf("seed v1 schema: %v", err)
	}
	if _, err := raw.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, quota_bytes, used_bytes, disabled, created_at, updated_at)
		 VALUES ('u1', 'alice', 'Alice', 'user', 'pbkdf2', 'aa', 'bb', NULL, 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
	); err != nil {
		raw.Close()
		t.Fatalf("seed v1 user: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw v1 db: %v", err)
	}

	migrated, err := Open(dir)
	if err != nil {
		t.Fatalf("Open() migrating v1->v2 failed: %v", err)
	}
	defer migrated.Close()

	var version int
	if err := migrated.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatalf("read user_version: %v", err)
	}
	if version != 5 {
		t.Fatalf("user_version = %d, want 5", version)
	}

	var defaultQuota string
	if err := migrated.QueryRow("SELECT value FROM settings WHERE key = 'default_quota_bytes'").Scan(&defaultQuota); err != nil {
		t.Fatalf("read default_quota_bytes: %v", err)
	}
	if defaultQuota != "26843545600" {
		t.Fatalf("migrated default_quota_bytes = %q, want 26843545600 (25 GiB)", defaultQuota)
	}

	var email sql.NullString
	if err := migrated.QueryRow("SELECT email FROM users WHERE id = 'u1'").Scan(&email); err != nil {
		t.Fatalf("query migrated user email: %v", err)
	}
	if email.Valid {
		t.Fatalf("expected existing v1 user email to be NULL, got %q", email.String)
	}

	// Multiple NULL or empty emails must be allowed.
	for _, row := range []struct {
		id, username string
		email        any
	}{
		{"u2", "bob", nil},
		{"u3", "carol", ""},
		{"u4", "dave", ""},
	} {
		if _, err := migrated.Exec(
			`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, email, created_at, updated_at)
			 VALUES (?, ?, ?, 'user', 'pbkdf2', 'aa', 'bb', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
			row.id, row.username, row.username, row.email,
		); err != nil {
			t.Fatalf("expected blank/NULL email for %s to succeed: %v", row.username, err)
		}
	}

	// Non-empty emails must be unique case-insensitively.
	if _, err := migrated.Exec(`UPDATE users SET email = 'alice@example.com' WHERE id = 'u1'`); err != nil {
		t.Fatalf("set email for u1 failed: %v", err)
	}
	if _, err := migrated.Exec(`UPDATE users SET email = 'ALICE@EXAMPLE.COM' WHERE id = 'u2'`); err == nil {
		t.Fatal("expected COLLATE NOCASE unique constraint error for duplicate email")
	}
}
