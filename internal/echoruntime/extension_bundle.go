package echoruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	assets "github.com/pocketcontext-labs/pocketcontext-echo"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
)

const (
	ExtensionVersionHeader    = "X-Extension-Version"
	extensionStatusSettingKey = "extension_client_status"
	extensionGithubRepo       = "pocketcontext-labs/pocketcontext-echo"
	extensionAppID            = "pocketcontext-echo"
	extensionDownloadPath     = "/api/echo/extension.zip"
	extensionBundleAssetPath  = "extension/bundle/extension.zip"
	extensionInstallDir       = "~/.pocketcontext/extensions/" + extensionAppID
	extensionSeenThrottle     = 1 * time.Hour
	maxExtensionVersionLen    = 40
)

var (
	strictSemverPattern = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)$`)
	extensionBundleFS   fs.FS = assets.Assets
	extensionNowFunc          = func() time.Time { return time.Now().UTC() }
)

type extensionClientStatus struct {
	Version    string `json:"version"`
	SeenAt     string `json:"seen_at"`
	TokenLabel string `json:"token_label"`
}

// ReadEmbeddedExtensionZip reads extension/bundle/extension.zip from the embedded assets FS.
func ReadEmbeddedExtensionZip() (data []byte, sha256Hex string, ok bool) {
	if extensionBundleFS == nil {
		return nil, "", false
	}
	raw, err := fs.ReadFile(extensionBundleFS, extensionBundleAssetPath)
	if err != nil || len(raw) == 0 {
		return nil, "", false
	}
	sum := sha256.Sum256(raw)
	return raw, hex.EncodeToString(sum[:]), true
}

func sanitizeExtensionVersion(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= 0x20 && c <= 0x7e {
			b.WriteByte(c)
		}
	}
	clean := strings.TrimSpace(b.String())
	if len(clean) > maxExtensionVersionLen {
		clean = strings.TrimSpace(clean[:maxExtensionVersionLen])
	}
	return clean
}

func sanitizeTokenLabel(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= 0x20 && c <= 0x7e {
			b.WriteByte(c)
		}
	}
	clean := strings.TrimSpace(b.String())
	if len(clean) > 120 {
		clean = strings.TrimSpace(clean[:120])
	}
	return clean
}

func readExtensionClientStatus(app core.App) extensionClientStatus {
	if app == nil {
		return extensionClientStatus{}
	}
	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = {:key}", dbx.Params{"key": extensionStatusSettingKey})
	if err != nil || rec == nil {
		return extensionClientStatus{}
	}
	raw := strings.TrimSpace(rec.GetString("value_json"))
	if raw == "" {
		return extensionClientStatus{}
	}
	var st extensionClientStatus
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return extensionClientStatus{}
	}
	return st
}

// RecordExtensionVersion persists the last-seen Chrome extension version in echo_settings,
// throttled to avoid redundant SQLite writes unless the version changed or seen_at is older than 1 hour.
func RecordExtensionVersion(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, true)
}

// RecordExtensionVersionReadOnly records the Chrome extension version only when
// extension_client_status is missing or the version changed, performing zero SQLite writes
// in steady state on read-only GET/HEAD routes.
func RecordExtensionVersionReadOnly(app core.App, version string, tokenLabel string) {
	recordExtensionVersion(app, version, tokenLabel, false)
}

func recordExtensionVersion(app core.App, version string, tokenLabel string, refreshSeenAt bool) {
	if app == nil {
		return
	}
	cleanVersion := sanitizeExtensionVersion(version)
	if cleanVersion == "" {
		return
	}
	cleanLabel := sanitizeTokenLabel(tokenLabel)
	now := extensionNowFunc().UTC()

	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = {:key}", dbx.Params{"key": extensionStatusSettingKey})
	if err == nil && rec != nil {
		var existing extensionClientStatus
		if json.Unmarshal([]byte(strings.TrimSpace(rec.GetString("value_json"))), &existing) == nil {
			if existing.Version == cleanVersion {
				if !refreshSeenAt {
					return
				}
				if existing.SeenAt != "" {
					if seenAt, parseErr := time.Parse(time.RFC3339, existing.SeenAt); parseErr == nil {
						if age := now.Sub(seenAt); age >= 0 && age < extensionSeenThrottle {
							return
						}
					}
				}
			}
		}
	} else {
		col, colErr := app.FindCollectionByNameOrId("echo_settings")
		if colErr != nil || col == nil {
			return
		}
		rec = core.NewRecord(col)
		rec.Set("key", extensionStatusSettingKey)
	}

	payload, err := json.Marshal(extensionClientStatus{
		Version:    cleanVersion,
		SeenAt:     now.Format(time.RFC3339),
		TokenLabel: cleanLabel,
	})
	if err != nil {
		return
	}
	rec.Set("value_json", string(payload))
	_ = app.Save(rec)
}

func parseStrictSemver(raw string) (major, minor, patch int, ok bool) {
	m := strictSemverPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, 0, 0, false
	}
	maj, err1 := strconv.Atoi(m[1])
	min, err2 := strconv.Atoi(m[2])
	pat, err3 := strconv.Atoi(m[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return 0, 0, 0, false
	}
	return maj, min, pat, true
}

func strictReleaseTag(raw string) (string, bool) {
	maj, min, pat, ok := parseStrictSemver(raw)
	if !ok {
		return "", false
	}
	return fmt.Sprintf("v%d.%d.%d", maj, min, pat), true
}

func isStrictSemverOlder(seen, current string) bool {
	sMaj, sMin, sPat, ok1 := parseStrictSemver(seen)
	cMaj, cMin, cPat, ok2 := parseStrictSemver(current)
	if !ok1 || !ok2 {
		return false
	}
	if sMaj != cMaj {
		return sMaj < cMaj
	}
	if sMin != cMin {
		return sMin < cMin
	}
	return sPat < cPat
}

// ExtensionMetadata returns Chrome extension onboarding, release download,
// embedded bundle, and client version drift metadata for workspace.info.
func ExtensionMetadata(app core.App) map[string]any {
	appVersion := strings.TrimSpace(buildinfo.Version)
	if appVersion == "" {
		appVersion = "dev"
	}

	githubReleaseTag := ""
	githubZipURL := ""
	githubSha256URL := ""
	if tag, ok := strictReleaseTag(appVersion); ok {
		githubReleaseTag = tag
		githubZipURL = fmt.Sprintf(
			"https://github.com/%s/releases/download/%s/%s-extension-%s.zip",
			extensionGithubRepo,
			tag,
			extensionAppID,
			tag,
		)
		githubSha256URL = githubZipURL + ".sha256"
	}

	embeddedData, embeddedSHA, embeddedOK := ReadEmbeddedExtensionZip()
	status := readExtensionClientStatus(app)
	updateAvailable := isStrictSemverOlder(status.Version, appVersion)

	return map[string]any{
		"app_version":         appVersion,
		"download_path":       extensionDownloadPath,
		"install_dir":         extensionInstallDir,
		"github_repo":         extensionGithubRepo,
		"github_release_tag":  githubReleaseTag,
		"github_zip_url":      githubZipURL,
		"github_sha256_url":   githubSha256URL,
		"embedded_available":  embeddedOK,
		"embedded_sha256":     embeddedSHA,
		"embedded_size_bytes": len(embeddedData),
		"last_seen_version":   status.Version,
		"last_seen_at":        status.SeenAt,
		"last_seen_label":     status.TokenLabel,
		"update_available":    updateAvailable,
	}
}

func registerExtensionBundleRoute(e *core.ServeEvent) {
	handler := func(re *core.RequestEvent) error {
		data, shaHex, ok := ReadEmbeddedExtensionZip()
		if !ok {
			re.Response.Header().Set("Cache-Control", "no-store")
			return re.JSON(http.StatusNotFound, map[string]any{
				"error":   "extension_bundle_unavailable",
				"message": "Embedded Chrome extension bundle is not included in this build.",
			})
		}

		tagOrDev := "dev"
		if tag, isTagged := strictReleaseTag(buildinfo.Version); isTagged {
			tagOrDev = tag
		}
		filename := fmt.Sprintf("%s-extension-%s.zip", extensionAppID, tagOrDev)

		h := re.Response.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Type", "application/zip")
		h.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
		h.Set("X-Extension-SHA256", shaHex)
		h.Set("Content-Length", strconv.Itoa(len(data)))
		if re.Request.Method == http.MethodHead {
			return re.NoContent(http.StatusOK)
		}
		re.Response.WriteHeader(http.StatusOK)
		_, err := re.Response.Write(data)
		return err
	}

	e.Router.GET(extensionDownloadPath, handler).Bind(apis.RequireAuth("users"))
	e.Router.HEAD(extensionDownloadPath, handler).Bind(apis.RequireAuth("users"))
}
