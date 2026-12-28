// Package appconfig holds everything that makes this server PocketContext Echo
// rather than another application of pocketcontext-core: identity, public route
// allowlist, maintenance reads, copy and hooks.
package appconfig

import (
	"fmt"
	"html"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"

	"github.com/pocketcontext-labs/pocketcontext-core/appidentity"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/maintenance"
	"github.com/pocketcontext-labs/pocketcontext-core/mcpobserve"
	"github.com/pocketcontext-labs/pocketcontext-core/profiles"

	assets "github.com/pocketcontext-labs/pocketcontext-echo"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/echoruntime"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/pocketcontext/server"
)

// Identity names PocketContext Echo everywhere.
var Identity = appidentity.Identity{
	AppID:             "pocketcontext-echo",
	DisplayName:       "Echo",
	Command:           "pocketcontext-echo",
	SkillName:         "pocketcontext-echo",
	Marker:            ".pocketcontext-echo",
	RouterMarker:      ".pocketcontext-echo-router",
	RegistryNamespace: "pocketcontext-echo",
	CacheRoot:         "pocketcontext-echo",
	SocketHost:        "pocketcontext-echo.internal",
	SocketDirPrefix:   "pocketcontext-echo",
	DefaultPort:       8110,
	DatabaseFile:      "echo.db",
	ConfigFile:        "pocketcontext-echo.json",
	EnvPrefix:         "POCKETCONTEXT_ECHO",
	LocalKeyHeader:    "X-PocketContext-Echo-Local-Key",
	LocalAccountEmail: "account@local.invalid",
	ReaderStorageKey:  "pocketcontext.echo.reader.auth",
}

func signInCodeEmail(m appserver.OTPCodeEmail) (subject, body, plain string) {
	code := html.EscapeString(m.Code)
	domain := html.EscapeString(m.Domain)
	link := html.EscapeString(m.Link)
	subject = m.Code + " is your PocketContext Echo sign-in code"
	body = `<!doctype html><html><body style="margin:0;padding:0;background:#ffffff">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" style="padding:48px 24px">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827">` +
		`<tr><td align="center" style="font-size:44px;line-height:52px;font-weight:700;letter-spacing:4px;color:#111827">` + code + `</td></tr>` +
		`<tr><td align="center" style="padding-top:8px;font-size:18px;line-height:26px;color:#111827">is your PocketContext Echo sign-in code.</td></tr>` +
		`<tr><td align="center" style="padding-top:16px;font-size:15px;line-height:22px;color:#374151">The code expires in 15 minutes.</td></tr>` +
		`<tr><td align="center" style="padding-top:24px;font-size:13px;line-height:20px;color:#6b7280">Never share this code or enter it anywhere other than <a href="https://` + domain + `">` + domain + `</a>.</td></tr>` +
		`<tr><td align="center" style="padding-top:16px;font-size:13px;line-height:20px;color:#6b7280">Or open this link: <a href="` + link + `">Log in to PocketContext Echo</a></td></tr>` +
		`</table></td></tr></table></body></html>`
	plain = m.Code + "\n\nEnter this code on https://" + m.Domain + " to sign in to PocketContext Echo. It expires in 15 minutes.\n\nOr open: " + m.Link + "\n"
	return subject, body, plain
}

// Text is the copy shown to people.
var Text = appserver.Text{
	AccountName:        "PocketContext Echo",
	LegacyRecreateHint: "Use the release that created it, or start a new project with `pocketcontext-echo init --db NEW_PATH`",
	OAuthResourceName:  "PocketContext Echo",
	OAuthConsent: appserver.OAuthConsentText{
		ConnectionsHTML: `<p>These apps can search, query, and inspect your captured WhatsApp contacts, chats, and messages through MCP tools. Revoke access to disconnect an app.</p>`,
		RequestHTML:     `<p>This assistant will be able to read, search, query, and annotate your personal WhatsApp archive in PocketContext Echo (no WhatsApp automation, no sending messages, no server administration or shell access).</p>`,
		SignInHTML:      `If you are not signed in, open your fresh {{.Product}} sign-in link in another tab of this browser, then return here. You can also <a href="/" target="_blank" rel="noopener">open PocketContext Echo</a> and sign in.`,
		Page: appserver.OAuthPage{
			BrandHTML:        oauthBrandHTML,
			SignInPath:       "/#/signin",
			ConnectionsPath:  "/#/connect",
			ConnectionsLabel: "Chrome & MCP",
		},
	},
	BudgetExhausted: "Request budget exhausted. Retry after the indicated delay.",
	OTPSubject:      "Log in to PocketContext Echo",
	OTPSenderName:   "PocketContext Echo",
	OTPLoginPath:    "/#/login",
	OTPCodeEmail:    signInCodeEmail,
}

const oauthBrandHTML = `<div class="brand"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="8" fill="var(--accent)"/><path d="M10.1 7.8h5.5a2.6 2.6 0 0 1 2.6 2.6v3.8a2.6 2.6 0 0 1-2.6 2.6h-3.5l-2.6 2.4v-2.4h-.2a2.1 2.1 0 0 1-1.9-2.1v-4.3a2.6 2.6 0 0 1 2.7-2.6Z" fill="none" stroke="var(--accent-text)" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round"/><path d="M21.4 9.7a4.2 4.2 0 0 1 0 5.2" fill="none" stroke="var(--accent-text)" stroke-width="2.1" stroke-linecap="round"/><path d="M24.1 7.9a6.8 6.8 0 0 1 0 8.8" fill="none" stroke="var(--accent-text)" stroke-width="1.85" stroke-linecap="round" opacity="0.72"/><rect x="7.5" y="23.4" width="11.5" height="2.4" rx="1.2" fill="var(--accent-text)" opacity="0.78"/><circle cx="22.5" cy="24.6" r="1.55" fill="var(--accent-text)"/></svg><span>PocketContext Echo</span></div>`

// Observe lists the diagnostic labels of the MCP tools and the routes they call.
var Observe = mcpobserve.Policy{
	Tools:     strings.Fields("echo_read echo_search echo_schema echo_query echo_write"),
	APIRoutes: strings.Fields("/api/context/schema /api/context/query /api/context/search /api/echo/read /api/echo/agent-write"),
}

// Policy returns the public routes, maintenance reads, budgets, and observability lists.
func Policy() appserver.Policy {
	return appserver.Policy{
		Accounts:         appserver.AccountsSingle,
		AllowPublicUIDev: true,
		PublicRoute:      PublicRoute,
		Maintenance: maintenance.Policy{
			ReadPosts: map[string]bool{
				"/api/context/query":  true,
				"/api/context/search": true,
				"/api/echo/read":      true,
			},
			ReadGets: map[string]bool{
				"/api/context/schema": true,
			},
		},
		Observe:         Observe,
		OAuthScope:      "echo",
		PublicBodyLimit: (256 << 20) + (1 << 20),
		Hosted: appserver.HostedBudget{
			Label:     "echo",
			Burst:     1200,
			PerSecond: 100,
		},
		Legacy: appserver.LegacySchema{
			Migrations:  []string{},
			Tables:      []string{},
			Description: "unsupported",
		},
	}
}

// Hooks returns the product code at each point the server diverges.
func Hooks() appserver.Hooks {
	return appserver.Hooks{
		PreRegister: func(app core.App, _ *appserver.Project, opts appserver.ServeOptions) error {
			if opts.HTTPSDomain == "" {
				return nil
			}
			cfg, err := LoadPublicConfig()
			if err != nil {
				return fmt.Errorf("public mode refused: %w", err)
			}
			if opts.Hosted {
				return nil
			}
			app.OnServe().BindFunc(func(e *core.ServeEvent) error {
				if err := checkPublicReady(e.App, cfg); err != nil {
					return fmt.Errorf("public mode refused: %w", err)
				}
				return e.Next()
			})
			return nil
		},
		Register: func(app core.App, ctx appserver.RegisterContext) error {
			data, err := assets.Assets.ReadFile("server.json")
			if err != nil {
				return err
			}
			server.RegisterDatabaseBytes(app, data, ctx.LivePath)
			bindPublicGuards(app)
			return echoruntime.Register(app, ctx)
		},
		MCPRedirectExceptions: echoruntime.MCPRedirectExceptions,
	}
}

// Runtime is the one validated runtime of this process.
var Runtime = mustRuntime()

// Profiles is this application's private profile registry.
var Profiles *profiles.Store = Runtime.Profiles()

func mustRuntime() *appserver.Runtime {
	rt, err := NewRuntime(Hooks(), Policy())
	if err != nil {
		panic(err)
	}
	return rt
}

// NewRuntime builds a validated pocketcontext-core runtime with custom hooks and policy.
func NewRuntime(hooks appserver.Hooks, policy appserver.Policy) (*appserver.Runtime, error) {
	return appserver.New(appserver.Config{
		Identity: Identity, Version: buildinfo.Version, Commit: buildinfo.Commit, Assets: assets.Assets,
		Policy: policy, Hooks: hooks, Text: Text,
	})
}
