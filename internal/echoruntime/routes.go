package echoruntime

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
)

const (
	maxJSONBodyBytes    = 16 << 20
	maxImportBodyBytes  = 32 << 20
	maxRestoreBodyBytes = 256 << 20
)

type opEnvelope struct {
	Op             string         `json:"op"`
	Input          map[string]any `json:"input"`
	IdempotencyKey string         `json:"idempotency_key,omitempty"`
	ReportedAgent  string         `json:"reported_agent,omitempty"`
}

// Register binds all PocketContext Echo HTTP endpoints onto the PocketBase server.
func Register(app core.App, ctx appserver.RegisterContext) error {
	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		// Authenticated owner/agent read ops.
		se.Router.POST("/api/echo/read", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			env, err := decodeEnvelope(re, maxJSONBodyBytes)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			out, err := DispatchRead(app, env.Op, env.Input)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, out)
		})

		// Authenticated owner write ops (web UI / local CLI).
		writeHandler := func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			env, err := decodeEnvelope(re, maxJSONBodyBytes)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			out, err := DispatchWrite(app, env.Op, env.Input)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, out)
		}
		se.Router.POST("/api/echo/write", writeHandler)
		se.Router.POST("/api/echo/agent-write", writeHandler)

		// Official WhatsApp .txt chat export importer (JSON or multipart/form-data).
		se.Router.POST("/api/echo/import-chat", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, maxImportBodyBytes)
			ct := strings.ToLower(strings.TrimSpace(re.Request.Header.Get("Content-Type")))
			var filename, chatTitle, myName, text string

			if strings.HasPrefix(ct, "multipart/form-data") {
				if err := re.Request.ParseMultipartForm(maxImportBodyBytes); err != nil {
					return re.BadRequestError("Invalid multipart upload.", nil)
				}
				chatTitle = re.Request.FormValue("chat_title")
				myName = re.Request.FormValue("my_name")
				file, header, err := re.Request.FormFile("file")
				if err != nil {
					return re.BadRequestError("Missing 'file' field.", nil)
				}
				defer file.Close()
				if header != nil {
					filename = header.Filename
				}
				raw, err := io.ReadAll(io.LimitReader(file, maxImportBodyBytes))
				if err != nil {
					return re.BadRequestError("Could not read uploaded file.", nil)
				}
				text = string(raw)
			} else {
				var body struct {
					Filename  string `json:"filename"`
					ChatTitle string `json:"chat_title"`
					MyName    string `json:"my_name"`
					Text      string `json:"text"`
				}
				if err := json.NewDecoder(re.Request.Body).Decode(&body); err != nil {
					return re.BadRequestError("Expected JSON with text and optional filename/chat_title.", nil)
				}
				filename = body.Filename
				chatTitle = body.ChatTitle
				myName = body.MyName
				text = body.Text
			}

			out, err := ImportWhatsAppChat(app, filename, chatTitle, myName, text)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, out)
		})

		// Sanitized portable backup download (scrubs ingest_tokens & auth secrets).
		se.Router.GET("/api/echo/portable-backup", func(re *core.RequestEvent) error {
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			liveDB, localDir, _, tempDir := resolveRuntimePaths(app, ctx)
			if err := os.MkdirAll(tempDir, 0700); err != nil {
				return re.InternalServerError("Could not prepare portable backup directory.", err)
			}
			name := fmt.Sprintf("pocketcontext-echo-backup-%s.zip", time.Now().UTC().Format("20060102-150405"))
			re.Response.Header().Set("Cache-Control", "no-store")
			re.Response.Header().Set("Content-Type", "application/zip")
			re.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
			if err := WritePortableBackup(re.Request.Context(), re.Response, liveDB, localDir, tempDir, portablebackup.DefaultMaxBytes); err != nil {
				return re.InternalServerError("Could not create portable backup.", err)
			}
			return nil
		})

		// Atomic in-place portable backup restore (multipart/form-data "file" or raw application/zip).
		se.Router.POST("/api/echo/portable-restore", func(re *core.RequestEvent) error {
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Auth == nil {
				return re.UnauthorizedError("Authentication required.", nil)
			}
			liveDB, _, storageDir, tempDir := resolveRuntimePaths(app, ctx)
			if err := os.MkdirAll(tempDir, 0700); err != nil {
				return re.InternalServerError("Could not prepare portable restore directory.", err)
			}
			tmpFile, err := os.CreateTemp(tempDir, ".portable-restore-upload-*.zip")
			if err != nil {
				return re.InternalServerError("Could not stage portable restore upload.", err)
			}
			tmpZip := tmpFile.Name()
			defer os.Remove(tmpZip)

			written, streamErr := streamRestoreUploadToFile(re.Request, tmpFile, maxRestoreBodyBytes)
			closeErr := tmpFile.Close()
			if streamErr != nil {
				switch {
				case errors.Is(streamErr, portablebackup.ErrArchiveTooLarge):
					return router.NewApiError(http.StatusRequestEntityTooLarge, "Portable backup exceeds the 256 MiB upload limit.", nil)
				case errors.Is(streamErr, portablebackup.ErrInvalidArchive):
					return re.BadRequestError(streamErr.Error(), nil)
				default:
					return re.BadRequestError(streamErr.Error(), nil)
				}
			}
			if closeErr != nil {
				return re.InternalServerError("Could not finalize staged backup upload.", closeErr)
			}
			if written == 0 {
				return re.BadRequestError("Uploaded backup archive is empty.", nil)
			}

			res, err := mirror.RestorePortableBackupInPlace(re.Request.Context(), mirror.RestoreInPlaceOptions{
				ExpectedApp:      "echo",
				ArchivePath:      tmpZip,
				TargetDBPath:     liveDB,
				TargetStorageDir: storageDir,
				TempDir:          tempDir,
				MaxBytes:         maxRestoreBodyBytes,
				PreserveTables:   InPlaceRestorePreserveTables,
			})
			if err != nil {
				switch {
				case errors.Is(err, portablebackup.ErrArchiveTooLarge):
					return router.NewApiError(http.StatusRequestEntityTooLarge, err.Error(), nil)
				case errors.Is(err, portablebackup.ErrInvalidArchive):
					return re.BadRequestError(err.Error(), nil)
				default:
					return re.InternalServerError("Could not restore portable backup.", err)
				}
			}

			// Trigger a PocketBase record save on preserved echo_settings so local
			// sync-safe Store.Changed() marks the working copy dirty for write-back.
			recordPortableRestoreStamp(app)

			return re.JSON(http.StatusOK, map[string]any{
				"ok":         true,
				"app":        res.App,
				"version":    res.Version,
				"format":     res.Format,
				"created_at": res.CreatedAt,
				"total_rows": res.TotalRows,
				"tables":     res.Tables,
			})
		})

		// Write-only Chrome extension ingest health check (X-Echo-Ingest-Token only).
		pingHandler := func(re *core.RequestEvent) error {
			readOnly := re.Request.Method == http.MethodGet || re.Request.Method == http.MethodHead
			var (
				tokRec *core.Record
				err    error
			)
			if readOnly {
				tokRec, err = AuthenticateIngestTokenReadOnly(app, re.Request.Header.Get(IngestTokenHeader))
			} else {
				tokRec, err = AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader))
			}
			if err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			if readOnly {
				RecordExtensionVersionReadOnly(app, re.Request.Header.Get(ExtensionVersionHeader), tokRec.GetString("label"))
			} else {
				RecordExtensionVersion(app, re.Request.Header.Get(ExtensionVersionHeader), tokRec.GetString("label"))
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			return re.JSON(http.StatusOK, map[string]any{
				"ok":           true,
				"app":          "pocketcontext-echo",
				"version":      buildinfo.Version,
				"token_label":  tokRec.GetString("label"),
				"token_prefix": tokRec.GetString("token_prefix"),
			})
		}
		se.Router.GET("/api/ingest/ping", pingHandler)
		se.Router.HEAD("/api/ingest/ping", pingHandler)

		// PII-free enrichment queue for opt-in Chrome extension Autopilot (X-Echo-Ingest-Token or owner auth).
		enrichmentQueueHandler := func(re *core.RequestEvent) error {
			readOnly := re.Request.Method == http.MethodGet || re.Request.Method == http.MethodHead
			tokenLabel := ""
			if re.Auth == nil {
				var (
					tokRec *core.Record
					err    error
				)
				if readOnly {
					tokRec, err = AuthenticateIngestTokenReadOnly(app, re.Request.Header.Get(IngestTokenHeader))
				} else {
					tokRec, err = AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader))
				}
				if err != nil {
					return re.UnauthorizedError(err.Error(), nil)
				}
				tokenLabel = tokRec.GetString("label")
			}
			if readOnly {
				RecordExtensionVersionReadOnly(app, re.Request.Header.Get(ExtensionVersionHeader), tokenLabel)
			} else {
				RecordExtensionVersion(app, re.Request.Header.Get(ExtensionVersionHeader), tokenLabel)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			if re.Request.Method == http.MethodHead {
				return re.NoContent(http.StatusOK)
			}
			kinds := ParseEnrichmentKinds(re.Request.URL.Query().Get("kinds"))
			limit := 25
			if rawLimit := strings.TrimSpace(re.Request.URL.Query().Get("limit")); rawLimit != "" {
				if parsed, err := strconv.Atoi(rawLimit); err == nil {
					limit = parsed
				}
			}
			queue, err := BuildEnrichmentQueue(app, kinds, limit)
			if err != nil {
				return re.InternalServerError("Could not build enrichment queue.", err)
			}
			return re.JSON(http.StatusOK, queue)
		}
		se.Router.GET("/api/ingest/enrichment-queue", enrichmentQueueHandler)
		se.Router.HEAD("/api/ingest/enrichment-queue", enrichmentQueueHandler)

		// Write-only Chrome extension batch ingest (X-Echo-Ingest-Token only).
		se.Router.POST("/api/ingest/batch", func(re *core.RequestEvent) error {
			tokRec, err := AuthenticateIngestToken(app, re.Request.Header.Get(IngestTokenHeader))
			if err != nil {
				return re.UnauthorizedError(err.Error(), nil)
			}
			RecordExtensionVersion(app, re.Request.Header.Get(ExtensionVersionHeader), tokRec.GetString("label"))
			re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, maxJSONBodyBytes)
			var req IngestBatchRequest
			if err := json.NewDecoder(re.Request.Body).Decode(&req); err != nil {
				return re.BadRequestError("Invalid JSON ingest batch.", nil)
			}
			res, err := IngestBatch(app, req)
			if err != nil {
				return re.BadRequestError(err.Error(), nil)
			}
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusOK, res)
		})

		registerExtensionBundleRoute(se)
		registerReaderIcons(se)
		return se.Next()
	})
	return nil
}

func decodeEnvelope(re *core.RequestEvent, limit int64) (opEnvelope, error) {
	re.Request.Body = http.MaxBytesReader(re.Response, re.Request.Body, limit)
	var env opEnvelope
	if err := json.NewDecoder(re.Request.Body).Decode(&env); err != nil {
		return opEnvelope{}, fmt.Errorf("invalid JSON request body")
	}
	if strings.TrimSpace(env.Op) == "" {
		return opEnvelope{}, fmt.Errorf("op is required")
	}
	if env.Input == nil {
		env.Input = map[string]any{}
	}
	return env, nil
}

func resolveRuntimePaths(app core.App, ctx appserver.RegisterContext) (liveDB, localDir, storageDir, tempDir string) {
	liveDB = ctx.LivePath
	if liveDB == "" {
		liveDB = filepath.Join(app.DataDir(), "data.db")
	}
	if _, err := os.Stat(liveDB); errors.Is(err, os.ErrNotExist) && ctx.Project != nil && ctx.Project.DB != "" {
		liveDB = ctx.Project.DB
	}
	localDir = app.DataDir()
	storageDir = filepath.Join(app.DataDir(), "storage")
	tempDir = app.DataDir()
	if ctx.Project != nil {
		localDir = filepath.Dir(ctx.Project.DB)
		storageDir = ctx.Project.StorageDir()
		if ctx.Project.Cache != "" {
			tempDir = ctx.Project.Cache
		}
	}
	return liveDB, localDir, storageDir, tempDir
}

func streamRestoreUploadToFile(r *http.Request, dst io.Writer, maxBytes int64) (int64, error) {
	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	if strings.HasPrefix(ct, "multipart/form-data") {
		mr, err := r.MultipartReader()
		if err != nil {
			return 0, fmt.Errorf("%w: invalid multipart upload", portablebackup.ErrInvalidArchive)
		}
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				var maxErr *http.MaxBytesError
				if errors.As(err, &maxErr) {
					return 0, portablebackup.ErrArchiveTooLarge
				}
				return 0, fmt.Errorf("%w: could not read multipart upload", portablebackup.ErrInvalidArchive)
			}
			if part.FormName() != "file" {
				_ = part.Close()
				continue
			}
			n, copyErr := copyBounded(dst, part, maxBytes)
			_ = part.Close()
			return n, copyErr
		}
		return 0, fmt.Errorf("%w: missing 'file' field in multipart upload", portablebackup.ErrInvalidArchive)
	}
	return copyBounded(dst, r.Body, maxBytes)
}

func copyBounded(dst io.Writer, src io.Reader, maxBytes int64) (int64, error) {
	n, err := io.Copy(dst, io.LimitReader(src, maxBytes+1))
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return n, portablebackup.ErrArchiveTooLarge
		}
		return n, err
	}
	if n > maxBytes {
		return n, portablebackup.ErrArchiveTooLarge
	}
	return n, nil
}

func recordPortableRestoreStamp(app core.App) {
	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = {:key}", dbx.Params{"key": "last_portable_restore_at"})
	if err != nil || rec == nil {
		col, colErr := app.FindCollectionByNameOrId("echo_settings")
		if colErr != nil || col == nil {
			return
		}
		rec = core.NewRecord(col)
		rec.Set("key", "last_portable_restore_at")
	}
	payload, _ := json.Marshal(time.Now().UTC().Format(time.RFC3339))
	rec.Set("value_json", string(payload))
	_ = app.Save(rec)
}
