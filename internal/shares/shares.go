package shares

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"satchel/internal/auth"
	"satchel/internal/db"
	"satchel/internal/storage"
)

const (
	ModeToken = "token"
	ModeUsers = "users"

	PermViewer   = "viewer"
	PermUploader = "uploader"
	PermEditor   = "editor"
)

var (
	ErrNotFound        = errors.New("share not found")
	ErrInvalidInput    = errors.New("invalid share input")
	ErrDownloadLimit   = errors.New("download limit reached")
	ErrInvalidPasscode = errors.New("invalid share passcode")
	ErrUnauthorized    = errors.New("authentication required")
	ErrForbidden       = errors.New("access denied")
	ErrGone            = errors.New("share is no longer available")
)

type ShareUser struct {
	UserID             string  `json:"user_id"`
	Username           string  `json:"username"`
	DisplayName        string  `json:"display_name"`
	PermissionOverride *string `json:"permission_override"`
}

type ShareUserInput struct {
	UserID             string  `json:"user_id"`
	PermissionOverride *string `json:"permission_override"`
}

type Share struct {
	ID               string      `json:"id"`
	Token            string      `json:"token"`
	OwnerID          string      `json:"owner_id"`
	OwnerName        string      `json:"owner_name"`
	TargetRelPath    string      `json:"target_rel_path"`
	TargetKind       string      `json:"target_kind"`
	Mode             string      `json:"mode"`
	Permission       string      `json:"permission"`
	HasPasscode      bool        `json:"has_passcode"`
	ExpiresAt        *string     `json:"expires_at"`
	MaxDownloads     *int        `json:"max_downloads"`
	DownloadCount    int         `json:"download_count"`
	MaxUploadBytes   *int64      `json:"max_upload_bytes"`
	MaxFileSizeBytes *int64      `json:"max_file_size_bytes"`
	UploadedBytes    int64       `json:"uploaded_bytes"`
	RevokedAt        *string     `json:"revoked_at"`
	Label            string      `json:"label"`
	CreatedAt        string      `json:"created_at"`
	Users            []ShareUser `json:"users"`
	EffectivePerm    string      `json:"effective_perm,omitempty"`
	Trashed          bool        `json:"trashed"`
	Broken           bool        `json:"broken"`
}

type CreateRequest struct {
	OwnerID          string
	TargetRelPath    string
	Mode             string
	Permission       string
	Passcode         string
	ExpiresAt        *string
	MaxDownloads     *int
	MaxUploadBytes   *int64
	MaxFileSizeBytes *int64
	Label            string
	Users            []ShareUserInput
}

// UpdateRequest uses nil outer pointers to leave fields unchanged and non-nil pointers to nil to clear nullable columns.
type UpdateRequest struct {
	Permission       *string
	Passcode         *string
	ExpiresAt        **string
	MaxDownloads     **int
	MaxUploadBytes   **int64
	MaxFileSizeBytes **int64
	Label            *string
	Users            *[]ShareUserInput
}

type ResolvedAccess struct {
	Share         Share
	EffectivePerm string
	SubRelPath    string
}

type Service struct {
	db                         *db.DB
	store                      *storage.Manager
	users                      *auth.UserStore
	defaultShareMaxUploadBytes int64
	defaultShareMaxFileBytes   int64
}

func NewService(database *db.DB, store *storage.Manager, users *auth.UserStore, defaultShareMaxUploadBytes, defaultShareMaxFileBytes int64) *Service {
	return &Service{
		db:                         database,
		store:                      store,
		users:                      users,
		defaultShareMaxUploadBytes: defaultShareMaxUploadBytes,
		defaultShareMaxFileBytes:   defaultShareMaxFileBytes,
	}
}

func ShareCookieName(token string) string {
	sum := sha256.Sum256([]byte(token))
	return "satchel_share_" + hex.EncodeToString(sum[:])[:12]
}

func (s *Service) Create(ctx context.Context, req CreateRequest) (Share, error) {
	if strings.TrimSpace(req.OwnerID) == "" {
		return Share{}, fmt.Errorf("%w: owner_id is required", ErrInvalidInput)
	}
	if !isValidMode(req.Mode) {
		return Share{}, fmt.Errorf("%w: mode must be token or users", ErrInvalidInput)
	}
	if !isValidPerm(req.Permission) {
		return Share{}, fmt.Errorf("%w: invalid permission", ErrInvalidInput)
	}
	if req.Mode == ModeToken && len(req.Users) > 0 {
		return Share{}, fmt.Errorf("%w: token shares cannot specify users", ErrInvalidInput)
	}
	if req.MaxDownloads != nil && *req.MaxDownloads < 0 {
		return Share{}, fmt.Errorf("%w: max_downloads must be >= 0", ErrInvalidInput)
	}
	if req.MaxUploadBytes != nil && *req.MaxUploadBytes < 0 {
		return Share{}, fmt.Errorf("%w: max_upload_bytes must be >= 0", ErrInvalidInput)
	}
	if req.MaxFileSizeBytes != nil && *req.MaxFileSizeBytes < 0 {
		return Share{}, fmt.Errorf("%w: max_file_size_bytes must be >= 0", ErrInvalidInput)
	}

	targetRel, err := storage.CleanRelPath(req.TargetRelPath)
	if err != nil {
		return Share{}, fmt.Errorf("%w: %v", ErrInvalidInput, err)
	}
	entry, err := s.store.Stat(ctx, req.OwnerID, targetRel)
	if err != nil {
		return Share{}, fmt.Errorf("stat share target: %w", err)
	}

	var expiresVal *string
	if req.ExpiresAt != nil {
		norm, err := normalizeTimestamp(*req.ExpiresAt)
		if err != nil {
			return Share{}, err
		}
		expiresVal = &norm
	}

	maxUpload := copyInt64Ptr(req.MaxUploadBytes)
	maxFile := copyInt64Ptr(req.MaxFileSizeBytes)
	if req.Mode == ModeToken && (req.Permission == PermUploader || req.Permission == PermEditor) {
		if maxUpload == nil && s.defaultShareMaxUploadBytes >= 0 {
			v := s.defaultShareMaxUploadBytes
			maxUpload = &v
		}
		if maxFile == nil && s.defaultShareMaxFileBytes >= 0 {
			v := s.defaultShareMaxFileBytes
			maxFile = &v
		}
	}

	var passcodeHash any
	if req.Mode == ModeToken && req.Passcode != "" {
		encoded, err := hashPasscode(req.Passcode)
		if err != nil {
			return Share{}, err
		}
		passcodeHash = encoded
	}

	id, err := randomHex(16)
	if err != nil {
		return Share{}, err
	}
	token, err := randomToken(32)
	if err != nil {
		return Share{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Share{}, fmt.Errorf("begin create share tx: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO shares (
			id, token, owner_id, target_rel_path, target_kind, mode, permission,
			passcode_hash, expires_at, max_downloads, download_count,
			max_upload_bytes, max_file_size_bytes, uploaded_bytes, revoked_at, label, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, NULL, ?, ?)`,
		id, token, req.OwnerID, targetRel, entry.Kind, req.Mode, req.Permission,
		passcodeHash, nullableStringPtr(expiresVal), nullableIntPtr(req.MaxDownloads),
		nullableInt64Ptr(maxUpload), nullableInt64Ptr(maxFile), req.Label, now,
	); err != nil {
		return Share{}, fmt.Errorf("insert share: %w", err)
	}

	if req.Mode == ModeUsers && len(req.Users) > 0 {
		if err := replaceShareUsersTx(ctx, tx, id, req.Users); err != nil {
			return Share{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return Share{}, fmt.Errorf("commit create share: %w", err)
	}

	return s.GetByID(ctx, req.OwnerID, id)
}

func (s *Service) Update(ctx context.Context, ownerID, shareID string, patch UpdateRequest) (Share, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Share{}, fmt.Errorf("begin update share tx: %w", err)
	}
	defer tx.Rollback()

	var mode, curPerm string
	var curMaxUpload, curMaxFile sql.NullInt64
	err = tx.QueryRowContext(
		ctx,
		`SELECT mode, permission, max_upload_bytes, max_file_size_bytes
		 FROM shares WHERE id = ? AND owner_id = ?`,
		shareID, ownerID,
	).Scan(&mode, &curPerm, &curMaxUpload, &curMaxFile)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Share{}, ErrNotFound
		}
		return Share{}, fmt.Errorf("lookup share for update: %w", err)
	}

	var sets []string
	var args []any
	nextPerm := curPerm

	if patch.Permission != nil {
		if !isValidPerm(*patch.Permission) {
			return Share{}, fmt.Errorf("%w: invalid permission", ErrInvalidInput)
		}
		nextPerm = *patch.Permission
		sets = append(sets, "permission = ?")
		args = append(args, nextPerm)
	}
	if patch.Passcode != nil {
		if *patch.Passcode == "" {
			sets = append(sets, "passcode_hash = NULL")
		} else {
			if mode != ModeToken {
				return Share{}, fmt.Errorf("%w: passcodes apply only to token shares", ErrInvalidInput)
			}
			encoded, err := hashPasscode(*patch.Passcode)
			if err != nil {
				return Share{}, err
			}
			sets = append(sets, "passcode_hash = ?")
			args = append(args, encoded)
		}
	}
	if patch.ExpiresAt != nil {
		if *patch.ExpiresAt == nil {
			sets = append(sets, "expires_at = NULL")
		} else {
			norm, err := normalizeTimestamp(**patch.ExpiresAt)
			if err != nil {
				return Share{}, err
			}
			sets = append(sets, "expires_at = ?")
			args = append(args, norm)
		}
	}
	if patch.MaxDownloads != nil {
		if *patch.MaxDownloads == nil {
			sets = append(sets, "max_downloads = NULL")
		} else {
			if **patch.MaxDownloads < 0 {
				return Share{}, fmt.Errorf("%w: max_downloads must be >= 0", ErrInvalidInput)
			}
			sets = append(sets, "max_downloads = ?")
			args = append(args, **patch.MaxDownloads)
		}
	}
	if patch.MaxUploadBytes != nil {
		if *patch.MaxUploadBytes == nil {
			sets = append(sets, "max_upload_bytes = NULL")
		} else {
			if **patch.MaxUploadBytes < 0 {
				return Share{}, fmt.Errorf("%w: max_upload_bytes must be >= 0", ErrInvalidInput)
			}
			sets = append(sets, "max_upload_bytes = ?")
			args = append(args, **patch.MaxUploadBytes)
		}
	}
	if patch.MaxFileSizeBytes != nil {
		if *patch.MaxFileSizeBytes == nil {
			sets = append(sets, "max_file_size_bytes = NULL")
		} else {
			if **patch.MaxFileSizeBytes < 0 {
				return Share{}, fmt.Errorf("%w: max_file_size_bytes must be >= 0", ErrInvalidInput)
			}
			sets = append(sets, "max_file_size_bytes = ?")
			args = append(args, **patch.MaxFileSizeBytes)
		}
	}
	if patch.Label != nil {
		sets = append(sets, "label = ?")
		args = append(args, *patch.Label)
	}

	// Enforce default caps when upgrading a token viewer share to uploader/editor without explicit limits.
	if mode == ModeToken && curPerm == PermViewer && (nextPerm == PermUploader || nextPerm == PermEditor) {
		if patch.MaxUploadBytes == nil && !curMaxUpload.Valid && s.defaultShareMaxUploadBytes >= 0 {
			sets = append(sets, "max_upload_bytes = ?")
			args = append(args, s.defaultShareMaxUploadBytes)
		}
		if patch.MaxFileSizeBytes == nil && !curMaxFile.Valid && s.defaultShareMaxFileBytes >= 0 {
			sets = append(sets, "max_file_size_bytes = ?")
			args = append(args, s.defaultShareMaxFileBytes)
		}
	}

	if len(sets) > 0 {
		args = append(args, shareID, ownerID)
		if _, err := tx.ExecContext(
			ctx,
			"UPDATE shares SET "+strings.Join(sets, ", ")+" WHERE id = ? AND owner_id = ?",
			args...,
		); err != nil {
			return Share{}, fmt.Errorf("update share: %w", err)
		}
	}

	if patch.Users != nil {
		if mode != ModeUsers && len(*patch.Users) > 0 {
			return Share{}, fmt.Errorf("%w: token shares cannot specify users", ErrInvalidInput)
		}
		if err := replaceShareUsersTx(ctx, tx, shareID, *patch.Users); err != nil {
			return Share{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return Share{}, fmt.Errorf("commit update share: %w", err)
	}

	return s.GetByID(ctx, ownerID, shareID)
}

func (s *Service) Revoke(ctx context.Context, ownerID, shareID string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND owner_id = ?`,
		now, shareID, ownerID,
	)
	if err != nil {
		return fmt.Errorf("revoke share: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check revoked share rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Service) GetByToken(ctx context.Context, token string) (Share, error) {
	if token == "" {
		return Share{}, ErrNotFound
	}
	row := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT s.id, s.token, s.owner_id, u.username, s.target_rel_path, s.target_kind,
		        s.mode, s.permission, s.passcode_hash, s.expires_at, s.max_downloads,
		        s.download_count, s.max_upload_bytes, s.max_file_size_bytes,
		        s.uploaded_bytes, s.revoked_at, s.label, s.created_at
		 FROM shares s
		 JOIN users u ON u.id = s.owner_id
		 WHERE s.token = ?`,
		token,
	)
	sh, err := scanShare(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Share{}, ErrNotFound
		}
		return Share{}, fmt.Errorf("get share by token: %w", err)
	}
	return sh, nil
}

func (s *Service) GetByID(ctx context.Context, ownerID, shareID string) (Share, error) {
	row := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT s.id, s.token, s.owner_id, u.username, s.target_rel_path, s.target_kind,
		        s.mode, s.permission, s.passcode_hash, s.expires_at, s.max_downloads,
		        s.download_count, s.max_upload_bytes, s.max_file_size_bytes,
		        s.uploaded_bytes, s.revoked_at, s.label, s.created_at
		 FROM shares s
		 JOIN users u ON u.id = s.owner_id
		 WHERE s.id = ? AND s.owner_id = ?`,
		shareID, ownerID,
	)
	sh, err := scanShare(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Share{}, ErrNotFound
		}
		return Share{}, fmt.Errorf("get share by id: %w", err)
	}
	users, err := s.loadShareUsers(ctx, sh.ID)
	if err != nil {
		return Share{}, err
	}
	sh.Users = users
	return sh, nil
}

func (s *Service) ListByOwner(ctx context.Context, ownerID string) ([]Share, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT s.id, s.token, s.owner_id, u.username, s.target_rel_path, s.target_kind,
		        s.mode, s.permission, s.passcode_hash, s.expires_at, s.max_downloads,
		        s.download_count, s.max_upload_bytes, s.max_file_size_bytes,
		        s.uploaded_bytes, s.revoked_at, s.label, s.created_at
		 FROM shares s
		 JOIN users u ON u.id = s.owner_id
		 WHERE s.owner_id = ?
		 ORDER BY s.created_at DESC, s.id DESC`,
		ownerID,
	)
	if err != nil {
		return nil, fmt.Errorf("list shares by owner: %w", err)
	}
	list := make([]Share, 0)
	for rows.Next() {
		sh, err := scanShare(rows)
		if err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan share: %w", err)
		}
		list = append(list, sh)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("iterate shares: %w", err)
	}
	rows.Close()

	for i := range list {
		users, err := s.loadShareUsers(ctx, list[i].ID)
		if err != nil {
			return nil, err
		}
		list[i].Users = users
	}

	trashedPaths, err := s.loadTrashPaths(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	for i := range list {
		if isTrashed(list[i].TargetRelPath, trashedPaths) {
			list[i].Trashed = true
			continue
		}
		if _, err := s.store.Stat(ctx, list[i].OwnerID, list[i].TargetRelPath); err != nil {
			if errors.Is(err, storage.ErrNotFound) || errors.Is(err, storage.ErrInvalidPath) {
				list[i].Broken = true
			} else {
				return nil, fmt.Errorf("stat share target %q: %w", list[i].TargetRelPath, err)
			}
		}
	}
	return list, nil
}

func (s *Service) ListWithUser(ctx context.Context, userID string) ([]Share, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT s.id, s.token, s.owner_id, u.username, s.target_rel_path, s.target_kind,
		        s.mode, s.permission, s.passcode_hash, s.expires_at, s.max_downloads,
		        s.download_count, s.max_upload_bytes, s.max_file_size_bytes,
		        s.uploaded_bytes, s.revoked_at, s.label, s.created_at,
		        su.permission_override
		 FROM shares s
		 JOIN share_users su ON su.share_id = s.id AND su.user_id = ?
		 JOIN users u ON u.id = s.owner_id
		 WHERE s.mode = 'users' AND s.revoked_at IS NULL
		 ORDER BY s.created_at DESC, s.id DESC`,
		userID,
	)
	if err != nil {
		return nil, fmt.Errorf("list shares with user: %w", err)
	}
	candidates := make([]Share, 0)
	now := time.Now().UTC()
	for rows.Next() {
		sh, override, err := scanShareWithOverride(rows)
		if err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan shared-with-user row: %w", err)
		}
		if isExpired(sh.ExpiresAt, now) {
			continue
		}
		if override.Valid && override.String != "" {
			sh.EffectivePerm = override.String
		} else {
			sh.EffectivePerm = sh.Permission
		}
		candidates = append(candidates, sh)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("iterate shared-with-user rows: %w", err)
	}
	rows.Close()

	trashByOwner := make(map[string][]string)
	result := make([]Share, 0, len(candidates))
	for _, sh := range candidates {
		paths, ok := trashByOwner[sh.OwnerID]
		if !ok {
			loaded, err := s.loadTrashPaths(ctx, sh.OwnerID)
			if err != nil {
				return nil, err
			}
			paths = loaded
			trashByOwner[sh.OwnerID] = paths
		}
		if isTrashed(sh.TargetRelPath, paths) {
			continue
		}
		result = append(result, sh)
	}
	return result, nil
}

func (s *Service) VerifyPasscode(ctx context.Context, token, passcode string) (string, error) {
	if token == "" {
		return "", ErrNotFound
	}
	var id string
	var passcodeHash, revokedAt, expiresAt sql.NullString
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT id, passcode_hash, revoked_at, expires_at FROM shares WHERE token = ?`,
		token,
	).Scan(&id, &passcodeHash, &revokedAt, &expiresAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrNotFound
		}
		return "", fmt.Errorf("lookup share passcode: %w", err)
	}
	if revokedAt.Valid {
		return "", ErrGone
	}
	if expiresAt.Valid {
		exp := expiresAt.String
		if isExpired(&exp, time.Now().UTC()) {
			return "", ErrGone
		}
	}
	if !passcodeHash.Valid || passcodeHash.String == "" {
		return "", ErrInvalidInput
	}
	parts := strings.Split(passcodeHash.String, ":")
	if len(parts) != 3 {
		return "", ErrInvalidPasscode
	}
	if !auth.VerifyPassword(passcode, parts[0], parts[1], parts[2]) {
		return "", ErrInvalidPasscode
	}
	return unlockCookieValue(id, passcodeHash.String), nil
}

func (s *Service) CheckShareCookie(ctx context.Context, shareID, cookieVal string) bool {
	if shareID == "" || cookieVal == "" {
		return false
	}
	var passcodeHash sql.NullString
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT passcode_hash FROM shares WHERE id = ?`,
		shareID,
	).Scan(&passcodeHash)
	if err != nil || !passcodeHash.Valid || passcodeHash.String == "" {
		return false
	}
	expected := unlockCookieValue(shareID, passcodeHash.String)
	return subtle.ConstantTimeCompare([]byte(cookieVal), []byte(expected)) == 1
}

func (s *Service) ResolveAccess(ctx context.Context, token string, user *auth.User, shareCookieVal string, subPath string) (ResolvedAccess, int, error) {
	sh, err := s.GetByToken(ctx, token)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return ResolvedAccess{}, http.StatusNotFound, ErrNotFound
		}
		return ResolvedAccess{}, http.StatusInternalServerError, err
	}
	if sh.RevokedAt != nil {
		return ResolvedAccess{}, http.StatusGone, ErrGone
	}
	if isExpired(sh.ExpiresAt, time.Now().UTC()) {
		return ResolvedAccess{}, http.StatusGone, ErrGone
	}

	var effectivePerm string
	switch sh.Mode {
	case ModeUsers:
		if user == nil {
			return ResolvedAccess{}, http.StatusUnauthorized, ErrUnauthorized
		}
		if user.ID == sh.OwnerID {
			effectivePerm = PermEditor
		} else {
			override, ok, err := s.lookupUserOverride(ctx, sh.ID, user.ID)
			if err != nil {
				return ResolvedAccess{}, http.StatusInternalServerError, err
			}
			if !ok {
				return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
			}
			if override != "" {
				effectivePerm = override
			} else {
				effectivePerm = sh.Permission
			}
		}
	case ModeToken:
		if sh.HasPasscode && !s.CheckShareCookie(ctx, sh.ID, shareCookieVal) {
			return ResolvedAccess{}, http.StatusUnauthorized, ErrUnauthorized
		}
		effectivePerm = sh.Permission
	default:
		return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
	}

	var cleanSub string
	if subPath != "" {
		cleanSub, err = storage.CleanRelPath(subPath)
		if err != nil {
			return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
		}
	}
	if sh.TargetKind == "file" && cleanSub != "" {
		return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
	}

	var fullRel string
	switch {
	case sh.TargetRelPath == "":
		fullRel = cleanSub
	case cleanSub == "":
		fullRel = sh.TargetRelPath
	default:
		fullRel = path.Join(sh.TargetRelPath, cleanSub)
	}
	fullRel, err = storage.CleanRelPath(fullRel)
	if err != nil {
		return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
	}
	if sh.TargetRelPath != "" && fullRel != sh.TargetRelPath && !strings.HasPrefix(fullRel, sh.TargetRelPath+"/") {
		return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
	}

	trashedPaths, err := s.loadTrashPaths(ctx, sh.OwnerID)
	if err != nil {
		return ResolvedAccess{}, http.StatusInternalServerError, err
	}
	if isTrashed(sh.TargetRelPath, trashedPaths) {
		return ResolvedAccess{}, http.StatusNotFound, ErrNotFound
	}

	if _, err := s.store.Stat(ctx, sh.OwnerID, sh.TargetRelPath); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return ResolvedAccess{}, http.StatusNotFound, ErrNotFound
		}
		if errors.Is(err, storage.ErrInvalidPath) {
			return ResolvedAccess{}, http.StatusForbidden, ErrForbidden
		}
		return ResolvedAccess{}, http.StatusInternalServerError, err
	}

	sh.EffectivePerm = effectivePerm
	return ResolvedAccess{
		Share:         sh,
		EffectivePerm: effectivePerm,
		SubRelPath:    fullRel,
	}, http.StatusOK, nil
}

func (s *Service) IncrementDownload(ctx context.Context, shareID string) error {
	res, err := s.db.SQL().ExecContext(
		ctx,
		`UPDATE shares
		 SET download_count = download_count + 1
		 WHERE id = ? AND (max_downloads IS NULL OR download_count < max_downloads)`,
		shareID,
	)
	if err != nil {
		return fmt.Errorf("increment download count: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check download increment rows: %w", err)
	}
	if affected == 0 {
		return ErrDownloadLimit
	}
	return nil
}

func (s *Service) SyncPathsOnMove(ctx context.Context, ownerID, oldRel, newRel string) error {
	oldClean, err := storage.CleanRelPath(oldRel)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidInput, err)
	}
	newClean, err := storage.CleanRelPath(newRel)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidInput, err)
	}
	if oldClean == "" || newClean == "" {
		return fmt.Errorf("%w: old and new paths cannot be empty", ErrInvalidInput)
	}
	if oldClean == newClean {
		return nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin sync paths tx: %w", err)
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(
		ctx,
		`UPDATE shares SET target_rel_path = ? WHERE owner_id = ? AND target_rel_path = ?`,
		newClean, ownerID, oldClean,
	); err != nil {
		return fmt.Errorf("sync exact share path: %w", err)
	}

	prefix := oldClean + "/"
	likePattern := escapeLike(prefix) + "%"
	rows, err := tx.QueryContext(
		ctx,
		`SELECT id, target_rel_path FROM shares WHERE owner_id = ? AND target_rel_path LIKE ? ESCAPE '\'`,
		ownerID, likePattern,
	)
	if err != nil {
		return fmt.Errorf("query child share paths: %w", err)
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
			return fmt.Errorf("scan child share path: %w", err)
		}
		// SQLite LIKE is case-insensitive for ASCII by default; verify exact prefix before rewriting.
		if !strings.HasPrefix(target, prefix) {
			continue
		}
		updates = append(updates, pathUpdate{
			id:      id,
			newPath: newClean + strings.TrimPrefix(target, oldClean),
		})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate child share paths: %w", err)
	}
	rows.Close()

	for _, upd := range updates {
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE shares SET target_rel_path = ? WHERE id = ? AND owner_id = ?`,
			upd.newPath, upd.id, ownerID,
		); err != nil {
			return fmt.Errorf("sync child share path %s: %w", upd.id, err)
		}
	}

	if _, err := tx.ExecContext(
		ctx,
		`UPDATE upload_sessions SET dest_rel_path = ? WHERE owner_id = ? AND dest_rel_path = ?`,
		newClean, ownerID, oldClean,
	); err != nil {
		return fmt.Errorf("sync exact upload session path: %w", err)
	}

	upRows, err := tx.QueryContext(
		ctx,
		`SELECT id, dest_rel_path FROM upload_sessions WHERE owner_id = ? AND dest_rel_path LIKE ? ESCAPE '\'`,
		ownerID, likePattern,
	)
	if err != nil {
		return fmt.Errorf("query child upload session paths: %w", err)
	}
	var upUpdates []pathUpdate
	for upRows.Next() {
		var id, dest string
		if err := upRows.Scan(&id, &dest); err != nil {
			upRows.Close()
			return fmt.Errorf("scan child upload session path: %w", err)
		}
		if !strings.HasPrefix(dest, prefix) {
			continue
		}
		upUpdates = append(upUpdates, pathUpdate{
			id:      id,
			newPath: newClean + strings.TrimPrefix(dest, oldClean),
		})
	}
	if err := upRows.Err(); err != nil {
		upRows.Close()
		return fmt.Errorf("iterate child upload session paths: %w", err)
	}
	upRows.Close()

	for _, upd := range upUpdates {
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE upload_sessions SET dest_rel_path = ? WHERE id = ? AND owner_id = ?`,
			upd.newPath, upd.id, ownerID,
		); err != nil {
			return fmt.Errorf("sync child upload session path %s: %w", upd.id, err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit sync paths: %w", err)
	}
	return nil
}

func (s *Service) loadShareUsers(ctx context.Context, shareID string) ([]ShareUser, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT su.user_id, u.username, u.display_name, su.permission_override
		 FROM share_users su
		 JOIN users u ON u.id = su.user_id
		 WHERE su.share_id = ?
		 ORDER BY u.username ASC`,
		shareID,
	)
	if err != nil {
		return nil, fmt.Errorf("load share users: %w", err)
	}
	defer rows.Close()

	users := make([]ShareUser, 0)
	for rows.Next() {
		var su ShareUser
		var override sql.NullString
		if err := rows.Scan(&su.UserID, &su.Username, &su.DisplayName, &override); err != nil {
			return nil, fmt.Errorf("scan share user: %w", err)
		}
		if override.Valid {
			v := override.String
			su.PermissionOverride = &v
		}
		users = append(users, su)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate share users: %w", err)
	}
	return users, nil
}

func (s *Service) lookupUserOverride(ctx context.Context, shareID, userID string) (string, bool, error) {
	var override sql.NullString
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT permission_override FROM share_users WHERE share_id = ? AND user_id = ?`,
		shareID, userID,
	).Scan(&override)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", false, nil
		}
		return "", false, fmt.Errorf("lookup share user override: %w", err)
	}
	if override.Valid {
		return override.String, true, nil
	}
	return "", true, nil
}

func (s *Service) loadTrashPaths(ctx context.Context, ownerID string) ([]string, error) {
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT original_rel_path FROM trash_items WHERE owner_id = ?`,
		ownerID,
	)
	if err != nil {
		return nil, fmt.Errorf("load trash paths: %w", err)
	}
	defer rows.Close()

	var paths []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, fmt.Errorf("scan trash path: %w", err)
		}
		paths = append(paths, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate trash paths: %w", err)
	}
	return paths, nil
}

func replaceShareUsersTx(ctx context.Context, tx *sql.Tx, shareID string, users []ShareUserInput) error {
	seen := make(map[string]struct{}, len(users))
	for _, su := range users {
		if strings.TrimSpace(su.UserID) == "" {
			return fmt.Errorf("%w: user_id is required", ErrInvalidInput)
		}
		if _, dup := seen[su.UserID]; dup {
			return fmt.Errorf("%w: duplicate user_id %q", ErrInvalidInput, su.UserID)
		}
		seen[su.UserID] = struct{}{}
		if su.PermissionOverride != nil && !isValidPerm(*su.PermissionOverride) {
			return fmt.Errorf("%w: invalid permission_override", ErrInvalidInput)
		}
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM users WHERE id = ?`, su.UserID).Scan(&exists); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("%w: user %q not found", ErrInvalidInput, su.UserID)
			}
			return fmt.Errorf("verify share user %q: %w", su.UserID, err)
		}
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM share_users WHERE share_id = ?`, shareID); err != nil {
		return fmt.Errorf("clear share users: %w", err)
	}
	for _, su := range users {
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO share_users (share_id, user_id, permission_override) VALUES (?, ?, ?)`,
			shareID, su.UserID, nullableStringPtr(su.PermissionOverride),
		); err != nil {
			return fmt.Errorf("insert share user: %w", err)
		}
	}
	return nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanShare(scanner rowScanner) (Share, error) {
	var sh Share
	var passcodeHash, expiresAt, revokedAt sql.NullString
	var maxDownloads sql.NullInt64
	var maxUpload, maxFile sql.NullInt64
	if err := scanner.Scan(
		&sh.ID, &sh.Token, &sh.OwnerID, &sh.OwnerName, &sh.TargetRelPath, &sh.TargetKind,
		&sh.Mode, &sh.Permission, &passcodeHash, &expiresAt, &maxDownloads,
		&sh.DownloadCount, &maxUpload, &maxFile, &sh.UploadedBytes, &revokedAt, &sh.Label, &sh.CreatedAt,
	); err != nil {
		return Share{}, err
	}
	applyNullableShareFields(&sh, passcodeHash, expiresAt, maxDownloads, maxUpload, maxFile, revokedAt)
	sh.Users = make([]ShareUser, 0)
	return sh, nil
}

func scanShareWithOverride(scanner rowScanner) (Share, sql.NullString, error) {
	var sh Share
	var passcodeHash, expiresAt, revokedAt, override sql.NullString
	var maxDownloads sql.NullInt64
	var maxUpload, maxFile sql.NullInt64
	if err := scanner.Scan(
		&sh.ID, &sh.Token, &sh.OwnerID, &sh.OwnerName, &sh.TargetRelPath, &sh.TargetKind,
		&sh.Mode, &sh.Permission, &passcodeHash, &expiresAt, &maxDownloads,
		&sh.DownloadCount, &maxUpload, &maxFile, &sh.UploadedBytes, &revokedAt, &sh.Label, &sh.CreatedAt,
		&override,
	); err != nil {
		return Share{}, sql.NullString{}, err
	}
	applyNullableShareFields(&sh, passcodeHash, expiresAt, maxDownloads, maxUpload, maxFile, revokedAt)
	sh.Users = make([]ShareUser, 0)
	return sh, override, nil
}

func applyNullableShareFields(
	sh *Share,
	passcodeHash, expiresAt sql.NullString,
	maxDownloads, maxUpload, maxFile sql.NullInt64,
	revokedAt sql.NullString,
) {
	sh.HasPasscode = passcodeHash.Valid && passcodeHash.String != ""
	if expiresAt.Valid {
		v := expiresAt.String
		sh.ExpiresAt = &v
	}
	if maxDownloads.Valid {
		v := int(maxDownloads.Int64)
		sh.MaxDownloads = &v
	}
	if maxUpload.Valid {
		v := maxUpload.Int64
		sh.MaxUploadBytes = &v
	}
	if maxFile.Valid {
		v := maxFile.Int64
		sh.MaxFileSizeBytes = &v
	}
	if revokedAt.Valid {
		v := revokedAt.String
		sh.RevokedAt = &v
	}
}

func hashPasscode(passcode string) (string, error) {
	kdf, saltHex, hashHex, err := auth.HashPassword(passcode)
	if err != nil {
		return "", err
	}
	return kdf + ":" + saltHex + ":" + hashHex, nil
}

func unlockCookieValue(shareID, passcodeHash string) string {
	sum := sha256.Sum256([]byte(shareID + ":" + passcodeHash))
	return hex.EncodeToString(sum[:])
}

func normalizeTimestamp(raw string) (string, error) {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("%w: expires_at must be RFC3339", ErrInvalidInput)
	}
	return t.UTC().Format(time.RFC3339), nil
}

func isExpired(expiresAt *string, now time.Time) bool {
	if expiresAt == nil || *expiresAt == "" {
		return false
	}
	exp, err := time.Parse(time.RFC3339, *expiresAt)
	if err != nil {
		return true
	}
	return !now.Before(exp)
}

func isTrashed(targetRel string, trashedPaths []string) bool {
	for _, orig := range trashedPaths {
		if orig == "" {
			continue
		}
		if targetRel == orig || strings.HasPrefix(targetRel, orig+"/") {
			return true
		}
	}
	return false
}

func isValidMode(mode string) bool {
	return mode == ModeToken || mode == ModeUsers
}

func isValidPerm(perm string) bool {
	return perm == PermViewer || perm == PermUploader || perm == PermEditor
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate random bytes: %w", err)
	}
	return hex.EncodeToString(b), nil
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate random token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func copyInt64Ptr(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func nullableStringPtr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullableIntPtr(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

func nullableInt64Ptr(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func escapeLike(s string) string {
	return likeEscaper.Replace(s)
}
