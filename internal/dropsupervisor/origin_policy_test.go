package dropsupervisor

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRewriteExtensionIngestOrigin(t *testing.T) {
	t.Run("allows chrome-extension origin on POST /api/ingest/batch with ingest token and strips ambient creds", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://echo.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		in.Header.Set("X-Echo-Ingest-Token", "echo_ing_1234567890abcdef")
		in.Header.Set("Cookie", "pb_auth=secret")
		in.Header.Set("Authorization", "Bearer jwt")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "" {
			t.Fatalf("expected Origin stripped, got %q", got)
		}
		if got := out.Header.Get("Cookie"); got != "" {
			t.Fatalf("expected Cookie stripped, got %q", got)
		}
		if got := out.Header.Get("Authorization"); got != "" {
			t.Fatalf("expected Authorization stripped, got %q", got)
		}
		if got := out.Header.Get("X-Echo-Ingest-Token"); got != "echo_ing_1234567890abcdef" {
			t.Fatalf("expected X-Echo-Ingest-Token preserved, got %q", got)
		}
	})

	t.Run("allows chrome-extension origin on GET and HEAD /api/ingest/ping and /api/ingest/enrichment-queue with ingest token", func(t *testing.T) {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			for _, path := range []string{"/api/ingest/ping", "/api/ingest/enrichment-queue?kinds=chats,history&limit=25"} {
				in := httptest.NewRequest(method, "https://echo.example"+path, nil)
				in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
				in.Header.Set("X-Echo-Ingest-Token", "echo_ing_1234567890abcdef")
				in.Header.Set("Cookie", "pb_auth=secret")
				in.Header.Set("Authorization", "Bearer jwt")
				out := in.Clone(in.Context())

				rewriteExtensionIngestOrigin(in, out)

				if got := out.Header.Get("Origin"); got != "" {
					t.Fatalf("%s %s: expected Origin stripped, got %q", method, path, got)
				}
				if got := out.Header.Get("Cookie"); got != "" {
					t.Fatalf("%s %s: expected Cookie stripped, got %q", method, path, got)
				}
				if got := out.Header.Get("Authorization"); got != "" {
					t.Fatalf("%s %s: expected Authorization stripped, got %q", method, path, got)
				}
			}
		}
	})

	t.Run("preserves chrome-extension origin on POST /api/ingest/enrichment-queue", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://echo.example/api/ingest/enrichment-queue", nil)
		in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		in.Header.Set("X-Echo-Ingest-Token", "echo_ing_1234567890abcdef")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
			t.Fatalf("expected Origin preserved on POST enrichment-queue, got %q", got)
		}
	})

	t.Run("preserves web origins so core rejects cross-site browser requests", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://echo.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "https://evil.example")
		in.Header.Set("X-Echo-Ingest-Token", "echo_ing_1234567890abcdef")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "https://evil.example" {
			t.Fatalf("expected web Origin preserved, got %q", got)
		}
	})

	t.Run("preserves chrome-extension origin when ingest token is missing", func(t *testing.T) {
		in := httptest.NewRequest(http.MethodPost, "https://echo.example/api/ingest/batch", nil)
		in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
		out := in.Clone(in.Context())

		rewriteExtensionIngestOrigin(in, out)

		if got := out.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
			t.Fatalf("expected Origin preserved without ingest token, got %q", got)
		}
	})

	t.Run("preserves chrome-extension origin on non-ingest routes", func(t *testing.T) {
		for _, path := range []string{"/api/echo/write", "/api/echo/read", "/api/context/query", "/mcp"} {
			in := httptest.NewRequest(http.MethodPost, "https://echo.example"+path, nil)
			in.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
			in.Header.Set("X-Echo-Ingest-Token", "echo_ing_1234567890abcdef")
			out := in.Clone(in.Context())

			rewriteExtensionIngestOrigin(in, out)

			if got := out.Header.Get("Origin"); got != "chrome-extension://abcdefghijklmnop" {
				t.Fatalf("path %s: expected Origin preserved, got %q", path, got)
			}
		}
	})
}
