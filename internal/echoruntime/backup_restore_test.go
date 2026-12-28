package echoruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
)

func TestPortableBackupAndRestoreInPlaceRoundTrip(t *testing.T) {
	// 1. Seed source Echo workspace with domain records, an ingest token, and settings.
	srcApp := newMigratedTestApp(t)
	_, err := IngestBatch(srcApp, IngestBatchRequest{
		Source:  "extension",
		Surface: "active_chat",
		Chats: []IngestChat{
			{
				JID:                "120363011122233@g.us",
				ChatType:           "group",
				Title:              "Backup Founders",
				LastMessageAt:      "2026-12-28T09:00:00Z",
				LastMessagePreview: "Backup verified!",
			},
		},
		Messages: []IngestMessage{
			{
				ChatJID:    "120363011122233@g.us",
				ChatTitle:  "Backup Founders",
				ChatType:   "group",
				MessageUID: "false_120363011122233@g.us_BK1",
				SenderName: "Ada Lovelace",
				Body:       "Backup verified!",
				SentAt:     "2026-12-28T09:00:00Z",
			},
		},
		Members: []IngestChatMember{
			{
				ChatJID:     "120363011122233@g.us",
				ChatTitle:   "Backup Founders",
				DisplayName: "Ada Lovelace",
				Role:        "Group admin",
			},
		},
	})
	if err != nil {
		t.Fatalf("seed source workspace: %v", err)
	}
	srcTok, _, err := CreateIngestToken(srcApp, "Source Laptop")
	if err != nil {
		t.Fatalf("create source token: %v", err)
	}
	if _, err := SetMCPRedirectExceptions(srcApp, []string{"https://source.example/cb"}); err != nil {
		t.Fatalf("set source settings: %v", err)
	}

	// Create sanitized portable backup ZIP from source workspace.
	srcDB := filepath.Join(srcApp.DataDir(), "data.db")
	zipPath := filepath.Join(t.TempDir(), "echo-portable-backup.zip")
	if err := CreatePortableBackup(context.Background(), zipPath, srcDB, srcApp.DataDir(), t.TempDir(), nil, portablebackup.DefaultMaxBytes); err != nil {
		t.Fatalf("CreatePortableBackup: %v", err)
	}

	// 2. Seed target Echo workspace with DIFFERENT domain data, its own token, and its own settings.
	dstApp := newMigratedTestApp(t)
	_, err = IngestBatch(dstApp, IngestBatchRequest{
		Source: "whatsapp_export",
		Messages: []IngestMessage{
			{
				ChatTitle:  "Old Ephemeral Chat",
				SenderName: "Old Sender",
				Body:       "Should be replaced on restore",
				SentAt:     "2026-12-01T10:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("seed target workspace: %v", err)
	}
	dstTok, dstSecret, err := CreateIngestToken(dstApp, "Target Chrome")
	if err != nil {
		t.Fatalf("create target token: %v", err)
	}
	if _, err := SetMCPRedirectExceptions(dstApp, []string{"https://target.example/cb"}); err != nil {
		t.Fatalf("set target settings: %v", err)
	}

	// 3. Restore portable backup in place into target DB.
	dstDB := filepath.Join(dstApp.DataDir(), "data.db")
	res, err := mirror.RestorePortableBackupInPlace(context.Background(), mirror.RestoreInPlaceOptions{
		ExpectedApp:      "echo",
		ArchivePath:      zipPath,
		TargetDBPath:     dstDB,
		TargetStorageDir: filepath.Join(dstApp.DataDir(), "storage"),
		TempDir:          t.TempDir(),
		MaxBytes:         maxRestoreBodyBytes,
		PreserveTables:   InPlaceRestorePreserveTables,
	})
	if err != nil {
		t.Fatalf("RestorePortableBackupInPlace: %v", err)
	}
	if res.App != "echo" || res.Format != portablebackup.FormatV1 || res.TotalRows == 0 {
		t.Fatalf("unexpected restore summary: %+v", res)
	}

	// Verify domain tables now match source workspace (and old target data was replaced).
	chats, err := dstApp.FindAllRecords("chats")
	if err != nil {
		t.Fatalf("FindAllRecords chats: %v", err)
	}
	if len(chats) != 1 || chats[0].GetString("title") != "Backup Founders" {
		t.Fatalf("expected restored chat 'Backup Founders', got %d chats: %+v", len(chats), chats)
	}
	msgs, err := dstApp.FindAllRecords("messages")
	if err != nil {
		t.Fatalf("FindAllRecords messages: %v", err)
	}
	if len(msgs) != 1 || msgs[0].GetString("body") != "Backup verified!" {
		t.Fatalf("expected restored message 'Backup verified!', got %d msgs", len(msgs))
	}
	members, err := dstApp.FindAllRecords("chat_members")
	if err != nil {
		t.Fatalf("FindAllRecords chat_members: %v", err)
	}
	if len(members) != 1 || members[0].GetString("display_name") != "Ada Lovelace" {
		t.Fatalf("expected restored member 'Ada Lovelace', got %d members", len(members))
	}

	// Verify target's live ingest token and settings survived untouched (and source token did not leak).
	tokRec, err := AuthenticateIngestToken(dstApp, dstSecret)
	if err != nil || tokRec.Id != dstTok.ID {
		t.Fatalf("expected target ingest token to remain active after restore: %v", err)
	}
	allTokens, err := dstApp.FindAllRecords("ingest_tokens")
	if err != nil {
		t.Fatalf("list target ingest_tokens: %v", err)
	}
	if len(allTokens) != 1 || allTokens[0].Id == srcTok.ID {
		t.Fatalf("expected only target ingest token preserved, got %d tokens", len(allTokens))
	}
	redirects, err := MCPRedirectExceptions(dstApp)
	if err != nil || len(redirects) != 1 || redirects[0] != "https://target.example/cb" {
		t.Fatalf("expected target echo_settings preserved, got %v (err=%v)", redirects, err)
	}
}

func TestStreamRestoreUploadToFile(t *testing.T) {
	payload := []byte("PK\x03\x04dummy-zip-bytes")

	t.Run("multipart/form-data file field", func(t *testing.T) {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		fw, err := mw.CreateFormFile("file", "backup.zip")
		if err != nil {
			t.Fatalf("CreateFormFile: %v", err)
		}
		_, _ = fw.Write(payload)
		_ = mw.Close()

		req := httptest.NewRequest(http.MethodPost, "/api/echo/portable-restore", &body)
		req.Header.Set("Content-Type", mw.FormDataContentType())

		var dst bytes.Buffer
		n, err := streamRestoreUploadToFile(req, &dst, 1024)
		if err != nil {
			t.Fatalf("streamRestoreUploadToFile multipart: %v", err)
		}
		if n != int64(len(payload)) || !bytes.Equal(dst.Bytes(), payload) {
			t.Fatalf("unexpected multipart output: n=%d got=%q", n, dst.Bytes())
		}
	})

	t.Run("raw application/zip body", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/echo/portable-restore", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/zip")

		var dst bytes.Buffer
		n, err := streamRestoreUploadToFile(req, &dst, 1024)
		if err != nil {
			t.Fatalf("streamRestoreUploadToFile raw: %v", err)
		}
		if n != int64(len(payload)) || !bytes.Equal(dst.Bytes(), payload) {
			t.Fatalf("unexpected raw output: n=%d got=%q", n, dst.Bytes())
		}
	})

	t.Run("oversize rejected with ErrArchiveTooLarge", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/echo/portable-restore", bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/zip")

		var dst bytes.Buffer
		if _, err := streamRestoreUploadToFile(req, &dst, 4); err != portablebackup.ErrArchiveTooLarge {
			t.Fatalf("expected ErrArchiveTooLarge, got %v", err)
		}
	})
}

func TestResolveRuntimePathsAndStamp(t *testing.T) {
	app := newMigratedTestApp(t)
	liveDB, localDir, storageDir, tempDir := resolveRuntimePaths(app, appserver.RegisterContext{
		LivePath: filepath.Join(app.DataDir(), "data.db"),
	})
	if liveDB != filepath.Join(app.DataDir(), "data.db") {
		t.Fatalf("unexpected liveDB: %s", liveDB)
	}
	if localDir != app.DataDir() || storageDir != filepath.Join(app.DataDir(), "storage") || tempDir != app.DataDir() {
		t.Fatalf("unexpected paths: local=%s storage=%s temp=%s", localDir, storageDir, tempDir)
	}

	recordPortableRestoreStamp(app)
	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = 'last_portable_restore_at'")
	if err != nil || rec == nil {
		t.Fatalf("expected last_portable_restore_at record in echo_settings: %v", err)
	}
	var stamp string
	if err := json.Unmarshal([]byte(rec.GetString("value_json")), &stamp); err != nil || stamp == "" {
		t.Fatalf("unexpected restore stamp value_json: %q", rec.GetString("value_json"))
	}

	// Verify fallback to project DB when liveDB does not exist.
	projDir := t.TempDir()
	projDB := filepath.Join(projDir, "echo.db")
	if err := os.WriteFile(projDB, []byte("placeholder"), 0600); err != nil {
		t.Fatalf("write placeholder db: %v", err)
	}
	gotLive, gotLocal, _, gotTemp := resolveRuntimePaths(app, appserver.RegisterContext{
		LivePath: filepath.Join(t.TempDir(), "missing.db"),
		Project:  &appserver.Project{DB: projDB, Cache: filepath.Join(projDir, "cache")},
	})
	if gotLive != projDB || gotLocal != projDir || gotTemp != filepath.Join(projDir, "cache") {
		t.Fatalf("unexpected fallback paths: live=%s local=%s temp=%s", gotLive, gotLocal, gotTemp)
	}
	var _ core.App = app
}
