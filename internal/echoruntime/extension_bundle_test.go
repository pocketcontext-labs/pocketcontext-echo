package echoruntime

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
)

func buildEchoTestMux(t *testing.T, app core.App) http.Handler {
	t.Helper()
	if err := Register(app, appserver.RegisterContext{}); err != nil {
		t.Fatalf("Register failed: %v", err)
	}
	r, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("apis.NewRouter failed: %v", err)
	}
	se := &core.ServeEvent{App: app, Router: r}
	if err := app.OnServe().Trigger(se); err != nil {
		t.Fatalf("OnServe trigger failed: %v", err)
	}
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatalf("BuildMux failed: %v", err)
	}
	return mux
}

func makeSyntheticZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func createTestUserToken(t *testing.T, app core.App) string {
	t.Helper()
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		col = core.NewAuthCollection("users")
		if err := app.Save(col); err != nil {
			t.Fatalf("create users auth collection: %v", err)
		}
	}
	rec := core.NewRecord(col)
	rec.SetEmail("owner@local.invalid")
	rec.SetPassword("StrongTestPassphrase123!")
	if err := app.Save(rec); err != nil {
		t.Fatalf("save test user: %v", err)
	}
	tok, err := rec.NewAuthToken()
	if err != nil {
		t.Fatalf("NewAuthToken: %v", err)
	}
	return tok
}

func TestRecordExtensionVersionThrottleAndMetadata(t *testing.T) {
	app := newTestApp(t)

	origNow := extensionNowFunc
	origVersion := buildinfo.Version
	t.Cleanup(func() {
		extensionNowFunc = origNow
		buildinfo.Version = origVersion
	})

	baseTime := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	curTime := baseTime
	extensionNowFunc = func() time.Time { return curTime }

	// Empty / whitespace / non-ASCII-only version is a no-op.
	RecordExtensionVersion(app, "   \r\n\t", "Ignored")
	if st := readExtensionClientStatus(app); st.Version != "" {
		t.Fatalf("expected empty status after no-op, got %+v", st)
	}

	// First record writes immediately.
	RecordExtensionVersion(app, " 0.6.1\r\n", "Work Chrome")
	st1 := readExtensionClientStatus(app)
	if st1.Version != "0.6.1" || st1.TokenLabel != "Work Chrome" || st1.SeenAt != baseTime.Format(time.RFC3339) {
		t.Fatalf("unexpected first status: %+v", st1)
	}

	// Same version 30 minutes later is throttled (< 1h throttle; seen_at stays unchanged).
	curTime = baseTime.Add(30 * time.Minute)
	RecordExtensionVersion(app, "0.6.1", "Work Chrome")
	st2 := readExtensionClientStatus(app)
	if st2.SeenAt != baseTime.Format(time.RFC3339) {
		t.Fatalf("expected throttled write to preserve seen_at %s, got %s", baseTime.Format(time.RFC3339), st2.SeenAt)
	}

	// Same version 61 minutes later (> 1h throttle) updates seen_at.
	curTime = baseTime.Add(61 * time.Minute)
	RecordExtensionVersion(app, "0.6.1", "Work Chrome")
	st3 := readExtensionClientStatus(app)
	if st3.SeenAt != curTime.Format(time.RFC3339) {
		t.Fatalf("expected post-throttle write to update seen_at to %s, got %s", curTime.Format(time.RFC3339), st3.SeenAt)
	}

	// Version change writes immediately even within 10 seconds.
	curTime = curTime.Add(10 * time.Second)
	RecordExtensionVersion(app, "0.6.9", "Laptop Chrome")
	st4 := readExtensionClientStatus(app)
	if st4.Version != "0.6.9" || st4.TokenLabel != "Laptop Chrome" || st4.SeenAt != curTime.Format(time.RFC3339) {
		t.Fatalf("expected immediate write on version change, got %+v", st4)
	}

	// Tagged release version -> populates GitHub URLs and detects update_available.
	buildinfo.Version = "0.7.0"
	meta := ExtensionMetadata(app)
	if meta["github_release_tag"] != "v0.7.0" {
		t.Fatalf("expected github_release_tag v0.7.0, got %v", meta["github_release_tag"])
	}
	wantZipURL := "https://github.com/pocketcontext-labs/pocketcontext-echo/releases/download/v0.7.0/pocketcontext-echo-extension-v0.7.0.zip"
	if meta["github_zip_url"] != wantZipURL {
		t.Fatalf("expected github_zip_url %q, got %v", wantZipURL, meta["github_zip_url"])
	}
	if meta["github_sha256_url"] != wantZipURL+".sha256" {
		t.Fatalf("expected github_sha256_url %q, got %v", wantZipURL+".sha256", meta["github_sha256_url"])
	}
	if meta["update_available"] != true {
		t.Fatalf("expected update_available=true when seen 0.6.9 < 0.7.0, got %v", meta["update_available"])
	}
	if meta["download_path"] != "/api/echo/extension.zip" {
		t.Fatalf("unexpected download_path: %v", meta["download_path"])
	}
	if meta["install_dir"] != "~/.pocketcontext/extensions/pocketcontext-echo" {
		t.Fatalf("unexpected install_dir: %v", meta["install_dir"])
	}

	// Matching version -> update_available=false.
	RecordExtensionVersion(app, "0.7.0", "Laptop Chrome")
	metaSame := ExtensionMetadata(app)
	if metaSame["update_available"] != false {
		t.Fatalf("expected update_available=false when seen == app version, got %v", metaSame["update_available"])
	}

	// Dev / non-strict-semver server version -> omits GitHub URLs and sets update_available=false.
	for _, devVer := range []string{"dev", "0.7.0-dev", "0.7.0-2-gabcdef-dirty"} {
		buildinfo.Version = devVer
		metaDev := ExtensionMetadata(app)
		if metaDev["github_release_tag"] != "" || metaDev["github_zip_url"] != "" || metaDev["github_sha256_url"] != "" {
			t.Fatalf("expected empty GitHub URLs for non-tagged version %q, got tag=%q zip=%q sha=%q",
				devVer, metaDev["github_release_tag"], metaDev["github_zip_url"], metaDev["github_sha256_url"])
		}
		if metaDev["update_available"] != false {
			t.Fatalf("expected update_available=false for non-tagged version %q, got %v", devVer, metaDev["update_available"])
		}
	}
}

func TestIngestPingRecordsVersionAndReturnsServerVersion(t *testing.T) {
	app := newTestApp(t)
	origVersion := buildinfo.Version
	buildinfo.Version = "0.7.0"
	t.Cleanup(func() { buildinfo.Version = origVersion })

	_, secret, err := CreateIngestToken(app, "Chrome Desktop")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}

	mux := buildEchoTestMux(t, app)
	req := httptest.NewRequest(http.MethodGet, "/api/ingest/ping", nil)
	req.Header.Set(IngestTokenHeader, secret)
	req.Header.Set(ExtensionVersionHeader, "0.6.4")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/ingest/ping, got %d: %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode ping response: %v", err)
	}
	if body["ok"] != true || body["version"] != "0.7.0" || body["token_label"] != "Chrome Desktop" {
		t.Fatalf("unexpected ping response: %+v", body)
	}

	// Verify X-Extension-Version was persisted and reflected in workspace.info.
	wsAny, err := DispatchRead(app, "workspace.info", nil)
	if err != nil {
		t.Fatalf("DispatchRead workspace.info: %v", err)
	}
	ws := wsAny.(map[string]any)
	ext, ok := ws["extension"].(map[string]any)
	if !ok {
		t.Fatalf("expected workspace.info.extension map, got %T", ws["extension"])
	}
	if ext["last_seen_version"] != "0.6.4" || ext["last_seen_label"] != "Chrome Desktop" {
		t.Fatalf("expected last_seen_version=0.6.4, label=Chrome Desktop, got %+v", ext)
	}
	if ext["update_available"] != true {
		t.Fatalf("expected update_available=true, got %+v", ext)
	}
}

func TestExtensionBundleRouteAuthServingAndMissing404(t *testing.T) {
	app := newTestApp(t)
	origFS := extensionBundleFS
	origVersion := buildinfo.Version
	t.Cleanup(func() {
		extensionBundleFS = origFS
		buildinfo.Version = origVersion
	})

	buildinfo.Version = "0.7.0"
	userToken := createTestUserToken(t, app)
	mux := buildEchoTestMux(t, app)

	// 1. Unauthenticated request must be rejected with 401.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/echo/extension.zip", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/echo/extension.zip, got %d: %s", unauthRec.Code, unauthRec.Body.String())
	}

	// 2. Authenticated request with embedded ZIP present serves valid ZIP + headers.
	synthetic := makeSyntheticZip(t, map[string]string{
		"manifest.json": `{"manifest_version":3,"name":"PocketContext Echo","version":"0.7.0"}`,
	})
	wantSum := sha256.Sum256(synthetic)
	wantSHA := hex.EncodeToString(wantSum[:])
	extensionBundleFS = fstest.MapFS{
		extensionBundleAssetPath: &fstest.MapFile{Data: synthetic},
	}

	okReq := httptest.NewRequest(http.MethodGet, "/api/echo/extension.zip", nil)
	okReq.Header.Set("Authorization", userToken)
	okRec := httptest.NewRecorder()
	mux.ServeHTTP(okRec, okReq)

	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 serving embedded zip, got %d: %s", okRec.Code, okRec.Body.String())
	}
	if ct := okRec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected Content-Type application/zip, got %q", ct)
	}
	if cc := okRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("expected Cache-Control no-store, got %q", cc)
	}
	if cd := okRec.Header().Get("Content-Disposition"); !strings.Contains(cd, `pocketcontext-echo-extension-v0.7.0.zip`) {
		t.Fatalf("unexpected Content-Disposition: %q", cd)
	}
	if sha := okRec.Header().Get("X-Extension-SHA256"); sha != wantSHA {
		t.Fatalf("expected X-Extension-SHA256 %q, got %q", wantSHA, sha)
	}
	zr, err := zip.NewReader(bytes.NewReader(okRec.Body.Bytes()), int64(okRec.Body.Len()))
	if err != nil || len(zr.File) != 1 || zr.File[0].Name != "manifest.json" {
		t.Fatalf("response body is not a valid ZIP with manifest.json: err=%v files=%d", err, len(zr.File))
	}

	// 3. Authenticated request when embedded ZIP is absent returns 404 JSON.
	extensionBundleFS = fstest.MapFS{}
	missReq := httptest.NewRequest(http.MethodGet, "/api/echo/extension.zip", nil)
	missReq.Header.Set("Authorization", userToken)
	missRec := httptest.NewRecorder()
	mux.ServeHTTP(missRec, missReq)
	if missRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when embedded zip absent, got %d: %s", missRec.Code, missRec.Body.String())
	}
	var errBody map[string]any
	if err := json.Unmarshal(missRec.Body.Bytes(), &errBody); err != nil || errBody["error"] == "" {
		t.Fatalf("expected JSON error body on 404, got %q", missRec.Body.String())
	}
}

func TestReadOnlyIngestRoutesPerformZeroSQLiteWritesAndPostThrottlesLastUsedAt(t *testing.T) {
	app := newTestApp(t)

	origExtNow := extensionNowFunc
	origTokNow := ingestTokenNowFunc
	t.Cleanup(func() {
		extensionNowFunc = origExtNow
		ingestTokenNowFunc = origTokNow
	})

	baseTime := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	curTime := baseTime
	extensionNowFunc = func() time.Time { return curTime }
	ingestTokenNowFunc = func() time.Time { return curTime }

	meta, secret, err := CreateIngestToken(app, "Chrome Laptop")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}
	// Pre-populate extension_client_status with version 0.7.1 (steady state).
	RecordExtensionVersion(app, "0.7.1", "Chrome Laptop")
	initialStatus := readExtensionClientStatus(app)
	if initialStatus.Version != "0.7.1" || initialStatus.SeenAt != baseTime.Format(time.RFC3339) {
		t.Fatalf("unexpected initial extension status: %+v", initialStatus)
	}

	mux := buildEchoTestMux(t, app)

	// Track every SQLite record mutation through PocketBase hooks.
	writeCount := 0
	writesByCollection := map[string]int{}
	recordWrite := func(e *core.RecordEvent) error {
		writeCount++
		if e.Record != nil && e.Record.Collection() != nil {
			writesByCollection[e.Record.Collection().Name]++
		}
		return e.Next()
	}
	app.OnRecordCreate().BindFunc(recordWrite)
	app.OnRecordUpdate().BindFunc(recordWrite)
	app.OnRecordDelete().BindFunc(recordWrite)

	// Advance clock well past the 1-hour throttle and hit GET/HEAD read-only ingest routes repeatedly.
	curTime = baseTime.Add(3 * time.Hour)
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/ingest/ping"},
		{http.MethodHead, "/api/ingest/ping"},
		{http.MethodGet, "/api/ingest/enrichment-queue?kinds=chats&limit=1"},
		{http.MethodHead, "/api/ingest/enrichment-queue?kinds=chats&limit=1"},
		{http.MethodGet, "/api/ingest/enrichment-queue?kinds=chats&limit=1"},
		{http.MethodGet, "/api/ingest/ping"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set(IngestTokenHeader, secret)
		req.Header.Set(ExtensionVersionHeader, "0.7.1")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s returned %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	if writeCount != 0 {
		t.Fatalf("expected 0 SQLite record writes across repeated read-only GET/HEAD ingest requests, got %d (%v)", writeCount, writesByCollection)
	}
	tokAfterRead, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("FindRecordById ingest_tokens: %v", err)
	}
	if tokAfterRead.GetString("last_used_at") != "" {
		t.Fatalf("expected last_used_at to remain untouched (empty) after GET/HEAD requests, got %q", tokAfterRead.GetString("last_used_at"))
	}
	statusAfterRead := readExtensionClientStatus(app)
	if statusAfterRead.SeenAt != initialStatus.SeenAt {
		t.Fatalf("expected extension_client_status.seen_at to remain %q after GET/HEAD requests, got %q", initialStatus.SeenAt, statusAfterRead.SeenAt)
	}

	// Verify POST /api/ingest/batch updates last_used_at once, then throttles for 1 hour.
	postBatch := func() {
		req := httptest.NewRequest(http.MethodPost, "/api/ingest/batch", strings.NewReader(`{"source":"extension","chats":[],"contacts":[],"messages":[]}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(IngestTokenHeader, secret)
		req.Header.Set(ExtensionVersionHeader, "0.7.1")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/ingest/batch returned %d: %s", rec.Code, rec.Body.String())
		}
	}

	postTime1 := baseTime.Add(3 * time.Hour)
	curTime = postTime1
	postBatch()

	tokAfterPost1, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("FindRecordById after first POST: %v", err)
	}
	if tokAfterPost1.GetString("last_used_at") != postTime1.Format(time.RFC3339) {
		t.Fatalf("expected last_used_at=%s after first POST, got %q", postTime1.Format(time.RFC3339), tokAfterPost1.GetString("last_used_at"))
	}
	if st := readExtensionClientStatus(app); st.SeenAt != postTime1.Format(time.RFC3339) {
		t.Fatalf("expected seen_at=%s after POST past 1h throttle, got %q", postTime1.Format(time.RFC3339), st.SeenAt)
	}

	// 30 minutes later: another POST must NOT write ingest_tokens or echo_settings.
	writeCount = 0
	writesByCollection = map[string]int{}
	curTime = postTime1.Add(30 * time.Minute)
	postBatch()
	if writesByCollection["ingest_tokens"] != 0 || writesByCollection["echo_settings"] != 0 {
		t.Fatalf("expected 0 writes to ingest_tokens/echo_settings within 1h throttle window, got %v", writesByCollection)
	}
	tokAfterPost2, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("FindRecordById after throttled POST: %v", err)
	}
	if tokAfterPost2.GetString("last_used_at") != postTime1.Format(time.RFC3339) {
		t.Fatalf("expected throttled POST to keep last_used_at=%s, got %q", postTime1.Format(time.RFC3339), tokAfterPost2.GetString("last_used_at"))
	}

	// 61 minutes later: POST updates last_used_at and seen_at again.
	writesByCollection = map[string]int{}
	postTime3 := postTime1.Add(61 * time.Minute)
	curTime = postTime3
	postBatch()
	if writesByCollection["ingest_tokens"] != 1 || writesByCollection["echo_settings"] != 1 {
		t.Fatalf("expected 1 write each to ingest_tokens and echo_settings after 1h throttle elapsed, got %v", writesByCollection)
	}
	tokAfterPost3, err := app.FindRecordById("ingest_tokens", meta.ID)
	if err != nil {
		t.Fatalf("FindRecordById after post-throttle POST: %v", err)
	}
	if tokAfterPost3.GetString("last_used_at") != postTime3.Format(time.RFC3339) {
		t.Fatalf("expected last_used_at=%s after 1h throttle elapsed, got %q", postTime3.Format(time.RFC3339), tokAfterPost3.GetString("last_used_at"))
	}
	if st := readExtensionClientStatus(app); st.SeenAt != postTime3.Format(time.RFC3339) {
		t.Fatalf("expected seen_at=%s after 1h throttle elapsed, got %q", postTime3.Format(time.RFC3339), st.SeenAt)
	}
}
