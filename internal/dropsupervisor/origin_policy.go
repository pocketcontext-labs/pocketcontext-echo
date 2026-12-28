package dropsupervisor

import (
	"net/http"

	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

var echoExtensionOriginPolicy = mirror.ExtensionOriginPolicy{
	TokenHeader: "X-Echo-Ingest-Token",
	Routes: []mirror.RouteRule{
		{Method: http.MethodPost, Path: "/api/ingest/batch"},
		{Method: http.MethodGet, Path: "/api/ingest/ping"},
		{Method: http.MethodHead, Path: "/api/ingest/ping"},
		{Method: http.MethodGet, Path: "/api/ingest/enrichment-queue"},
		{Method: http.MethodHead, Path: "/api/ingest/enrichment-queue"},
	},
}

// rewriteExtensionIngestOrigin allows Chrome extension background fetches
// (Origin: chrome-extension://...) to reach Echo's write-only ingest endpoints
// without triggering pocketcontext-core's browser-website Origin guard.
//
// Strictly scoped via mirror.ExtensionOriginPolicy:
//   - only POST /api/ingest/batch, GET/HEAD /api/ingest/ping, and GET/HEAD /api/ingest/enrichment-queue
//   - only when X-Echo-Ingest-Token is present
//   - only when Origin starts with "chrome-extension://"
//   - strips Origin, Cookie, and Authorization so only the revocable write-only
//     ingest token can authenticate the forwarded request.
func rewriteExtensionIngestOrigin(in *http.Request, out *http.Request) {
	echoExtensionOriginPolicy.Rewrite(in, out)
}
