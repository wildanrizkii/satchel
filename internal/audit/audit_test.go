package audit

import (
	"context"
	"fmt"
	"testing"
	"time"

	"satchel/internal/db"
)

func openTestDB(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() {
		_ = database.Close()
	})
	return database
}

func seedTestUser(t *testing.T, database *db.DB, id, username string) {
	t.Helper()
	_, err := database.Exec(
		`INSERT INTO users (id, username, display_name, role, password_kdf, password_salt, password_hash, used_bytes, disabled, created_at, updated_at)
		 VALUES (?, ?, ?, 'user', 'pbkdf2-sha256', 'aa', 'bb', 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
		id, username, username,
	)
	if err != nil {
		t.Fatalf("seed user %s: %v", id, err)
	}
}

func TestAuditRecordAndPaginate(t *testing.T) {
	database := openTestDB(t)
	seedTestUser(t, database, "u1", "alice")
	seedTestUser(t, database, "u2", "bob")

	logger := NewLogger(database)
	ctx := context.Background()
	u1 := "u1"
	u2 := "u2"

	for i := 1; i <= 5; i++ {
		actor := &u1
		status := "ok"
		action := "file.upload"
		target := fmt.Sprintf("docs/file-%d.txt", i)
		if i == 3 {
			actor = &u2
			status = "fail"
			action = "auth.login"
			target = ""
		}
		err := logger.Record(ctx, Entry{
			Time:        fmt.Sprintf("2026-01-01T00:00:0%dZ", i),
			ActorUserID: actor,
			Action:      action,
			Status:      status,
			IP:          "192.168.1.10",
			TargetPath:  target,
			Details:     fmt.Sprintf("entry-%d", i),
		})
		if err != nil {
			t.Fatalf("record entry %d: %v", i, err)
		}
	}

	page1, total, err := logger.List(ctx, Filter{Page: 1, Limit: 2})
	if err != nil {
		t.Fatalf("list page 1: %v", err)
	}
	if total != 5 {
		t.Fatalf("expected total 5, got %d", total)
	}
	if len(page1) != 2 {
		t.Fatalf("expected 2 entries on page 1, got %d", len(page1))
	}
	if page1[0].Details != "entry-5" || page1[1].Details != "entry-4" {
		t.Fatalf("unexpected page 1 order: %+v", page1)
	}

	page3, total, err := logger.List(ctx, Filter{Page: 3, Limit: 2})
	if err != nil {
		t.Fatalf("list page 3: %v", err)
	}
	if total != 5 || len(page3) != 1 || page3[0].Details != "entry-1" {
		t.Fatalf("unexpected page 3: total=%d entries=%+v", total, page3)
	}

	filtered, total, err := logger.List(ctx, Filter{
		Action:      "auth.login",
		Status:      "fail",
		ActorUserID: "u2",
		Query:       "entry-3",
	})
	if err != nil {
		t.Fatalf("list filtered: %v", err)
	}
	if total != 1 || len(filtered) != 1 || filtered[0].ActorUserID == nil || *filtered[0].ActorUserID != "u2" {
		t.Fatalf("unexpected filtered result: total=%d entries=%+v", total, filtered)
	}

	// Verify wildcard characters in Query are escaped rather than acting as SQL wildcards.
	wild, total, err := logger.List(ctx, Filter{Query: "100%"})
	if err != nil {
		t.Fatalf("list wildcard query: %v", err)
	}
	if total != 0 || len(wild) != 0 {
		t.Fatalf("expected 0 matches for literal percent, got total=%d entries=%+v", total, wild)
	}

	// Verify nil ActorUserID / ShareID and default timestamp work.
	if err := logger.Record(ctx, Entry{Action: "system.start", Status: "warn", IP: "127.0.0.1"}); err != nil {
		t.Fatalf("record nil actor entry: %v", err)
	}
	sysEntries, total, err := logger.List(ctx, Filter{Action: "system.start"})
	if err != nil {
		t.Fatalf("list system.start: %v", err)
	}
	if total != 1 || len(sysEntries) != 1 || sysEntries[0].ActorUserID != nil || sysEntries[0].ShareID != nil || sysEntries[0].Time == "" {
		t.Fatalf("unexpected system.start entry: total=%d entries=%+v", total, sysEntries)
	}

	// Verify limit clamping (max 200) and default page handling do not error.
	all, total, err := logger.List(ctx, Filter{Page: 0, Limit: 999})
	if err != nil {
		t.Fatalf("list oversized limit: %v", err)
	}
	if total != 6 || len(all) != 6 {
		t.Fatalf("expected 6 entries, got total=%d len=%d", total, len(all))
	}
}

func TestAuditPruneAgeAndMaxRows(t *testing.T) {
	database := openTestDB(t)
	logger := NewLogger(database)
	ctx := context.Background()

	now := time.Now().UTC()
	oldTime := now.AddDate(0, 0, -100).Format(time.RFC3339)
	if err := logger.Record(ctx, Entry{Time: oldTime, Action: "old.event", Status: "ok", IP: "127.0.0.1", Details: "expired-1"}); err != nil {
		t.Fatalf("record old 1: %v", err)
	}
	if err := logger.Record(ctx, Entry{Time: oldTime, Action: "old.event", Status: "ok", IP: "127.0.0.1", Details: "expired-2"}); err != nil {
		t.Fatalf("record old 2: %v", err)
	}

	for i := 0; i < 5; i++ {
		ts := now.Add(-time.Duration(10-i) * time.Minute).Format(time.RFC3339)
		if err := logger.Record(ctx, Entry{
			Time:    ts,
			Action:  "recent.event",
			Status:  "ok",
			IP:      "127.0.0.1",
			Details: fmt.Sprintf("recent-%d", i),
		}); err != nil {
			t.Fatalf("record recent %d: %v", i, err)
		}
	}

	pruned, err := logger.Prune(ctx, 90, 3)
	if err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if pruned != 4 {
		t.Fatalf("Prune deleted %d rows, want 4", pruned)
	}

	entries, total, err := logger.List(ctx, Filter{Limit: 20})
	if err != nil {
		t.Fatalf("List after Prune: %v", err)
	}
	if total != 3 || len(entries) != 3 {
		t.Fatalf("expected 3 remaining entries, got total=%d len=%d", total, len(entries))
	}
	if entries[0].Details != "recent-4" || entries[1].Details != "recent-3" || entries[2].Details != "recent-2" {
		t.Fatalf("unexpected remaining entries: %+v", entries)
	}
}
