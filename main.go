package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"satchel/internal/api"
	"satchel/internal/audit"
	"satchel/internal/auth"
	"satchel/internal/config"
	"satchel/internal/db"
	"satchel/internal/shares"
	"satchel/internal/storage"
)

//go:embed all:web/dist
var embeddedWeb embed.FS

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

	database, err := db.Open(cfg.DataDir)
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer func() {
		if err := database.Close(); err != nil {
			log.Printf("close db: %v", err)
		}
	}()

	auditor := audit.NewLogger(database)
	userStore := auth.NewUserStore(database)
	if err := userStore.BootstrapAdmin(context.Background(), cfg.AdminUser, cfg.AdminPassword); err != nil {
		log.Fatalf("bootstrap admin: %v", err)
	}

	sessionStore := auth.NewSessionStore(database, cfg.CookieSecure, cfg.TrustedProxies)
	store := storage.NewManager(database, cfg.DataDir)
	shareSvc := shares.NewService(database, store, userStore, cfg.ShareMaxUploadBytes, cfg.ShareMaxFileBytes)

	staticFS, err := fs.Sub(embeddedWeb, "web/dist")
	if err != nil {
		log.Fatalf("sub embedded web fs: %v", err)
	}

	handler := api.NewHandler(api.Deps{
		Cfg:      cfg,
		DB:       database,
		Audit:    auditor,
		Users:    userStore,
		Sessions: sessionStore,
		LoginRL:  auth.NewRateLimiter(10, 15*time.Minute),
		ShareRL:  auth.NewRateLimiter(10, 15*time.Minute),
		UploadRL: auth.NewRateLimiter(600, time.Minute),
		Storage:  store,
		Shares:   shareSvc,
		StaticFS: staticFS,
	})

	// Leave global ReadTimeout/WriteTimeout unset so streaming uploads/downloads can run;
	// securityMiddleware applies a 30s deadline and streaming routes extend it.
	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		runCleanupLoop(ctx, sessionStore, store, auditor)
	}()

	errCh := make(chan error, 1)
	go func() {
		log.Printf("satchel listening on %s", cfg.ListenAddr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			log.Printf("server error: %v", err)
		}
		stop()
	case <-ctx.Done():
		log.Printf("shutting down...")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
	wg.Wait()
}

func runCleanupLoop(ctx context.Context, sessions *auth.SessionStore, store *storage.Manager, auditor *audit.Logger) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := sessions.PurgeExpired(ctx); err != nil && ctx.Err() == nil {
				log.Printf("purge expired sessions: %v", err)
			} else if n > 0 {
				log.Printf("purged %d expired sessions", n)
			}
			if n, err := store.CleanupExpiredUploads(ctx); err != nil && ctx.Err() == nil {
				log.Printf("cleanup expired uploads: %v", err)
			} else if n > 0 {
				log.Printf("cleaned %d expired/orphan uploads", n)
			}
			if n, err := store.PurgeExpiredTrash(ctx); err != nil && ctx.Err() == nil {
				log.Printf("purge expired trash: %v", err)
			} else if n > 0 {
				log.Printf("purged %d expired trash items", n)
			}
			if n, err := auditor.Prune(ctx, 90, 50000); err != nil && ctx.Err() == nil {
				log.Printf("prune audit logs: %v", err)
			} else if n > 0 {
				log.Printf("pruned %d audit log rows", n)
			}
		}
	}
}
