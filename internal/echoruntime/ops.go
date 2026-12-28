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

// ReadOps returns the authoritative list of read-only operations handled by DispatchRead.
func ReadOps() []string {
	return []string{
		"workspace.info",
		"stats.overview",
		"search.global",
		"chat.list",
		"chat.get",
		"chat.members",
		"contact.list",
		"contact.get",
		"message.list",
		"message.get",
		"ingest.runs",
		"enrichment.queue",
		"refresh.list",
		"token.list",
		"settings.get",
	}
}

// WriteOps returns the authoritative list of mutating operations handled by DispatchWrite.
func WriteOps() []string {
	return []string{
		"ingest.batch",
		"import.chat",
		"chat.note",
		"contact.note",
		"refresh.queue",
		"token.create",
		"token.revoke",
		"settings.mcp_redirects.set",
	}
}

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
	case "search.global":
		return opSearchGlobal(app, input)
	case "chat.list":
		return opChatList(app, input)
	case "chat.get":
		return opChatGet(app, input)
	case "chat.members":
		return opChatMembers(app, input)
	case "contact.list":
		return opContactList(app, input)
	case "contact.get":
		return opContactGet(app, input)
	case "message.list":
		return opMessageList(app, input)
	case "message.get":
		return opMessageGet(app, input)
	case "ingest.runs":
		return opIngestRuns(app, input)
	case "enrichment.queue":
		kinds := ParseEnrichmentKinds(strInput(input, "kinds"))
		limit := clampInt(intInput(input, "limit", 25), 1, 100)
		return BuildEnrichmentQueue(app, kinds, limit)
	case "refresh.list":
		items := ListPendingRefreshHints(app)
		return map[string]any{"pending_refreshes": items, "count": len(items)}, nil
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
	case "refresh.queue":
		return EnqueueRefreshJob(app, strInput(input, "resource_type"), strInput(input, "resource_id"))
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
		"read_ops":     ReadOps(),
		"write_ops":    WriteOps(),
		"extension":    ExtensionMetadata(app),
		"portable_backup": map[string]any{
			"format":       "drop-backup/v1",
			"backup_path":  "/api/echo/portable-backup",
			"restore_path": "/api/echo/portable-restore",
			"max_bytes":    256 << 20,
		},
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
	var dmChats, groupChats, archivedChats, activeTokens int
	_ = app.DB().NewQuery("SELECT count(*) FROM chats WHERE chat_type = 'dm' AND COALESCE(is_archived, 0) = 0").Row(&dmChats)
	_ = app.DB().NewQuery("SELECT count(*) FROM chats WHERE chat_type = 'group' AND COALESCE(is_archived, 0) = 0").Row(&groupChats)
	_ = app.DB().NewQuery("SELECT count(*) FROM chats WHERE COALESCE(is_archived, 0) = 1").Row(&archivedChats)
	_ = app.DB().NewQuery("SELECT count(*) FROM ingest_tokens WHERE revoked_at = ''").Row(&activeTokens)

	runs, _ := listIngestRuns(app, 10)
	return map[string]any{
		"contacts":       counts["contacts"],
		"chats":          counts["chats"],
		"dm_chats":       dmChats,
		"group_chats":    groupChats,
		"archived_chats": archivedChats,
		"messages":       counts["messages"],
		"ingest_runs":    counts["ingest_runs"],
		"active_tokens":  activeTokens,
		"recent_runs":    runs,
	}, nil
}

func opChatList(app core.App, input map[string]any) (any, error) {
	query := strings.TrimSpace(strInput(input, "query"))
	chatType := strings.TrimSpace(strings.ToLower(strInput(input, "chat_type")))
	archived := strings.TrimSpace(strings.ToLower(strInput(input, "archived")))
	limit := clampInt(intInput(input, "limit", 50), 1, 200)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	// Sort in WhatsApp Web visual order (list_order > 0 ascending) first,
	// falling back to last_message_at / last_seen_at descending for non-sidebar chats.
	whereSQL := []string{}
	sqlParams := dbx.Params{"limit": limit, "offset": offset}
	if chatType == "archived" {
		whereSQL = append(whereSQL, "COALESCE(is_archived, 0) = 1")
	} else {
		if chatType != "" && chatType != "all" {
			whereSQL = append(whereSQL, "chat_type = {:ct}")
			sqlParams["ct"] = chatType
		}
		switch archived {
		case "only", "true", "1":
			whereSQL = append(whereSQL, "COALESCE(is_archived, 0) = 1")
		case "active", "false", "0":
			whereSQL = append(whereSQL, "COALESCE(is_archived, 0) = 0")
		}
	}
	if query != "" {
		likeQ := "%" + strings.ToLower(query) + "%"
		whereSQL = append(whereSQL, "(LOWER(COALESCE(title, '')) LIKE {:q} OR LOWER(COALESCE(participant_names, '')) LIKE {:q} OR LOWER(COALESCE(last_message_preview, '')) LIKE {:q} OR LOWER(COALESCE(notes, '')) LIKE {:q} OR LOWER(COALESCE(jid, '')) LIKE {:q})")
		sqlParams["q"] = likeQ
	}
	sqlStr := "SELECT id FROM chats"
	if len(whereSQL) > 0 {
		sqlStr += " WHERE " + strings.Join(whereSQL, " AND ")
	}
	sqlStr += ` ORDER BY
		CASE WHEN COALESCE(list_order, 0) > 0 THEN 0 ELSE 1 END ASC,
		CASE WHEN COALESCE(list_order, 0) > 0 THEN list_order ELSE 2147483647 END ASC,
		last_message_at DESC,
		last_seen_at DESC,
		updated DESC
		LIMIT {:limit} OFFSET {:offset}`

	var ids []string
	if err := app.DB().NewQuery(sqlStr).Bind(sqlParams).Column(&ids); err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		if r, err := app.FindRecordById("chats", id); err == nil && r != nil {
			items = append(items, serializeChat(r))
		}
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

	// Link DM chat to its matching contact record (for internal cross-linking in UI).
	contactID := ""
	if rec.GetString("chat_type") == "dm" {
		if jid := NormalizeJID(rec.GetString("jid")); jid != "" && !IsGroupJID(jid) {
			if cRec, err := app.FindFirstRecordByFilter("contacts", "jid = {:j}", dbx.Params{"j": jid}); err == nil && cRec != nil {
				contactID = cRec.Id
			}
		}
		if contactID == "" {
			if title := strings.TrimSpace(rec.GetString("title")); title != "" {
				var ids []string
				if err := app.DB().NewQuery("SELECT id FROM contacts WHERE LOWER(TRIM(full_name)) = {:t} LIMIT 2").Bind(dbx.Params{"t": strings.ToLower(title)}).Column(&ids); err == nil && len(ids) == 1 {
					contactID = ids[0]
				}
			}
		}
	}

	return map[string]any{
		"chat":           serializeChat(rec),
		"messages":       serialized,
		"total_messages": total,
		"has_more":       offset+len(msgs) < total,
		"next_offset":    offset + len(msgs),
		"contact_id":     contactID,
		"member_count":   countChatMembers(app, rec),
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

	// Link contact to its direct chat (for internal cross-linking in UI).
	dmChatID := ""
	if jid := NormalizeJID(rec.GetString("jid")); jid != "" && !IsGroupJID(jid) {
		if ch, err := app.FindFirstRecordByFilter("chats", "jid = {:j}", dbx.Params{"j": jid}); err == nil && ch != nil {
			dmChatID = ch.Id
		}
	}
	if dmChatID == "" {
		if name := strings.TrimSpace(rec.GetString("full_name")); name != "" {
			var ids []string
			if err := app.DB().NewQuery("SELECT id FROM chats WHERE chat_type = 'dm' AND LOWER(TRIM(title)) = {:t} LIMIT 2").Bind(dbx.Params{"t": strings.ToLower(name)}).Column(&ids); err == nil && len(ids) == 1 {
				dmChatID = ids[0]
			}
		}
	}

	return map[string]any{
		"contact":        serializeContact(rec),
		"messages":       serialized,
		"total_messages": total,
		"dm_chat_id":     dmChatID,
	}, nil
}

func opMessageGet(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("message id is required")
	}
	rec, err := app.FindRecordById("messages", id)
	if err != nil {
		return nil, errors.New("message not found")
	}
	chatTitle := ""
	if cid := rec.GetString("chat_id"); cid != "" {
		if ch, err := app.FindRecordById("chats", cid); err == nil && ch != nil {
			chatTitle = ch.GetString("title")
		}
	}
	return map[string]any{
		"message": serializeMessage(rec, chatTitle),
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
	phone := r.GetString("phone")
	jid := r.GetString("jid")
	return map[string]any{
		"id":            r.Id,
		"natural_key":   r.GetString("natural_key"),
		"jid":           jid,
		"phone":         phone,
		"full_name":     r.GetString("full_name"),
		"push_name":     r.GetString("push_name"),
		"about":         r.GetString("about"),
		"avatar_data":   r.GetString("avatar_data"),
		"notes":         r.GetString("notes"),
		"whatsapp_url":  WhatsAppURLForPhone(phone, jid),
		"refresh_path":  RefreshPathForResource("contact", r.Id),
		"first_seen_at": r.GetString("first_seen_at"),
		"last_seen_at":  r.GetString("last_seen_at"),
		"created":       r.GetString("created"),
		"updated":       r.GetString("updated"),
	}
}

func serializeChat(r *core.Record) map[string]any {
	jid := r.GetString("jid")
	title := r.GetString("title")
	phone := ""
	if !IsGroupJID(jid) {
		phone = PhoneFromJID(jid)
		if phone == "" && looksLikePhone(title) {
			phone = NormalizePhone(title)
		}
	}
	return map[string]any{
		"id":                   r.Id,
		"natural_key":          r.GetString("natural_key"),
		"chat_key":             r.GetString("chat_key"),
		"jid":                  jid,
		"chat_type":            r.GetString("chat_type"),
		"is_archived":          r.GetBool("is_archived"),
		"list_order":           r.GetInt("list_order"),
		"avatar_data":          r.GetString("avatar_data"),
		"title":                title,
		"participant_names":    r.GetString("participant_names"),
		"description":          r.GetString("description"),
		"last_message_at":      r.GetString("last_message_at"),
		"last_message_preview": r.GetString("last_message_preview"),
		"message_count":        r.GetInt("message_count"),
		"notes":                r.GetString("notes"),
		"whatsapp_url":         WhatsAppURLForPhone(phone, jid),
		"refresh_path":         RefreshPathForResource("chat", r.Id),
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
		"media_thumb_data":  r.GetString("media_thumb_data"),
		"sent_at":           r.GetString("sent_at"),
		"sent_precision":    r.GetString("sent_precision"),
		"is_from_me":        r.GetBool("is_from_me"),
		"source":            r.GetString("source"),
		"refresh_path":      RefreshPathForResource("message", r.Id),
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
