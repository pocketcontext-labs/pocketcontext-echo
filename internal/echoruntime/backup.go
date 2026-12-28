package echoruntime

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"strings"

	_ "github.com/mattn/go-sqlite3"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-core/sqliteuri"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
)

// BackupScrubTables lists tables cleared from portable backup snapshots so
// write-only credentials and transient sync queues never leak into archives.
var BackupScrubTables = []string{"ingest_tokens", "refresh_requests", "sync_requests"}

// InPlaceRestorePreserveTables lists tables kept untouched during live HTTP
// portable restore so active owner sessions, ingest tokens, and app settings survive.
var InPlaceRestorePreserveTables = []string{"ingest_tokens", "refresh_requests", "sync_requests", "echo_settings"}

// CreatePortableBackup writes a sanitized drop-backup/v1 ZIP archive to dstPath.
// Live ingest tokens and PocketBase auth secrets are scrubbed from the snapshot DB.
func CreatePortableBackup(ctx context.Context, dstPath, liveDB, localDir, tempDir string, extraLocal []portablebackup.ExtraFile, maxBytes int64) error {
	return portablebackup.Create(ctx, dstPath, portablebackup.CreateOptions{
		App:          "echo",
		Version:      buildinfo.Version,
		LiveDB:       liveDB,
		LocalDir:     localDir,
		ExcludeLocal: []string{"echo.db", "echo.db-wal", "echo.db-shm"},
		ExtraLocal:   extraLocal,
		MaxBytes:     maxBytes,
		TempDir:      tempDir,
		SanitizeDB:   sanitizeEchoBackupDB,
	})
}

// WritePortableBackup streams a sanitized drop-backup/v1 ZIP archive to w.
func WritePortableBackup(ctx context.Context, w io.Writer, liveDB, localDir, tempDir string, maxBytes int64) error {
	return portablebackup.Write(ctx, w, portablebackup.CreateOptions{
		App:          "echo",
		Version:      buildinfo.Version,
		LiveDB:       liveDB,
		LocalDir:     localDir,
		ExcludeLocal: []string{"echo.db", "echo.db-wal", "echo.db-shm"},
		MaxBytes:     maxBytes,
		TempDir:      tempDir,
		SanitizeDB:   sanitizeEchoBackupDB,
	})
}

func sanitizeEchoBackupDB(ctx context.Context, dbPath string) error {
	if err := portablebackup.ScrubPocketBaseAuthSnapshot(ctx, dbPath); err != nil {
		return err
	}
	return mirror.ScrubTables(ctx, dbPath, BackupScrubTables...)
}

// ReconcileRestoredOwner aligns the restored users account with the target owner email
// and clears any stale ingest tokens and transient sync rows.
func ReconcileRestoredOwner(ctx context.Context, dbPath, ownerEmail string, _ bool, _ bool) error {
	ownerEmail = strings.TrimSpace(ownerEmail)
	if ownerEmail != "" {
		u := sqliteuri.File(dbPath)
		u.RawQuery = "_busy_timeout=5000"
		db, err := sql.Open("sqlite3", u.String())
		if err != nil {
			return err
		}
		var hasUsers int
		err = db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='users'").Scan(&hasUsers)
		if err == nil && hasUsers > 0 {
			_, err = db.ExecContext(ctx, "UPDATE users SET email = ? WHERE id = (SELECT id FROM users ORDER BY created ASC LIMIT 1)", ownerEmail)
		}
		closeErr := db.Close()
		if err != nil {
			return fmt.Errorf("reconcile owner email: %w", err)
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return mirror.ScrubTables(ctx, dbPath, BackupScrubTables...)
}
