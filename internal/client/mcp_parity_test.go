package client

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/apis"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tests"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/pocketcontext-labs/pocketcontext-core/appserver"
	"github.com/pocketcontext-labs/pocketcontext-core/database"

	assets "github.com/pocketcontext-labs/pocketcontext-echo"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/appconfig"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/echoruntime"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/pocketcontext/server"
)

func TestMCPOpSchemaParity(t *testing.T) {
	readField, ok := reflect.TypeOf(mcpEchoReadInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpEchoReadInput missing Op field")
	}
	readSchema := readField.Tag.Get("jsonschema")
	if readSchema == "" {
		t.Fatal("mcpEchoReadInput.Op missing jsonschema tag")
	}

	readOps := echoruntime.ReadOps()
	if len(readOps) == 0 {
		t.Fatal("echoruntime.ReadOps() returned empty slice")
	}
	seenRead := map[string]bool{}
	for _, op := range readOps {
		if seenRead[op] {
			t.Errorf("duplicate read op %q in echoruntime.ReadOps()", op)
		}
		seenRead[op] = true
		if !strings.Contains(readSchema, op) {
			t.Errorf("read op %q missing from mcpEchoReadInput jsonschema tag: %q", op, readSchema)
		}
	}

	writeField, ok := reflect.TypeOf(mcpEchoWriteInput{}).FieldByName("Op")
	if !ok {
		t.Fatal("mcpEchoWriteInput missing Op field")
	}
	writeSchema := writeField.Tag.Get("jsonschema")
	if writeSchema == "" {
		t.Fatal("mcpEchoWriteInput.Op missing jsonschema tag")
	}

	writeOps := echoruntime.WriteOps()
	if len(writeOps) == 0 {
		t.Fatal("echoruntime.WriteOps() returned empty slice")
	}
	seenWrite := map[string]bool{}
	for _, op := range writeOps {
		if seenWrite[op] {
			t.Errorf("duplicate write op %q in echoruntime.WriteOps()", op)
		}
		seenWrite[op] = true
		if !strings.Contains(writeSchema, op) {
			t.Errorf("write op %q missing from mcpEchoWriteInput jsonschema tag: %q", op, writeSchema)
		}
	}

	for _, required := range []string{
		"search.global",
		"chat.members",
		"message.get",
		"enrichment.queue",
		"refresh.list",
		"refresh.queue",
		"/api/echo/portable-backup",
		"/api/echo/portable-restore",
	} {
		if !strings.Contains(mcpInstructions, required) {
			t.Errorf("mcpInstructions missing %q", required)
		}
	}
}

type seededEchoFixture struct {
	app         *tests.TestApp
	mux         http.Handler
	token       string
	groupChatID string
	dmChatID    string
	contactID   string
	messageID   string
}

func newSeededEchoFixture(t *testing.T) *seededEchoFixture {
	t.Helper()

	app, err := tests.NewTestAppWithConfig(core.BaseAppConfig{
		DataDir:   t.TempDir(),
		DBConnect: database.Connect,
	})
	if err != nil {
		t.Fatalf("NewTestAppWithConfig: %v", err)
	}
	t.Cleanup(app.Cleanup)

	if err := app.RunAppMigrations(); err != nil {
		t.Fatalf("RunAppMigrations: %v", err)
	}

	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatalf("find users collection: %v", err)
	}
	user := core.NewRecord(usersCol)
	user.SetEmail("owner@echo.example.test")
	user.SetPassword("strong-echo-test-pass-12345")
	if err := app.Save(user); err != nil {
		t.Fatalf("save test user: %v", err)
	}
	token, err := user.NewAuthToken()
	if err != nil {
		t.Fatalf("NewAuthToken: %v", err)
	}

	// Register embedded server.json SQL/search endpoints and Echo runtime endpoints.
	serverJSON, err := assets.Assets.ReadFile("server.json")
	if err != nil {
		t.Fatalf("read embedded server.json: %v", err)
	}
	liveDB := filepath.Join(app.DataDir(), "data.db")
	server.RegisterDatabaseBytes(app, serverJSON, liveDB)
	if err := echoruntime.Register(app, appserver.RegisterContext{LivePath: liveDB}); err != nil {
		t.Fatalf("echoruntime.Register: %v", err)
	}

	r, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("apis.NewRouter: %v", err)
	}
	se := &core.ServeEvent{App: app, Router: r}
	if err := app.OnServe().Trigger(se); err != nil {
		t.Fatalf("OnServe trigger: %v", err)
	}
	mux, err := r.BuildMux()
	if err != nil {
		t.Fatalf("BuildMux: %v", err)
	}

	// Seed realistic Echo domain records: DM chat, group chat, contact, messages, and group member.
	_, err = echoruntime.IngestBatch(app, echoruntime.IngestBatchRequest{
		Source:  "extension",
		Surface: "active_chat",
		Contacts: []echoruntime.IngestContact{
			{
				JID:      "393401234567@c.us",
				Phone:    "+39 340 123 4567",
				FullName: "Ada Lovelace",
				PushName: "Ada",
				About:    "Analytical engine pioneer",
			},
		},
		Chats: []echoruntime.IngestChat{
			{
				ChatKey:            "jid:393401234567@c.us",
				JID:                "393401234567@c.us",
				ChatType:           "dm",
				Title:              "Ada Lovelace",
				ListOrder:          1,
				LastMessageAt:      "2026-12-28T09:00:00Z",
				LastMessagePreview: "Direct parity check ping",
			},
			{
				ChatKey:            "jid:1203630999888777@g.us",
				JID:                "1203630999888777@g.us",
				ChatType:           "group",
				Title:              "Echo Parity Council",
				ParticipantNames:   "Ada Lovelace, Grace Hopper, You",
				Description:        "End-to-end MCP parity verification group",
				ListOrder:          2,
				LastMessageAt:      "2026-12-28T10:00:00Z",
				LastMessagePreview: "Parity contract verified on Echo",
			},
		},
		Messages: []echoruntime.IngestMessage{
			{
				ChatKey:    "jid:393401234567@c.us",
				ChatJID:    "393401234567@c.us",
				ChatTitle:  "Ada Lovelace",
				ChatType:   "dm",
				MessageUID: "false_393401234567@c.us_DM1",
				SenderName: "Ada Lovelace",
				Body:       "Direct parity check ping",
				SentAt:     "2026-12-28T09:00:00Z",
			},
			{
				ChatKey:    "jid:1203630999888777@g.us",
				ChatJID:    "1203630999888777@g.us",
				ChatTitle:  "Echo Parity Council",
				ChatType:   "group",
				MessageUID: "false_1203630999888777@g.us_GRP1",
				SenderName: "Ada Lovelace",
				Body:       "Parity contract verified on Echo",
				SentAt:     "2026-12-28T10:00:00Z",
			},
		},
		Members: []echoruntime.IngestChatMember{
			{
				ChatJID:     "1203630999888777@g.us",
				ChatTitle:   "Echo Parity Council",
				JID:         "393401234567@c.us",
				Phone:       "+39 340 123 4567",
				DisplayName: "Ada Lovelace",
				PushName:    "Ada",
				Role:        "Group admin",
				About:       "Analytical engine pioneer",
			},
		},
	})
	if err != nil {
		t.Fatalf("seed IngestBatch: %v", err)
	}

	groupChat, err := app.FindFirstRecordByFilter("chats", "chat_type = 'group'")
	if err != nil || groupChat == nil {
		t.Fatalf("find seeded group chat: %v", err)
	}
	dmChat, err := app.FindFirstRecordByFilter("chats", "chat_type = 'dm'")
	if err != nil || dmChat == nil {
		t.Fatalf("find seeded dm chat: %v", err)
	}
	contact, err := app.FindFirstRecordByFilter("contacts", "full_name = 'Ada Lovelace'")
	if err != nil || contact == nil {
		t.Fatalf("find seeded contact: %v", err)
	}
	msg, err := app.FindFirstRecordByFilter("messages", "chat_id = {:cid}", map[string]any{"cid": groupChat.Id})
	if err != nil || msg == nil {
		t.Fatalf("find seeded message: %v", err)
	}

	return &seededEchoFixture{
		app:         app,
		mux:         mux,
		token:       token,
		groupChatID: groupChat.Id,
		dmChatID:    dmChat.Id,
		contactID:   contact.Id,
		messageID:   msg.Id,
	}
}

func TestAllReadOpsDispatchCleanly(t *testing.T) {
	fx := newSeededEchoFixture(t)

	// Confirm an unknown op actually produces the expected error string.
	if _, err := echoruntime.DispatchRead(fx.app, "definitely.unknown.op", nil); err == nil || !strings.Contains(err.Error(), "unknown read op") {
		t.Fatalf("expected unknown read op error, got %v", err)
	}

	inputs := map[string]map[string]any{
		"chat.get":      {"id": fx.groupChatID},
		"chat.members":  {"id": fx.groupChatID},
		"contact.get":   {"id": fx.contactID},
		"message.get":   {"id": fx.messageID},
		"search.global": {"query": "Parity"},
	}

	for _, op := range echoruntime.ReadOps() {
		// 1. Even with nil input, DispatchRead must recognize the op (never "unknown read op").
		if _, err := echoruntime.DispatchRead(fx.app, op, nil); err != nil && strings.Contains(err.Error(), "unknown read op") {
			t.Errorf("ReadOps() entry %q returned unknown read op: %v", op, err)
		}
		// 2. With valid input, DispatchRead must succeed cleanly.
		res, err := echoruntime.DispatchRead(fx.app, op, inputs[op])
		if err != nil {
			t.Errorf("DispatchRead(%q) failed: %v", op, err)
			continue
		}
		if res == nil {
			t.Errorf("DispatchRead(%q) returned nil result", op)
		}
	}
}

func TestMCPServerEndToEndParity(t *testing.T) {
	fx := newSeededEchoFixture(t)

	cfg, err := appconfig.LoadPublicConfig()
	if err != nil {
		t.Fatalf("LoadPublicConfig: %v", err)
	}

	mcpSrv := mcp.NewServer(
		&mcp.Implementation{Name: appconfig.Identity.DisplayName, Version: buildinfo.Version},
		&mcp.ServerOptions{
			Instructions: mcpInstructions,
			Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
		},
	)
	mcpSrv.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			caller := &mcpCaller{ctx: ctx, host: "echo.example.test", token: fx.token}
			return next(context.WithValue(ctx, mcpRequestContextKey{}, caller), method, req)
		}
	})
	addMCPTools(mcpSrv, fx.mux, cfg)

	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	ctx := context.Background()
	serverSession, err := mcpSrv.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatalf("mcp server Connect: %v", err)
	}
	t.Cleanup(func() { _ = serverSession.Close() })

	mcpClient := mcp.NewClient(&mcp.Implementation{Name: "parity-test-client", Version: "1.0.0"}, nil)
	clientSession, err := mcpClient.Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatalf("mcp client Connect: %v", err)
	}
	t.Cleanup(func() { _ = clientSession.Close() })

	// 1. Verify tools list and descriptions.
	toolsRes, err := clientSession.ListTools(ctx, &mcp.ListToolsParams{})
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	toolDescs := map[string]string{}
	for _, tool := range toolsRes.Tools {
		toolDescs[tool.Name] = tool.Description
	}
	for _, name := range []string{"echo_read", "echo_write", "echo_search", "echo_schema", "echo_query"} {
		if _, ok := toolDescs[name]; !ok {
			t.Fatalf("expected MCP tool %q in ListTools, got %v", name, toolDescs)
		}
	}
	for _, want := range []string{"search.global", "chat.members", "message.get", "enrichment.queue", "refresh.list", "/api/echo/portable-backup", "/api/echo/portable-restore"} {
		if !strings.Contains(toolDescs["echo_read"], want) {
			t.Errorf("echo_read description missing %q: %q", want, toolDescs["echo_read"])
		}
	}
	for _, want := range []string{"refresh.queue", "/api/echo/portable-backup", "/api/echo/portable-restore"} {
		if !strings.Contains(toolDescs["echo_write"], want) {
			t.Errorf("echo_write description missing %q: %q", want, toolDescs["echo_write"])
		}
	}

	callToolJSON := func(t *testing.T, name string, args map[string]any) map[string]any {
		t.Helper()
		res, err := clientSession.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatalf("CallTool(%s, %v) transport error: %v", name, args, err)
		}
		if res.IsError {
			t.Fatalf("CallTool(%s, %v) returned tool error: %+v", name, args, res.Content)
		}
		if len(res.Content) == 0 {
			t.Fatalf("CallTool(%s) returned empty content", name)
		}
		tc, ok := res.Content[0].(*mcp.TextContent)
		if !ok {
			t.Fatalf("CallTool(%s) content[0] not TextContent: %T", name, res.Content[0])
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(tc.Text), &out); err != nil {
			t.Fatalf("CallTool(%s) invalid JSON %q: %v", name, tc.Text, err)
		}
		return out
	}

	// 2. echo_read: workspace.info
	t.Run("echo_read workspace.info", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{"op": "workspace.info"})
		if out["app"] != "pocketcontext-echo" {
			t.Fatalf("unexpected app: %v", out["app"])
		}
		gotRead := toStringSlice(t, out["read_ops"])
		if !slices.Equal(gotRead, echoruntime.ReadOps()) {
			t.Fatalf("workspace.info read_ops mismatch:\ngot:  %v\nwant: %v", gotRead, echoruntime.ReadOps())
		}
		gotWrite := toStringSlice(t, out["write_ops"])
		if !slices.Equal(gotWrite, echoruntime.WriteOps()) {
			t.Fatalf("workspace.info write_ops mismatch:\ngot:  %v\nwant: %v", gotWrite, echoruntime.WriteOps())
		}
		pb, ok := out["portable_backup"].(map[string]any)
		if !ok {
			t.Fatalf("workspace.info missing portable_backup map: %#v", out["portable_backup"])
		}
		if pb["format"] != "drop-backup/v1" ||
			pb["backup_path"] != "/api/echo/portable-backup" ||
			pb["restore_path"] != "/api/echo/portable-restore" ||
			int64(pb["max_bytes"].(float64)) != int64(256<<20) {
			t.Fatalf("unexpected portable_backup metadata: %#v", pb)
		}
	})

	// 3. echo_read: stats.overview
	t.Run("echo_read stats.overview", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{"op": "stats.overview"})
		if int(out["chats"].(float64)) < 2 || int(out["messages"].(float64)) < 2 || int(out["contacts"].(float64)) < 1 {
			t.Fatalf("unexpected stats.overview counts: %#v", out)
		}
	})

	// 4. echo_read: search.global
	t.Run("echo_read search.global", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{
			"op":    "search.global",
			"input": map[string]any{"query": "Parity"},
		})
		if int(out["total"].(float64)) < 1 {
			t.Fatalf("expected search.global hits for 'Parity', got: %#v", out)
		}
	})

	// 5. echo_read: chat.list
	t.Run("echo_read chat.list", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{"op": "chat.list"})
		if int(out["count"].(float64)) < 2 {
			t.Fatalf("expected >=2 chats in chat.list, got: %#v", out)
		}
	})

	// 6. echo_read: chat.members
	t.Run("echo_read chat.members", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{
			"op":    "chat.members",
			"input": map[string]any{"id": fx.groupChatID},
		})
		if int(out["total_members"].(float64)) < 1 {
			t.Fatalf("expected >=1 member in chat.members, got: %#v", out)
		}
	})

	// 7. echo_read: message.get
	t.Run("echo_read message.get", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{
			"op":    "message.get",
			"input": map[string]any{"id": fx.messageID},
		})
		msgObj, ok := out["message"].(map[string]any)
		if !ok || msgObj["body"] != "Parity contract verified on Echo" {
			t.Fatalf("unexpected message.get payload: %#v", out)
		}
	})

	// 8. echo_read: enrichment.queue
	t.Run("echo_read enrichment.queue", func(t *testing.T) {
		out := callToolJSON(t, "echo_read", map[string]any{
			"op":    "enrichment.queue",
			"input": map[string]any{"limit": 10},
		})
		if _, ok := out["counts"].(map[string]any); !ok {
			t.Fatalf("enrichment.queue missing counts: %#v", out)
		}
		if _, ok := out["pending_refreshes"].([]any); !ok {
			t.Fatalf("enrichment.queue missing pending_refreshes: %#v", out)
		}
	})

	// 9. echo_write: chat.note, contact.note, refresh.queue + echo_read: refresh.list
	t.Run("echo_write chat.note", func(t *testing.T) {
		out := callToolJSON(t, "echo_write", map[string]any{
			"op":    "chat.note",
			"input": map[string]any{"id": fx.groupChatID, "notes": "MCP parity note on chat"},
		})
		ch, ok := out["chat"].(map[string]any)
		if !ok || ch["notes"] != "MCP parity note on chat" {
			t.Fatalf("unexpected chat.note response: %#v", out)
		}
	})

	t.Run("echo_write contact.note", func(t *testing.T) {
		out := callToolJSON(t, "echo_write", map[string]any{
			"op":    "contact.note",
			"input": map[string]any{"id": fx.contactID, "notes": "MCP parity note on contact"},
		})
		co, ok := out["contact"].(map[string]any)
		if !ok || co["notes"] != "MCP parity note on contact" {
			t.Fatalf("unexpected contact.note response: %#v", out)
		}
	})

	t.Run("echo_write refresh.queue and echo_read refresh.list", func(t *testing.T) {
		qOut := callToolJSON(t, "echo_write", map[string]any{
			"op":    "refresh.queue",
			"input": map[string]any{"resource_type": "chat", "resource_id": fx.groupChatID},
		})
		if qOut["ok"] != true {
			t.Fatalf("refresh.queue expected ok=true: %#v", qOut)
		}
		if !strings.HasPrefix(qOut["whatsapp_url"].(string), "https://web.whatsapp.com/") {
			t.Fatalf("unexpected whatsapp_url: %#v", qOut["whatsapp_url"])
		}

		listOut := callToolJSON(t, "echo_read", map[string]any{"op": "refresh.list"})
		if int(listOut["count"].(float64)) < 1 {
			t.Fatalf("expected >=1 pending refresh after refresh.queue, got: %#v", listOut)
		}
	})

	// 10. echo_search (FTS5)
	t.Run("echo_search", func(t *testing.T) {
		out := callToolJSON(t, "echo_search", map[string]any{
			"index": "messages",
			"query": "Parity",
			"limit": 10,
		})
		hits, ok := out["hits"].([]any)
		if !ok || len(hits) == 0 {
			t.Fatalf("expected FTS5 search hits for 'Parity', got: %#v", out)
		}
	})

	// 11. echo_schema: domain tables present, secret tables & raw binary blobs absent
	t.Run("echo_schema", func(t *testing.T) {
		out := callToolJSON(t, "echo_schema", map[string]any{})
		rawTables, ok := out["tables"].([]any)
		if !ok {
			t.Fatalf("echo_schema missing tables slice: %#v", out)
		}
		tables := map[string][]string{}
		for _, item := range rawTables {
			tbl, ok := item.(map[string]any)
			if !ok {
				t.Fatalf("unexpected table entry: %#v", item)
			}
			tName, _ := tbl["name"].(string)
			rawCols, _ := tbl["columns"].([]any)
			cols := make([]string, 0, len(rawCols))
			for _, rc := range rawCols {
				if cm, ok := rc.(map[string]any); ok {
					if cn, ok := cm["name"].(string); ok {
						cols = append(cols, cn)
					}
				}
			}
			tables[tName] = cols
		}
		for _, wantTable := range []string{"contacts", "chats", "chat_members", "messages", "ingest_runs"} {
			colSlice, present := tables[wantTable]
			if !present {
				t.Errorf("echo_schema missing domain table %q", wantTable)
				continue
			}
			for _, forbiddenCol := range []string{"avatar_data", "media_thumb_data"} {
				if slices.Contains(colSlice, forbiddenCol) {
					t.Errorf("echo_schema table %q must NOT expose binary column %q", wantTable, forbiddenCol)
				}
			}
		}
		for _, forbidden := range []string{"users", "ingest_tokens", "echo_settings", "refresh_requests", "sync_requests"} {
			if _, present := tables[forbidden]; present {
				t.Errorf("echo_schema MUST NOT expose secret/internal table %q", forbidden)
			}
		}
	})

	// 12. echo_query: allowlisted SQL succeeds; secret tables rejected
	t.Run("echo_query", func(t *testing.T) {
		out := callToolJSON(t, "echo_query", map[string]any{
			"sql": "SELECT display_name, role FROM chat_members",
		})
		rows, ok := out["rows"].([]any)
		if !ok || len(rows) != 1 {
			t.Fatalf("expected 1 chat_members row from echo_query, got: %#v", out)
		}

		for _, forbiddenSQL := range []string{
			"SELECT * FROM ingest_tokens",
			"SELECT * FROM users",
			"SELECT * FROM echo_settings",
		} {
			res, err := clientSession.CallTool(ctx, &mcp.CallToolParams{
				Name:      "echo_query",
				Arguments: map[string]any{"sql": forbiddenSQL},
			})
			if err == nil && (res == nil || !res.IsError) {
				t.Errorf("echo_query MUST reject %q, but succeeded: %+v", forbiddenSQL, res)
			}
		}
	})
}

func toStringSlice(t *testing.T, v any) []string {
	t.Helper()
	raw, ok := v.([]any)
	if !ok {
		t.Fatalf("expected []any, got %T (%#v)", v, v)
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		s, ok := item.(string)
		if !ok {
			t.Fatalf("expected string element, got %T (%#v)", item, item)
		}
		out = append(out, s)
	}
	return out
}
