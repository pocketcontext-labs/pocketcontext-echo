package appconfig

import (
	"net/http"
	"testing"
)

func TestPublicRouteAllowlistAndSecretIsolation(t *testing.T) {
	cfg, err := LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig failed: %v", err)
	}

	// Internal security collections must NEVER be exposed in server.json.
	for _, secret := range []string{"users", "ingest_tokens", "echo_settings"} {
		if cfg.Listed(secret) {
			t.Fatalf("secret/internal collection %q must NOT be listed in server.json", secret)
		}
	}

	// Expected allowed public routes.
	allowed := [][2]string{
		{http.MethodGet, "/"},
		{http.MethodGet, "/api/drop/sign-in"},
		{http.MethodPost, "/api/drop/sign-in"},
		{http.MethodGet, "/api/context/schema"},
		{http.MethodPost, "/api/context/query"},
		{http.MethodPost, "/api/context/search"},
		{http.MethodPost, "/api/echo/read"},
		{http.MethodPost, "/api/echo/write"},
		{http.MethodPost, "/api/echo/agent-write"},
		{http.MethodPost, "/api/echo/import-chat"},
		{http.MethodGet, "/api/echo/portable-backup"},
		{http.MethodPost, "/api/echo/portable-restore"},
		{http.MethodGet, "/api/echo/extension.zip"},
		{http.MethodHead, "/api/echo/extension.zip"},
		{http.MethodGet, "/api/ingest/ping"},
		{http.MethodGet, "/api/ingest/enrichment-queue"},
		{http.MethodHead, "/api/ingest/enrichment-queue"},
		{http.MethodPost, "/api/ingest/batch"},
		{http.MethodGet, "/favicon.ico"},
		{http.MethodGet, "/apple-touch-icon.png"},
		{http.MethodGet, "/icon-192.png"},
		{http.MethodGet, "/icon-512.png"},
		{http.MethodGet, "/icon-maskable-512.png"},
		{http.MethodGet, "/manifest.webmanifest"},
	}
	for _, tc := range allowed {
		if !cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be allowed", tc[0], tc[1])
		}
	}

	// Generic PocketBase REST collection routes and admin routes MUST stay blocked.
	blocked := [][2]string{
		{http.MethodGet, "/api/collections/contacts/records"},
		{http.MethodGet, "/api/collections/chats/records"},
		{http.MethodGet, "/api/collections/messages/records"},
		{http.MethodGet, "/api/collections/ingest_tokens/records"},
		{http.MethodPost, "/api/collections/ingest_tokens/records"},
		{http.MethodDelete, "/api/collections/contacts/records/123"},
		{http.MethodGet, "/_/"},
		{http.MethodPost, "/api/bundle/token"},
		{http.MethodPost, "/api/bundle/flush"},
		{http.MethodPost, "/api/ingest/enrichment-queue"},
		{http.MethodDelete, "/api/ingest/enrichment-queue"},
		{http.MethodGet, "/api/echo/portable-restore"},
		{http.MethodPost, "/api/echo/extension.zip"},
	}
	for _, tc := range blocked {
		if cfg.Route(tc[0], tc[1]) {
			t.Errorf("expected route %s %s to be blocked", tc[0], tc[1])
		}
	}
}
