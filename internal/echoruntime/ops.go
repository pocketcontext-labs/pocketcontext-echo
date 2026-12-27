package echoruntime

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-echo/internal/buildinfo"
)

// DispatchRead executes a read-only Echo operation.
func DispatchRead(app core.App, op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	switch strings.TrimSpace(op) {
	case "workspace.info":
		return opWorkspaceInfo(app)
	case "stats.overview":
		return opStatsOverview(app)
	case "chat.list":
		return opChatList(app, input)
	case "chat.get":
		return opChatGet(app, input)
	case "contact.list":
		return opContactList(app, input)
	case "contact.get":
		return opContactGet(app, input)
	case "message.list":
		return opMessageList(app, input)
	case "ingest.runs":
		return opIngestRuns(app, input)
	case "token.list":
		tokens, err := ListIngestTokens(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"tokens": tokens}, nil
	case "settings.get":
		exceptions, err := MCPRedirectExceptions(app)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": exceptions}, nil
	default:
		return nil, fmt.Errorf("unknown read op %q", op)
	}
}

// DispatchWrite executes a mutating Echo operation (for owner UI/CLI or MCP agent).
func DispatchWrite(app core.App, op string, input map[string]any) (any, error) {
	if input == nil {
		input = map[string]any{}
	}
	switch strings.TrimSpace(op) {
	case "ingest.batch":
		var req IngestBatchRequest
		if err := decodeMap(input, &req); err != nil {
			return nil, fmt.Errorf("invalid ingest.batch input: %w", err)
		}
		return IngestBatch(app, req)
	case "import.chat":
		text := strInput(input, "text")
		filename := strInput(input, "filename")
		chatTitle := strInput(input, "chat_title")
		myName := strInput(input, "my_name")
		return ImportWhatsAppChat(app, filename, chatTitle, myName, text)
	case "chat.note":
		return opChatNote(app, input)
	case "contact.note":
		return opContactNote(app, input)
	case "token.create":
		meta, secret, err := CreateIngestToken(app, strInput(input, "label"))
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"token":       meta,
			"token_value": secret,
			"note":        "Store this write-only ingest token now; it will not be shown again.",
		}, nil
	case "token.revoke":
		meta, err := RevokeIngestToken(app, strInput(input, "id"))
		if err != nil {
			return nil, err
		}
		return map[string]any{"token": meta}, nil
	case "settings.mcp_redirects.set":
		raw, ok := input["exceptions"]
		var list []string
		if ok && raw != nil {
			b, err := json.Marshal(raw)
			if err != nil {
				return nil, errors.New("exceptions must be a list of URLs")
			}
			if err := json.Unmarshal(b, &list); err != nil {
				return nil, errors.New("exceptions must be a list of URLs")
			}
		}
		saved, err := SetMCPRedirectExceptions(app, list)
		if err != nil {
			return nil, err
		}
		return map[string]any{"mcp_redirect_exceptions": saved}, nil
	default:
		return nil, fmt.Errorf("unknown write op %q", op)
	}
}

func opWorkspaceInfo(app core.App) (any, error) {
	stats, err := opStatsOverview(app)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"app":          "pocketcontext-echo",
		"display_name": "PocketContext Echo",
		"version":      buildinfo.Version,
		"commit":       buildinfo.Commit,
		"stats":        stats,
	}, nil
}

func opStatsOverview(app core.App) (any, error) {
	counts := map[string]int{}
	for _, table := range []string{"contacts", "chats", "messages", "ingest_runs"} {
		var n int
		if err := app.DB().NewQuery("SELECT count(*) FROM " + table).Row(&n); err != nil {
			return nil, err
		}
		counts[table] = n
	}
	var dmChats, groupChats, activeTokens int
	_ = app.DB().NewQuery("SELECT count(*) FROM chats WHERE chat_type = 'dm'").Row(&dmChats)
	_ = app.DB().NewQuery("SELECT count(*) FROM chats WHERE chat_type = 'group'").Row(&groupChats)
	_ = app.DB().NewQuery("SELECT count(*) FROM ingest_tokens WHERE revoked_at = ''").Row(&activeTokens)

	runs, _ := listIngestRuns(app, 10)
	return map[string]any{
		"contacts":      counts["contacts"],
		"chats":         counts["chats"],
		"dm_chats":      dmChats,
		"group_chats":   groupChats,
		"messages":      counts["messages"],
		"ingest_runs":   counts["ingest_runs"],
		"active_tokens": activeTokens,
		"recent_runs":   runs,
	}, nil
}

func opChatList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	chatType := strings.TrimSpace(strings.ToLower(strInput(input, "chat_type")))
	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	clauses := []string{}
	params := dbx.Params{}
	if chatType != "" && chatType != "all" {
		clauses = append(clauses, "chat_type = {:ct}")
		params["ct"] = chatType
	}
	if query != "" {
		clauses = append(clauses, "(title ~ {:q} || participant_names ~ {:q} || last_message_preview ~ {:q} || notes ~ {:q} || jid ~ {:q})")
		params["q"] = query
	}
	filter := strings.Join(clauses, " && ")
	records, err := app.FindRecordsByFilter("chats", filter, "-last_message_at,-last_seen_at,-updated", limit, offset, params)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(records))
	for _, r := range records {
		items = append(items, serializeChat(r))
	}
	return map[string]any{"chats": items, "count": len(items)}, nil
}

func opChatGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("chat id is required")
	}
	rec, err := app.FindRecordById("chats", id)
	if err != nil {
		return nil, errors.New("chat not found")
	}
	limit := clampInt(intInput(input, "limit", 100), 1, 500)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	msgs, err := app.FindRecordsByFilter("messages", "chat_id = {:cid}", "-sent_at,-created", limit, offset, dbx.Params{"cid": rec.Id})
	if err != nil {
		return nil, err
	}
	// Present chronologically ascending inside a single chat detail view.
	serialized := make([]map[string]any, 0, len(msgs))
	for i := len(msgs) - 1; i >= 0; i-- {
		serialized = append(serialized, serializeMessage(msgs[i], rec.GetString("title")))
	}
	var total int
	_ = app.DB().NewQuery("SELECT count(*) FROM messages WHERE chat_id = {:cid}").Bind(dbx.Params{"cid": rec.Id}).Row(&total)
	return map[string]any{
		"chat":           serializeChat(rec),
		"messages":       serialized,
		"total_messages": total,
	}, nil
}

func opContactList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	filter := ""
	params := dbx.Params{}
	if query != "" {
		filter = "(full_name ~ {:q} || push_name ~ {:q} || phone ~ {:q} || jid ~ {:q} || about ~ {:q} || notes ~ {:q})"
		params["q"] = query
	}
	records, err := app.FindRecordsByFilter("contacts", filter, "-last_seen_at,-updated", limit, offset, params)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(records))
	for _, r := range records {
		items = append(items, serializeContact(r))
	}
	return map[string]any{"contacts": items, "count": len(items)}, nil
}

func opContactGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("contact id is required")
	}
	rec, err := app.FindRecordById("contacts", id)
	if err != nil {
		return nil, errors.New("contact not found")
	}
	limit := clampInt(intInput(input, "limit", 80), 1, 300)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	msgs, err := app.FindRecordsByFilter("messages", "sender_contact_id = {:cid}", "-sent_at,-created", limit, offset, dbx.Params{"cid": rec.Id})
	if err != nil {
		return nil, err
	}
	chatTitles := loadChatTitleMap(app, msgs)
	serialized := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		serialized = append(serialized, serializeMessage(m, chatTitles[m.GetString("chat_id")]))
	}
	var total int
	_ = app.DB().NewQuery("SELECT count(*) FROM messages WHERE sender_contact_id = {:cid}").Bind(dbx.Params{"cid": rec.Id}).Row(&total)
	return map[string]any{
		"contact":        serializeContact(rec),
		"messages":       serialized,
		"total_messages": total,
	}, nil
}

func opMessageList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	chatID := strings.TrimSpace(strInput(input, "chat_id"))
	contactID := strings.TrimSpace(strInput(input, "contact_id"))
	limit := clampInt(intInput(input, "limit", 60), 1, 300)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	clauses := []string{}
	params := dbx.Params{}
	if chatID != "" {
		clauses = append(clauses, "chat_id = {:cid}")
		params["cid"] = chatID
	}
	if contactID != "" {
		clauses = append(clauses, "sender_contact_id = {:scid}")
		params["scid"] = contactID
	}
	if query != "" {
		clauses = append(clauses, "(body ~ {:q} || sender_name ~ {:q} || quoted_body ~ {:q})")
		params["q"] = query
	}
	filter := strings.Join(clauses, " && ")
	msgs, err := app.FindRecordsByFilter("messages", filter, "-sent_at,-created", limit, offset, params)
	if err != nil {
		return nil, err
	}
	chatTitles := loadChatTitleMap(app, msgs)
	items := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		items = append(items, serializeMessage(m, chatTitles[m.GetString("chat_id")]))
	}
	return map[string]any{"messages": items, "count": len(items)}, nil
}

func opIngestRuns(app core.App, input map[string]any) (any, error) {
	limit := clampInt(intInput(input, "limit", 25), 1, 200)
	runs, err := listIngestRuns(app, limit)
	if err != nil {
		return nil, err
	}
	return map[string]any{"runs": runs, "count": len(runs)}, nil
}

func listIngestRuns(app core.App, limit int) ([]map[string]any, error) {
	recs, err := app.FindRecordsByFilter("ingest_runs", "", "-created", limit, 0)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(recs))
	for _, r := range recs {
		out = append(out, map[string]any{
			"id":             r.Id,
			"source":         r.GetString("source"),
			"surface":        r.GetString("surface"),
			"items_received": r.GetInt("items_received"),
			"items_upserted": r.GetInt("items_upserted"),
			"items_skipped":  r.GetInt("items_skipped"),
			"page_url":       r.GetString("page_url"),
			"created":        r.GetString("created"),
		})
	}
	return out, nil
}

func opChatNote(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("chat id is required")
	}
	rec, err := app.FindRecordById("chats", id)
	if err != nil {
		return nil, errors.New("chat not found")
	}
	rec.Set("notes", truncateText(strInput(input, "notes"), 8000))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return map[string]any{"chat": serializeChat(rec)}, nil
}

func opContactNote(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("contact id is required")
	}
	rec, err := app.FindRecordById("contacts", id)
	if err != nil {
		return nil, errors.New("contact not found")
	}
	rec.Set("notes", truncateText(strInput(input, "notes"), 8000))
	if err := app.Save(rec); err != nil {
		return nil, err
	}
	return map[string]any{"contact": serializeContact(rec)}, nil
}

func loadChatTitleMap(app core.App, msgs []*core.Record) map[string]string {
	titles := map[string]string{}
	for _, m := range msgs {
		cid := m.GetString("chat_id")
		if cid == "" {
			continue
		}
		if _, ok := titles[cid]; ok {
			continue
		}
		if rec, err := app.FindRecordById("chats", cid); err == nil && rec != nil {
			titles[cid] = rec.GetString("title")
		}
	}
	return titles
}

func serializeContact(r *core.Record) map[string]any {
	return map[string]any{
		"id":            r.Id,
		"natural_key":   r.GetString("natural_key"),
		"jid":           r.GetString("jid"),
		"phone":         r.GetString("phone"),
		"full_name":     r.GetString("full_name"),
		"push_name":     r.GetString("push_name"),
		"about":         r.GetString("about"),
		"notes":         r.GetString("notes"),
		"first_seen_at": r.GetString("first_seen_at"),
		"last_seen_at":  r.GetString("last_seen_at"),
		"created":       r.GetString("created"),
		"updated":       r.GetString("updated"),
	}
}

func serializeChat(r *core.Record) map[string]any {
	return map[string]any{
		"id":                   r.Id,
		"natural_key":          r.GetString("natural_key"),
		"chat_key":             r.GetString("chat_key"),
		"jid":                  r.GetString("jid"),
		"chat_type":            r.GetString("chat_type"),
		"title":                r.GetString("title"),
		"participant_names":    r.GetString("participant_names"),
		"description":          r.GetString("description"),
		"last_message_at":      r.GetString("last_message_at"),
		"last_message_preview": r.GetString("last_message_preview"),
		"message_count":        r.GetInt("message_count"),
		"notes":                r.GetString("notes"),
		"first_seen_at":        r.GetString("first_seen_at"),
		"last_seen_at":         r.GetString("last_seen_at"),
		"created":              r.GetString("created"),
		"updated":              r.GetString("updated"),
	}
}

func serializeMessage(r *core.Record, chatTitle string) map[string]any {
	return map[string]any{
		"id":                r.Id,
		"natural_key":       r.GetString("natural_key"),
		"chat_id":           r.GetString("chat_id"),
		"chat_title":        chatTitle,
		"message_uid":       r.GetString("message_uid"),
		"sender_contact_id": r.GetString("sender_contact_id"),
		"sender_name":       r.GetString("sender_name"),
		"body":              r.GetString("body"),
		"quoted_sender":     r.GetString("quoted_sender"),
		"quoted_body":       r.GetString("quoted_body"),
		"media_type":        r.GetString("media_type"),
		"sent_at":           r.GetString("sent_at"),
		"sent_precision":    r.GetString("sent_precision"),
		"is_from_me":        r.GetBool("is_from_me"),
		"source":            r.GetString("source"),
		"first_seen_at":     r.GetString("first_seen_at"),
		"last_seen_at":      r.GetString("last_seen_at"),
		"created":           r.GetString("created"),
		"updated":           r.GetString("updated"),
	}
}

func strInput(m map[string]any, key string) string {
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func intInput(m map[string]any, key string, fallback int) int {
	v, ok := m[key]
	if !ok || v == nil {
		return fallback
	}
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return int(i)
		}
	}
	return fallback
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func decodeMap(src map[string]any, dst any) error {
	b, err := json.Marshal(src)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}
