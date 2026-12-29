package shares

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"satchel/internal/auth"
	"satchel/internal/db"
	"satchel/internal/storage"
)

type testEnv struct {
	ctx   context.Context
	db    *db.DB
	store *storage.Manager
	users *auth.UserStore
	svc   *Service
	owner auth.User
	bob   auth.User
	carol auth.User
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	ctx := context.Background()
	dataDir := t.TempDir()
	database, err := db.Open(dataDir)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	store := storage.NewManager(database, dataDir)
	users := auth.NewUserStore(database)
	svc := NewService(database, store, users, 50*1024*1024, 10*1024*1024)

	owner, err := users.CreateUser(ctx, "alice", "Alice", "user", "password-alice", nil)
	if err != nil {
		t.Fatalf("create alice: %v", err)
	}
	bob, err := users.CreateUser(ctx, "bob", "Bob", "user", "password-bob", nil)
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	carol, err := users.CreateUser(ctx, "carol", "Carol", "user", "password-carol", nil)
	if err != nil {
		t.Fatalf("create carol: %v", err)
	}

	return &testEnv{
		ctx:   ctx,
		db:    database,
		store: store,
		users: users,
		svc:   svc,
		owner: owner,
		bob:   bob,
		carol: carol,
	}
}

func (e *testEnv) writeFile(t *testing.T, ownerID, relPath, content string) {
	t.Helper()
	root, userDir, err := e.store.OpenUserRoot(ownerID)
	if err != nil {
		t.Fatalf("open user root: %v", err)
	}
	_ = root.Close()
	abs := filepath.Join(userDir, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(abs), 0o750); err != nil {
		t.Fatalf("mkdir parent for %s: %v", relPath, err)
	}
	if err := os.WriteFile(abs, []byte(content), 0o640); err != nil {
		t.Fatalf("write file %s: %v", relPath, err)
	}
}

func (e *testEnv) removeFile(t *testing.T, ownerID, relPath string) {
	t.Helper()
	userDir, err := e.store.UserDir(ownerID)
	if err != nil {
		t.Fatalf("user dir: %v", err)
	}
	if err := os.RemoveAll(filepath.Join(userDir, filepath.FromSlash(relPath))); err != nil {
		t.Fatalf("remove %s: %v", relPath, err)
	}
}

func strPtr(s string) *string { return &s }
func intPtr(i int) *int       { return &i }
func int64Ptr(i int64) *int64 { return &i }

func TestUsersModeRejectsUnauthenticatedAndUnlistedUser(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "docs/spec.txt", "spec")

	override := PermEditor
	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "docs",
		Mode:          ModeUsers,
		Permission:    PermViewer,
		Label:         "Team Docs",
		Users: []ShareUserInput{
			{UserID: env.bob.ID, PermissionOverride: &override},
		},
	})
	if err != nil {
		t.Fatalf("create users share: %v", err)
	}
	if sh.TargetKind != "dir" {
		t.Fatalf("expected dir target_kind, got %q", sh.TargetKind)
	}
	if len(sh.Users) != 1 || sh.Users[0].UserID != env.bob.ID || sh.Users[0].Username != "bob" {
		t.Fatalf("unexpected share users: %+v", sh.Users)
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusUnauthorized || err == nil {
		t.Fatalf("unauth: expected 401 and err, got status=%d err=%v", status, err)
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, &env.carol, "", ""); status != http.StatusForbidden || err == nil {
		t.Fatalf("unlisted user: expected 403 and err, got status=%d err=%v", status, err)
	}

	ownerAccess, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, &env.owner, "", "")
	if err != nil || status != http.StatusOK {
		t.Fatalf("owner: expected 200, got status=%d err=%v", status, err)
	}
	if ownerAccess.EffectivePerm != PermEditor || ownerAccess.SubRelPath != "docs" {
		t.Fatalf("owner: unexpected access %+v", ownerAccess)
	}

	bobAccess, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, &env.bob, "", "spec.txt")
	if err != nil || status != http.StatusOK {
		t.Fatalf("listed user: expected 200, got status=%d err=%v", status, err)
	}
	if bobAccess.EffectivePerm != PermEditor || bobAccess.SubRelPath != "docs/spec.txt" {
		t.Fatalf("listed user: unexpected access %+v", bobAccess)
	}
	if len(bobAccess.Share.Users) != 0 || len(ownerAccess.Share.Users) != 0 {
		t.Fatalf("ResolveAccess must not expose recipient list: bob=%+v owner=%+v", bobAccess.Share.Users, ownerAccess.Share.Users)
	}
	byTok, err := env.svc.GetByToken(env.ctx, sh.Token)
	if err != nil {
		t.Fatalf("get by token: %v", err)
	}
	if byTok.Users == nil || len(byTok.Users) != 0 {
		t.Fatalf("GetByToken must return empty non-nil Users slice, got %+v", byTok.Users)
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, "missing-token", &env.owner, "", ""); status != http.StatusNotFound || err == nil {
		t.Fatalf("missing token: expected 404 and err, got status=%d err=%v", status, err)
	}
}

func TestTokenModePasscodeExpiryAndRevoke(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "secret.txt", "top secret")

	future := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)
	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "secret.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
		Passcode:      "initial-pass",
		ExpiresAt:     &future,
	})
	if err != nil {
		t.Fatalf("create token share: %v", err)
	}
	if !sh.HasPasscode {
		t.Fatal("expected HasPasscode to be true")
	}
	if ShareCookieName(sh.Token) == ShareCookieName(sh.Token+"x") {
		t.Fatal("expected ShareCookieName to differ across tokens")
	}
	if !strings.HasPrefix(ShareCookieName(sh.Token), "satchel_share_") || len(ShareCookieName(sh.Token)) != len("satchel_share_")+12 {
		t.Fatalf("unexpected cookie name format: %q", ShareCookieName(sh.Token))
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusUnauthorized || err == nil {
		t.Fatalf("no cookie: expected 401, got status=%d err=%v", status, err)
	}
	if _, err := env.svc.VerifyPasscode(env.ctx, sh.Token, "wrong-pass"); !errors.Is(err, ErrInvalidPasscode) {
		t.Fatalf("wrong passcode: expected ErrInvalidPasscode, got %v", err)
	}

	cookieVal, err := env.svc.VerifyPasscode(env.ctx, sh.Token, "initial-pass")
	if err != nil || cookieVal == "" {
		t.Fatalf("right passcode failed: cookie=%q err=%v", cookieVal, err)
	}
	if !env.svc.CheckShareCookie(env.ctx, sh.ID, cookieVal) {
		t.Fatal("expected CheckShareCookie to accept valid unlock cookie")
	}

	access, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, cookieVal, "")
	if err != nil || status != http.StatusOK {
		t.Fatalf("unlocked access: expected 200, got status=%d err=%v", status, err)
	}
	if access.EffectivePerm != PermViewer || access.SubRelPath != "secret.txt" {
		t.Fatalf("unexpected unlocked access: %+v", access)
	}

	newPass := "rotated-pass"
	if _, err := env.svc.Update(env.ctx, env.owner.ID, sh.ID, UpdateRequest{Passcode: &newPass}); err != nil {
		t.Fatalf("rotate passcode: %v", err)
	}
	if env.svc.CheckShareCookie(env.ctx, sh.ID, cookieVal) {
		t.Fatal("old unlock cookie should be invalidated after passcode change")
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, cookieVal, ""); status != http.StatusUnauthorized || err == nil {
		t.Fatalf("stale cookie: expected 401, got status=%d err=%v", status, err)
	}

	newCookie, err := env.svc.VerifyPasscode(env.ctx, sh.Token, newPass)
	if err != nil {
		t.Fatalf("verify rotated passcode: %v", err)
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, newCookie, ""); status != http.StatusOK || err != nil {
		t.Fatalf("rotated cookie: expected 200, got status=%d err=%v", status, err)
	}

	// Clearing passcode removes requirement and invalidates existing cookie check.
	empty := ""
	cleared, err := env.svc.Update(env.ctx, env.owner.ID, sh.ID, UpdateRequest{Passcode: &empty})
	if err != nil {
		t.Fatalf("clear passcode: %v", err)
	}
	if cleared.HasPasscode {
		t.Fatal("expected HasPasscode to be false after clearing")
	}
	if env.svc.CheckShareCookie(env.ctx, sh.ID, newCookie) {
		t.Fatal("expected old cookie to fail after clearing passcode")
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusOK || err != nil {
		t.Fatalf("cleared passcode access: expected 200, got status=%d err=%v", status, err)
	}

	// Expired share -> 410 and VerifyPasscode rejects without checking passcode.
	rePass := "check-active"
	if _, err := env.svc.Update(env.ctx, env.owner.ID, sh.ID, UpdateRequest{Passcode: &rePass}); err != nil {
		t.Fatalf("restore passcode: %v", err)
	}
	past := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	pastPtr := &past
	if _, err := env.svc.Update(env.ctx, env.owner.ID, sh.ID, UpdateRequest{ExpiresAt: &pastPtr}); err != nil {
		t.Fatalf("expire share: %v", err)
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusGone || err == nil {
		t.Fatalf("expired share: expected 410, got status=%d err=%v", status, err)
	}
	if _, err := env.svc.VerifyPasscode(env.ctx, sh.Token, "wrong-pass"); !errors.Is(err, ErrGone) {
		t.Fatalf("expired VerifyPasscode: expected ErrGone, got %v", err)
	}

	// Clear expiry, then revoke -> 410 and VerifyPasscode rejects without checking passcode.
	var clearExp *string
	if _, err := env.svc.Update(env.ctx, env.owner.ID, sh.ID, UpdateRequest{ExpiresAt: &clearExp}); err != nil {
		t.Fatalf("clear expiry: %v", err)
	}
	if err := env.svc.Revoke(env.ctx, env.bob.ID, sh.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-owner revoke: expected ErrNotFound, got %v", err)
	}
	if err := env.svc.Revoke(env.ctx, env.owner.ID, sh.ID); err != nil {
		t.Fatalf("owner revoke: %v", err)
	}
	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusGone || err == nil {
		t.Fatalf("revoked share: expected 410, got status=%d err=%v", status, err)
	}
	if _, err := env.svc.VerifyPasscode(env.ctx, sh.Token, "wrong-pass"); !errors.Is(err, ErrGone) {
		t.Fatalf("revoked VerifyPasscode: expected ErrGone, got %v", err)
	}
}

func TestResolveAccessRejectsSubPathEscape(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "shared/ok.txt", "ok")
	env.writeFile(t, env.owner.ID, "secret.txt", "nope")

	dirShare, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "shared",
		Mode:          ModeToken,
		Permission:    PermViewer,
	})
	if err != nil {
		t.Fatalf("create dir share: %v", err)
	}
	fileShare, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "shared/ok.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
	})
	if err != nil {
		t.Fatalf("create file share: %v", err)
	}

	badSubPaths := []string{
		"../secret",
		"a/../../b",
		"/etc/passwd",
		`a\b`,
		"a\x00b",
	}
	for _, sub := range badSubPaths {
		if _, status, err := env.svc.ResolveAccess(env.ctx, dirShare.Token, nil, "", sub); status != http.StatusForbidden || err == nil {
			t.Fatalf("dir share subPath=%q: expected 403, got status=%d err=%v", sub, status, err)
		}
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, fileShare.Token, nil, "", "child.txt"); status != http.StatusForbidden || err == nil {
		t.Fatalf("file share non-empty subPath: expected 403, got status=%d err=%v", status, err)
	}

	// Trashed/missing target on disk -> 404.
	env.removeFile(t, env.owner.ID, "shared/ok.txt")
	if _, status, err := env.svc.ResolveAccess(env.ctx, fileShare.Token, nil, "", ""); status != http.StatusNotFound || err == nil {
		t.Fatalf("deleted target: expected 404, got status=%d err=%v", status, err)
	}
}

func TestSyncPathsOnMoveUpdatesExactAndChildren(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "projects/a/b.txt", "b")
	env.writeFile(t, env.owner.ID, "projects2/keep.txt", "keep")
	env.writeFile(t, env.owner.ID, "Projects/case.txt", "case")
	env.writeFile(t, env.owner.ID, "p_100%/item.txt", "wild")
	env.writeFile(t, env.owner.ID, "px1000/other.txt", "other")

	sRoot, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "projects", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create projects share: %v", err)
	}
	sChild, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "projects/a/b.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create child share: %v", err)
	}
	sSibling, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "projects2", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create sibling share: %v", err)
	}
	sCase, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "Projects/case.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create case share: %v", err)
	}
	sWild, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "p_100%/item.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create wildcard share: %v", err)
	}
	sWildTrap, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "px1000/other.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create wildcard trap share: %v", err)
	}

	if err := env.svc.SyncPathsOnMove(env.ctx, env.owner.ID, "projects", "archive/projects"); err != nil {
		t.Fatalf("sync projects: %v", err)
	}
	if err := env.svc.SyncPathsOnMove(env.ctx, env.owner.ID, "p_100%", "moved/p_100%"); err != nil {
		t.Fatalf("sync wildcard dir: %v", err)
	}

	checkPath := func(id, want string) {
		t.Helper()
		got, err := env.svc.GetByID(env.ctx, env.owner.ID, id)
		if err != nil {
			t.Fatalf("get share %s: %v", id, err)
		}
		if got.TargetRelPath != want {
			t.Fatalf("share %s: expected path %q, got %q", id, want, got.TargetRelPath)
		}
	}
	checkPath(sRoot.ID, "archive/projects")
	checkPath(sChild.ID, "archive/projects/a/b.txt")
	checkPath(sSibling.ID, "projects2")
	checkPath(sCase.ID, "Projects/case.txt")
	checkPath(sWild.ID, "moved/p_100%/item.txt")
	checkPath(sWildTrap.ID, "px1000/other.txt")
}

func TestListByOwnerMarksTrashedAndBroken(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "alive.txt", "alive")
	env.writeFile(t, env.owner.ID, "folder/trashed.txt", "trashed")
	env.writeFile(t, env.owner.ID, "gone.txt", "gone")

	sAlive, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "alive.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create alive share: %v", err)
	}
	sTrashed, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "folder/trashed.txt", Mode: ModeUsers, Permission: PermViewer,
		Users: []ShareUserInput{{UserID: env.bob.ID}},
	})
	if err != nil {
		t.Fatalf("create trashed share: %v", err)
	}
	sBroken, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "gone.txt", Mode: ModeToken, Permission: PermViewer,
	})
	if err != nil {
		t.Fatalf("create broken share: %v", err)
	}

	if _, _, err := env.store.MoveToTrash(env.ctx, env.owner.ID, "folder", env.owner.ID, 30); err != nil {
		t.Fatalf("trash folder: %v", err)
	}
	env.removeFile(t, env.owner.ID, "gone.txt")

	list, err := env.svc.ListByOwner(env.ctx, env.owner.ID)
	if err != nil {
		t.Fatalf("list by owner: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("expected 3 shares, got %d", len(list))
	}
	byID := make(map[string]Share, len(list))
	for _, s := range list {
		byID[s.ID] = s
	}

	if byID[sAlive.ID].Trashed || byID[sAlive.ID].Broken {
		t.Fatalf("alive share unexpected flags: %+v", byID[sAlive.ID])
	}
	if !byID[sTrashed.ID].Trashed || byID[sTrashed.ID].Broken {
		t.Fatalf("trashed child share expected Trashed=true Broken=false, got %+v", byID[sTrashed.ID])
	}
	if byID[sBroken.ID].Trashed || !byID[sBroken.ID].Broken {
		t.Fatalf("broken share expected Trashed=false Broken=true, got %+v", byID[sBroken.ID])
	}
}

func TestIncrementDownloadRespectsMaxDownloads(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "dl.txt", "data")

	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "dl.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
		MaxDownloads:  intPtr(2),
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}
	if err := env.svc.IncrementDownload(env.ctx, sh.ID); err != nil {
		t.Fatalf("first download: %v", err)
	}
	if err := env.svc.IncrementDownload(env.ctx, sh.ID); err != nil {
		t.Fatalf("second download: %v", err)
	}
	if err := env.svc.IncrementDownload(env.ctx, sh.ID); !errors.Is(err, ErrDownloadLimit) {
		t.Fatalf("third download: expected ErrDownloadLimit, got %v", err)
	}
	got, err := env.svc.GetByID(env.ctx, env.owner.ID, sh.ID)
	if err != nil {
		t.Fatalf("get share: %v", err)
	}
	if got.DownloadCount != 2 {
		t.Fatalf("expected download_count=2, got %d", got.DownloadCount)
	}
}

func TestCreateDefaultsAndListWithUserFilters(t *testing.T) {
	env := newTestEnv(t)
	if _, err := env.store.Mkdir(env.ctx, env.owner.ID, "", "drop"); err != nil {
		t.Fatalf("mkdir drop: %v", err)
	}
	if _, err := env.store.Mkdir(env.ctx, env.owner.ID, "", "active"); err != nil {
		t.Fatalf("mkdir active: %v", err)
	}
	if _, err := env.store.Mkdir(env.ctx, env.owner.ID, "", "expired"); err != nil {
		t.Fatalf("mkdir expired: %v", err)
	}
	if _, err := env.store.Mkdir(env.ctx, env.owner.ID, "", "revoked"); err != nil {
		t.Fatalf("mkdir revoked: %v", err)
	}
	if _, err := env.store.Mkdir(env.ctx, env.owner.ID, "", "trashed"); err != nil {
		t.Fatalf("mkdir trashed: %v", err)
	}

	tokUp, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "drop", Mode: ModeToken, Permission: PermUploader,
	})
	if err != nil {
		t.Fatalf("create token uploader share: %v", err)
	}
	if tokUp.MaxUploadBytes == nil || *tokUp.MaxUploadBytes != 50*1024*1024 {
		t.Fatalf("expected default MaxUploadBytes=50MiB, got %v", tokUp.MaxUploadBytes)
	}
	if tokUp.MaxFileSizeBytes == nil || *tokUp.MaxFileSizeBytes != 10*1024*1024 {
		t.Fatalf("expected default MaxFileSizeBytes=10MiB, got %v", tokUp.MaxFileSizeBytes)
	}

	customUp := int64Ptr(1024)
	tokCustom, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "drop", Mode: ModeToken, Permission: PermEditor,
		MaxUploadBytes: customUp,
	})
	if err != nil {
		t.Fatalf("create custom limit share: %v", err)
	}
	if tokCustom.MaxUploadBytes == nil || *tokCustom.MaxUploadBytes != 1024 {
		t.Fatalf("expected explicit MaxUploadBytes=1024, got %v", tokCustom.MaxUploadBytes)
	}
	if tokCustom.MaxFileSizeBytes == nil || *tokCustom.MaxFileSizeBytes != 10*1024*1024 {
		t.Fatalf("expected default MaxFileSizeBytes=10MiB, got %v", tokCustom.MaxFileSizeBytes)
	}

	active, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "active", Mode: ModeUsers, Permission: PermViewer,
		Users: []ShareUserInput{{UserID: env.bob.ID, PermissionOverride: strPtr(PermUploader)}},
	})
	if err != nil {
		t.Fatalf("create active users share: %v", err)
	}
	past := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)
	if _, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "expired", Mode: ModeUsers, Permission: PermViewer,
		ExpiresAt: &past,
		Users:     []ShareUserInput{{UserID: env.bob.ID}},
	}); err != nil {
		t.Fatalf("create expired users share: %v", err)
	}
	revoked, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "revoked", Mode: ModeUsers, Permission: PermViewer,
		Users: []ShareUserInput{{UserID: env.bob.ID}},
	})
	if err != nil {
		t.Fatalf("create revoked users share: %v", err)
	}
	if err := env.svc.Revoke(env.ctx, env.owner.ID, revoked.ID); err != nil {
		t.Fatalf("revoke users share: %v", err)
	}
	if _, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "trashed", Mode: ModeUsers, Permission: PermViewer,
		Users: []ShareUserInput{{UserID: env.bob.ID}},
	}); err != nil {
		t.Fatalf("create trashed users share: %v", err)
	}
	if _, _, err := env.store.MoveToTrash(env.ctx, env.owner.ID, "trashed", env.owner.ID, 30); err != nil {
		t.Fatalf("trash dir: %v", err)
	}

	sharedWithBob, err := env.svc.ListWithUser(env.ctx, env.bob.ID)
	if err != nil {
		t.Fatalf("list with user: %v", err)
	}
	if len(sharedWithBob) != 1 || sharedWithBob[0].ID != active.ID {
		t.Fatalf("expected only active share %s, got %+v", active.ID, sharedWithBob)
	}
	if sharedWithBob[0].EffectivePerm != PermUploader {
		t.Fatalf("expected EffectivePerm=%s, got %q", PermUploader, sharedWithBob[0].EffectivePerm)
	}

	if _, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID: env.owner.ID, TargetRelPath: "active", Mode: ModeUsers, Permission: PermViewer,
		Users: []ShareUserInput{{UserID: "nonexistent-user"}},
	}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("missing recipient user: expected ErrInvalidInput, got %v", err)
	}

	// Replace users via Update.
	newUsers := []ShareUserInput{{UserID: env.carol.ID}}
	updated, err := env.svc.Update(env.ctx, env.owner.ID, active.ID, UpdateRequest{Users: &newUsers})
	if err != nil {
		t.Fatalf("update share users: %v", err)
	}
	if len(updated.Users) != 1 || updated.Users[0].UserID != env.carol.ID {
		t.Fatalf("expected carol as sole recipient, got %+v", updated.Users)
	}
	afterBob, err := env.svc.ListWithUser(env.ctx, env.bob.ID)
	if err != nil {
		t.Fatalf("list bob after update: %v", err)
	}
	if len(afterBob) != 0 {
		t.Fatalf("expected bob to have 0 shares after update, got %+v", afterBob)
	}
	afterCarol, err := env.svc.ListWithUser(env.ctx, env.carol.ID)
	if err != nil {
		t.Fatalf("list carol after update: %v", err)
	}
	if len(afterCarol) != 1 || afterCarol[0].EffectivePerm != PermViewer {
		t.Fatalf("expected carol share with viewer perm, got %+v", afterCarol)
	}

	// GetByID enforces ownership.
	if _, err := env.svc.GetByID(env.ctx, env.bob.ID, active.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-owner GetByID: expected ErrNotFound, got %v", err)
	}
}

func TestSymlinkedTargetMarkedBrokenAndForbidden(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "real.txt", "real")
	env.writeFile(t, env.owner.ID, "target.txt", "orig")

	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "target.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	userDir, err := env.store.UserDir(env.owner.ID)
	if err != nil {
		t.Fatalf("user dir: %v", err)
	}
	env.removeFile(t, env.owner.ID, "target.txt")
	if err := os.Symlink(filepath.Join(userDir, "real.txt"), filepath.Join(userDir, "target.txt")); err != nil {
		t.Skipf("symlink creation not permitted in this environment: %v", err)
	}

	list, err := env.svc.ListByOwner(env.ctx, env.owner.ID)
	if err != nil {
		t.Fatalf("ListByOwner should mark symlinked share broken instead of failing: %v", err)
	}
	if len(list) != 1 || !list[0].Broken || list[0].Trashed {
		t.Fatalf("expected Broken=true Trashed=false, got %+v", list)
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusForbidden || !errors.Is(err, ErrForbidden) {
		t.Fatalf("symlinked target ResolveAccess: expected 403 ErrForbidden, got status=%d err=%v", status, err)
	}
}

func TestInvalidPathTargetMarkedBrokenAndForbidden(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "dir/file.txt", "data")

	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "dir/file.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	env.removeFile(t, env.owner.ID, "dir")
	env.writeFile(t, env.owner.ID, "dir", "not a directory")

	list, err := env.svc.ListByOwner(env.ctx, env.owner.ID)
	if err != nil {
		t.Fatalf("ListByOwner should mark invalid-path share broken instead of failing: %v", err)
	}
	if len(list) != 1 || !list[0].Broken || list[0].Trashed {
		t.Fatalf("expected Broken=true Trashed=false, got %+v", list)
	}

	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusForbidden || !errors.Is(err, ErrForbidden) {
		t.Fatalf("invalid-path target ResolveAccess: expected 403 ErrForbidden, got status=%d err=%v", status, err)
	}
}

func TestSyncPathsOnMoveUpdatesUploadSessions(t *testing.T) {
	env := newTestEnv(t)
	now := time.Now().UTC().Format(time.RFC3339)
	exp := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)

	insertUpload := func(id, destRel string) {
		t.Helper()
		if _, err := env.db.Exec(
			`INSERT INTO upload_sessions (id, owner_id, dest_rel_path, filename, total_size, chunk_size, total_chunks, received_chunks, created_at, expires_at)
			 VALUES (?, ?, ?, 'f.bin', 10, 10, 1, '[]', ?, ?)`,
			id, env.owner.ID, destRel, now, exp,
		); err != nil {
			t.Fatalf("insert upload %s: %v", id, err)
		}
	}
	getDest := func(id string) string {
		t.Helper()
		var dest string
		if err := env.db.QueryRow(`SELECT dest_rel_path FROM upload_sessions WHERE id = ?`, id).Scan(&dest); err != nil {
			t.Fatalf("query upload %s: %v", id, err)
		}
		return dest
	}

	insertUpload("u-root", "projects")
	insertUpload("u-child", "projects/a/sub")
	insertUpload("u-sibling", "projects2")
	insertUpload("u-case", "Projects/a")
	insertUpload("u-wild", "p_100%/sub")
	insertUpload("u-trap", "px1000/sub")

	if err := env.svc.SyncPathsOnMove(env.ctx, env.owner.ID, "projects", "archive/projects"); err != nil {
		t.Fatalf("sync projects: %v", err)
	}
	if err := env.svc.SyncPathsOnMove(env.ctx, env.owner.ID, "p_100%", "moved/p_100%"); err != nil {
		t.Fatalf("sync wildcard: %v", err)
	}

	cases := map[string]string{
		"u-root":    "archive/projects",
		"u-child":   "archive/projects/a/sub",
		"u-sibling": "projects2",
		"u-case":    "Projects/a",
		"u-wild":    "moved/p_100%/sub",
		"u-trap":    "px1000/sub",
	}
	for id, want := range cases {
		if got := getDest(id); got != want {
			t.Errorf("upload %s dest_rel_path = %q, want %q", id, got, want)
		}
	}
}

func TestResolveAccessRejectsTrashedPathEvenIfRecreated(t *testing.T) {
	env := newTestEnv(t)
	env.writeFile(t, env.owner.ID, "docs/sub/report.txt", "original")

	sh, err := env.svc.Create(env.ctx, CreateRequest{
		OwnerID:       env.owner.ID,
		TargetRelPath: "docs/sub/report.txt",
		Mode:          ModeToken,
		Permission:    PermViewer,
	})
	if err != nil {
		t.Fatalf("create share: %v", err)
	}

	if _, _, err := env.store.MoveToTrash(env.ctx, env.owner.ID, "docs/sub", env.owner.ID, 30); err != nil {
		t.Fatalf("trash docs/sub: %v", err)
	}
	// Recreate a brand-new file at the exact same path while old folder is still in Trash.
	env.writeFile(t, env.owner.ID, "docs/sub/report.txt", "new-private-file")

	if _, status, err := env.svc.ResolveAccess(env.ctx, sh.Token, nil, "", ""); status != http.StatusNotFound || !errors.Is(err, ErrNotFound) {
		t.Fatalf("ResolveAccess on trashed+recreated path = (status=%d, err=%v), want (404, ErrNotFound)", status, err)
	}
}
