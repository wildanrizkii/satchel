package audit

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"satchel/internal/db"
)

const (
	defaultLimit = 50
	maxLimit     = 200
)

type Entry struct {
	ID          int64   `json:"id"`
	Time        string  `json:"time"`
	ActorUserID *string `json:"actor_user_id"`
	ShareID     *string `json:"share_id"`
	Action      string  `json:"action"`
	Status      string  `json:"status"`
	IP          string  `json:"ip"`
	TargetPath  string  `json:"target_path"`
	Details     string  `json:"details"`
}

type Filter struct {
	Action      string
	Status      string
	ActorUserID string
	Query       string
	Page        int
	Limit       int
}

type Logger struct {
	db *db.DB
}

func NewLogger(database *db.DB) *Logger {
	return &Logger{db: database}
}

func (l *Logger) Record(ctx context.Context, e Entry) error {
	if e.Time == "" {
		e.Time = time.Now().UTC().Format(time.RFC3339)
	}
	_, err := l.db.SQL().ExecContext(
		ctx,
		`INSERT INTO audit_logs (time, actor_user_id, share_id, action, status, ip, target_path, details)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.Time,
		nullableString(e.ActorUserID),
		nullableString(e.ShareID),
		e.Action,
		e.Status,
		e.IP,
		e.TargetPath,
		e.Details,
	)
	if err != nil {
		return fmt.Errorf("record audit log: %w", err)
	}
	return nil
}

func (l *Logger) List(ctx context.Context, f Filter) ([]Entry, int, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	page := f.Page
	if page < 1 {
		page = 1
	}
	offset := (page - 1) * limit

	var clauses []string
	var args []any
	if f.Action != "" {
		clauses = append(clauses, "action = ?")
		args = append(args, f.Action)
	}
	if f.Status != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, f.Status)
	}
	if f.ActorUserID != "" {
		clauses = append(clauses, "actor_user_id = ?")
		args = append(args, f.ActorUserID)
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		pattern := "%" + escapeLike(q) + "%"
		clauses = append(clauses, `(action LIKE ? ESCAPE '\' OR target_path LIKE ? ESCAPE '\' OR details LIKE ? ESCAPE '\' OR ip LIKE ? ESCAPE '\')`)
		args = append(args, pattern, pattern, pattern, pattern)
	}

	where := ""
	if len(clauses) > 0 {
		where = " WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	if err := l.db.SQL().QueryRowContext(ctx, "SELECT COUNT(*) FROM audit_logs"+where, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count audit logs: %w", err)
	}

	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := l.db.SQL().QueryContext(
		ctx,
		`SELECT id, time, actor_user_id, share_id, action, status, ip, target_path, details
		 FROM audit_logs`+where+` ORDER BY time DESC, id DESC LIMIT ? OFFSET ?`,
		queryArgs...,
	)
	if err != nil {
		return nil, 0, fmt.Errorf("list audit logs: %w", err)
	}
	defer rows.Close()

	entries := make([]Entry, 0)
	for rows.Next() {
		var e Entry
		var actorID, shareID sql.NullString
		if err := rows.Scan(&e.ID, &e.Time, &actorID, &shareID, &e.Action, &e.Status, &e.IP, &e.TargetPath, &e.Details); err != nil {
			return nil, 0, fmt.Errorf("scan audit log: %w", err)
		}
		if actorID.Valid {
			v := actorID.String
			e.ActorUserID = &v
		}
		if shareID.Valid {
			v := shareID.String
			e.ShareID = &v
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate audit logs: %w", err)
	}
	return entries, total, nil
}

func (l *Logger) Prune(ctx context.Context, maxAgeDays, maxRows int) (int64, error) {
	tx, err := l.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin audit prune tx: %w", err)
	}
	defer tx.Rollback()

	var totalDeleted int64
	if maxAgeDays > 0 {
		cutoff := time.Now().UTC().AddDate(0, 0, -maxAgeDays).Format(time.RFC3339)
		res, err := tx.ExecContext(ctx, `DELETE FROM audit_logs WHERE time < ?`, cutoff)
		if err != nil {
			return 0, fmt.Errorf("prune audit logs by age: %w", err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("audit prune age rows affected: %w", err)
		}
		totalDeleted += n
	}
	if maxRows > 0 {
		res, err := tx.ExecContext(
			ctx,
			`DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY time DESC, id DESC LIMIT ?)`,
			maxRows,
		)
		if err != nil {
			return 0, fmt.Errorf("prune audit logs by count: %w", err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("audit prune count rows affected: %w", err)
		}
		totalDeleted += n
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit audit prune tx: %w", err)
	}
	return totalDeleted, nil
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func escapeLike(s string) string {
	return likeEscaper.Replace(s)
}

func nullableString(p *string) any {
	if p == nil || *p == "" {
		return nil
	}
	return *p
}
