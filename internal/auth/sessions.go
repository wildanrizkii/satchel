package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"

	"satchel/internal/db"
)

const (
	SessionCookieName    = "satchel_session"
	SessionTTL           = 24 * time.Hour
	sessionTouchInterval = time.Minute
)

type SessionStore struct {
	db               *db.DB
	cookieSecureMode string
	trusted          []net.IPNet
}

func NewSessionStore(database *db.DB, cookieSecureMode string, trusted []net.IPNet) *SessionStore {
	return &SessionStore{
		db:               database,
		cookieSecureMode: cookieSecureMode,
		trusted:          trusted,
	}
}

func (s *SessionStore) Create(ctx context.Context, userID, ip, ua string) (string, time.Time, error) {
	rawToken, err := randomHex(32)
	if err != nil {
		return "", time.Time{}, err
	}
	now := time.Now().UTC()
	exp := now.Add(SessionTTL)
	nowStr := now.Format(time.RFC3339)
	expStr := exp.Format(time.RFC3339)

	_, err = s.db.SQL().ExecContext(
		ctx,
		`INSERT INTO sessions (token_hash, user_id, ip, user_agent, created_at, expires_at, last_seen_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		hashToken(rawToken), userID, ip, ua, nowStr, expStr, nowStr,
	)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("create session: %w", err)
	}
	return rawToken, exp, nil
}

func (s *SessionStore) Lookup(ctx context.Context, rawToken string) (User, error) {
	if strings.TrimSpace(rawToken) == "" {
		return User{}, ErrNotFound
	}
	tokenHash := hashToken(rawToken)

	var u User
	var email sql.NullString
	var quota sql.NullInt64
	var disabled int
	var expiresAtStr, lastSeenStr string
	err := s.db.SQL().QueryRowContext(
		ctx,
		`SELECT u.id, u.username, u.display_name, u.email, u.role, u.quota_bytes, u.used_bytes, u.disabled, u.created_at, u.updated_at,
		        s.expires_at, s.last_seen_at
		 FROM sessions s
		 JOIN users u ON u.id = s.user_id
		 WHERE s.token_hash = ?`,
		tokenHash,
	).Scan(
		&u.ID, &u.Username, &u.DisplayName, &email, &u.Role, &quota, &u.UsedBytes, &disabled, &u.CreatedAt, &u.UpdatedAt,
		&expiresAtStr, &lastSeenStr,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("lookup session: %w", err)
	}

	now := time.Now().UTC()
	exp, err := time.Parse(time.RFC3339, expiresAtStr)
	if err != nil || !now.Before(exp) {
		return User{}, ErrNotFound
	}
	u.Disabled = disabled != 0
	if u.Disabled {
		return User{}, ErrNotFound
	}
	if email.Valid && email.String != "" {
		e := email.String
		u.Email = &e
	}
	if quota.Valid {
		v := quota.Int64
		u.QuotaBytes = &v
	}

	if lastSeen, err := time.Parse(time.RFC3339, lastSeenStr); err != nil || now.Sub(lastSeen) > sessionTouchInterval {
		_, _ = s.db.SQL().ExecContext(
			ctx,
			`UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?`,
			now.Format(time.RFC3339), tokenHash,
		)
	}
	return u, nil
}

func (s *SessionStore) Delete(ctx context.Context, rawToken string) error {
	if rawToken == "" {
		return nil
	}
	if _, err := s.db.SQL().ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, hashToken(rawToken)); err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	return nil
}

func (s *SessionStore) PurgeExpired(ctx context.Context) (int64, error) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	res, err := s.db.SQL().ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, nowStr)
	if err != nil {
		return 0, fmt.Errorf("purge expired sessions: %w", err)
	}
	return res.RowsAffected()
}

func (s *SessionStore) SetCookie(w http.ResponseWriter, r *http.Request, rawToken string, exp time.Time) {
	maxAge := int(time.Until(exp).Seconds())
	if maxAge < 0 {
		maxAge = 0
	}
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		Expires:  exp,
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   ShouldSetSecureCookie(s.cookieSecureMode, r, s.trusted),
	})
}

func (s *SessionStore) ClearCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   ShouldSetSecureCookie(s.cookieSecureMode, r, s.trusted),
	})
}

func (s *SessionStore) ReadCookie(r *http.Request) string {
	c, err := r.Cookie(SessionCookieName)
	if err != nil {
		return ""
	}
	return c.Value
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

type SessionInfo struct {
	ID         string `json:"id"`
	IP         string `json:"ip"`
	UserAgent  string `json:"user_agent"`
	CreatedAt  string `json:"created_at"`
	ExpiresAt  string `json:"expires_at"`
	LastSeenAt string `json:"last_seen_at"`
	Current    bool   `json:"current"`
}

func (s *SessionStore) ListByUser(ctx context.Context, userID, currentRawToken string) ([]SessionInfo, error) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	currentHash := ""
	if strings.TrimSpace(currentRawToken) != "" {
		currentHash = hashToken(currentRawToken)
	}
	rows, err := s.db.SQL().QueryContext(
		ctx,
		`SELECT token_hash, ip, user_agent, created_at, expires_at, last_seen_at
		 FROM sessions
		 WHERE user_id = ? AND expires_at > ?
		 ORDER BY last_seen_at DESC`,
		userID, nowStr,
	)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	defer rows.Close()

	items := make([]SessionInfo, 0)
	for rows.Next() {
		var tokenHash string
		var info SessionInfo
		if err := rows.Scan(&tokenHash, &info.IP, &info.UserAgent, &info.CreatedAt, &info.ExpiresAt, &info.LastSeenAt); err != nil {
			return nil, fmt.Errorf("scan session: %w", err)
		}
		if len(tokenHash) >= 16 {
			info.ID = tokenHash[:16]
		} else {
			info.ID = tokenHash
		}
		info.Current = currentHash != "" && tokenHash == currentHash
		items = append(items, info)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate sessions: %w", err)
	}
	return items, nil
}

func (s *SessionStore) RevokeByID(ctx context.Context, userID, sessionID string) error {
	id := strings.ToLower(strings.TrimSpace(sessionID))
	if len(id) != 16 {
		return ErrNotFound
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ?`,
		userID, id,
	)
	if err != nil {
		return fmt.Errorf("revoke session: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check revoked session rows: %w", err)
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SessionStore) RevokeOthers(ctx context.Context, userID, currentRawToken string) (int64, error) {
	if strings.TrimSpace(currentRawToken) == "" {
		return 0, ErrNotFound
	}
	res, err := s.db.SQL().ExecContext(
		ctx,
		`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`,
		userID, hashToken(currentRawToken),
	)
	if err != nil {
		return 0, fmt.Errorf("revoke other sessions: %w", err)
	}
	return res.RowsAffected()
}
