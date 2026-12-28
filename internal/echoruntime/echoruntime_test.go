package echoruntime

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/portablebackup"
)

func newTestApp(t *testing.T) core.App {
	t.Helper()
	dir := t.TempDir()
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: dir})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap test app: %v", err)
	}
	if err := migrate1810900000EchoSchema(app); err != nil {
		t.Fatalf("migrate echo schema: %v", err)
	}
	t.Cleanup(func() {
		_ = app.ResetBootstrapState()
	})
	return app
}

func TestChatMergeWithoutSplittingAndPreviewOrdering(t *testing.T) {
	app := newTestApp(t)

	// 1. First arrive via sidebar / .txt export with title only (no JID).
	res1, err := IngestBatch(app, IngestBatchRequest{
		Source:  "whatsapp_export",
		Surface: "chat_export",
		Messages: []IngestMessage{
			{
				ChatTitle:  "Ada Lovelace",
				SenderName: "Ada Lovelace",
				Body:       "Newest message at 14:30",
				SentAt:     "2026-12-27T14:30:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch 1 failed: %v", err)
	}
	if res1.MessagesUpserted != 1 {
		t.Fatalf("expected 1 message upserted, got %+v", res1)
	}

	// 2. Later arrive via active DOM with JID + older message + same title.
	res2, err := IngestBatch(app, IngestBatchRequest{
		Source:  "whatsapp_dom",
		Surface: "active_chat",
		Messages: []IngestMessage{
			{
				ChatJID:    "393401234567@c.us",
				ChatTitle:  "Ada Lovelace",
				MessageUID: "false_393401234567@c.us_OLD1",
				SenderName: "Ada Lovelace",
				Body:       "Older message at 09:00",
				SentAt:     "2026-12-27T09:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch 2 failed: %v", err)
	}
	if res2.MessagesUpserted != 1 {
		t.Fatalf("expected 1 older message upserted, got %+v", res2)
	}

	// Verify there is STILL only 1 chat (upgraded with JID, not split!) and preview stayed at 14:30.
	chats, err := app.FindAllRecords("chats")
	if err != nil {
		t.Fatalf("FindAllRecords chats: %v", err)
	}
	if len(chats) != 1 {
		t.Fatalf("expected 1 merged chat, got %d", len(chats))
	}
	c := chats[0]
	if c.GetString("jid") != "393401234567@c.us" {
		t.Fatalf("expected chat upgraded with jid, got %q", c.GetString("jid"))
	}
	if c.GetString("last_message_preview") != "Newest message at 14:30" {
		t.Fatalf("older message overwrote preview! got %q", c.GetString("last_message_preview"))
	}
	if c.GetString("last_message_at") != "2026-12-27T14:30:00Z" {
		t.Fatalf("older message overwrote last_message_at! got %q", c.GetString("last_message_at"))
	}
	if c.GetInt("message_count") != 2 {
		t.Fatalf("expected message_count=2, got %d", c.GetInt("message_count"))
	}

	// 3. Re-ingest a title-only message matching the same chat -> must still stay 1 chat!
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_export",
		Messages: []IngestMessage{
			{
				ChatTitle:  "Ada Lovelace",
				SenderName: "You",
				Body:       "Even newer reply at 15:00",
				SentAt:     "2026-12-27T15:00:00Z",
				IsFromMe:   true,
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch 3 failed: %v", err)
	}
	chats, _ = app.FindAllRecords("chats")
	if len(chats) != 1 {
		t.Fatalf("expected 1 chat after title-only backfill into JID chat, got %d", len(chats))
	}
	if chats[0].GetString("last_message_preview") != "Even newer reply at 15:00" {
		t.Fatalf("expected newer message to advance preview, got %q", chats[0].GetString("last_message_preview"))
	}
	if chats[0].GetInt("message_count") != 3 {
		t.Fatalf("expected message_count=3, got %d", chats[0].GetInt("message_count"))
	}
}

func TestMessageDeduplicationAcrossDOMAndExport(t *testing.T) {
	app := newTestApp(t)

	// Ingest via DOM with minute precision and message_uid.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Messages: []IngestMessage{
			{
				ChatJID:       "393401234567@c.us",
				ChatTitle:     "Ada Lovelace",
				MessageUID:    "true_393401234567@c.us_ABC123",
				SenderName:    "You",
				Body:          "See you at 8pm!",
				SentAt:        "2026-12-27T14:22:00Z",
				SentPrecision: "minute",
				IsFromMe:      true,
			},
		},
	})
	if err != nil {
		t.Fatalf("DOM ingest failed: %v", err)
	}

	// Ingest exact same message via iOS .txt export (second precision, owner display name, no uid).
	iosTxt := "[27/12/2026, 14:22:10] Alberto: See you at 8pm!\n"
	imp, err := ImportWhatsAppChat(app, "WhatsApp Chat with Ada Lovelace.txt", "", "Alberto", iosTxt)
	if err != nil {
		t.Fatalf("ImportWhatsAppChat failed: %v", err)
	}
	if imp.ParsedMessages != 1 {
		t.Fatalf("expected 1 parsed message, got %d", imp.ParsedMessages)
	}

	msgs, err := app.FindAllRecords("messages")
	if err != nil {
		t.Fatalf("FindAllRecords messages: %v", err)
	}
	if len(msgs) != 1 {
		t.Fatalf("expected cross-source dedup to keep 1 message, got %d", len(msgs))
	}
	if msgs[0].GetString("sent_at") != "2026-12-27T14:22:10Z" {
		t.Fatalf("expected second-precision timestamp upgrade, got %q", msgs[0].GetString("sent_at"))
	}
}

func TestWhatsAppExportParserFormats(t *testing.T) {
	t.Run("filename inference", func(t *testing.T) {
		if got := InferChatTitleFromFilename("WhatsApp Chat with Ada Lovelace.txt", ""); got != "Ada Lovelace" {
			t.Fatalf("got %q", got)
		}
		if got := InferChatTitleFromFilename("_chat.txt", "Product Team"); got != "Product Team" {
			t.Fatalf("got %q", got)
		}
		if got := InferChatTitleFromFilename("_chat.txt", ""); got != "WhatsApp Chat" {
			t.Fatalf("got %q", got)
		}
	})

	t.Run("iOS format with multiline and system notice", func(t *testing.T) {
		raw := "\ufeff\u200e[27/12/2026, 14:20:00] Ada Lovelace: \u200eMessages and calls are end-to-end encrypted.\n" +
			"[27/12/2026, 14:22:10] Ada Lovelace: First line\nSecond line of message\n" +
			"[27/12/2026, 14:23:05] Alberto: Got it!\n"
		parsed, err := ParseWhatsAppExport(raw, "WhatsApp Chat with Ada Lovelace.txt", "", "Alberto")
		if err != nil {
			t.Fatalf("ParseWhatsAppExport iOS failed: %v", err)
		}
		if parsed.ChatTitle != "Ada Lovelace" {
			t.Fatalf("title = %q", parsed.ChatTitle)
		}
		if len(parsed.Messages) != 2 {
			t.Fatalf("expected 2 messages, got %d", len(parsed.Messages))
		}
		if parsed.SystemLines != 1 {
			t.Fatalf("expected 1 system notice skipped, got %d", parsed.SystemLines)
		}
		if parsed.Messages[0].Body != "First line\nSecond line of message" {
			t.Fatalf("multiline body = %q", parsed.Messages[0].Body)
		}
		if parsed.Messages[0].SentAt != "2026-12-27T14:22:10Z" {
			t.Fatalf("sent_at = %q", parsed.Messages[0].SentAt)
		}
		if !parsed.Messages[1].IsFromMe {
			t.Fatalf("expected Alberto message marked IsFromMe=true")
		}
	})

	t.Run("Android EU format", func(t *testing.T) {
		raw := "27/12/2026, 14:22 - Messages and calls are end-to-end encrypted.\n" +
			"27/12/2026, 14:22 - Ada Lovelace: Hello from Android\n" +
			"27/12/2026, 14:25 - Grace Hopper: <Media omitted>\n" +
			"27/12/2026, 14:26 - Charles Babbage: Count me in\n"
		parsed, err := ParseWhatsAppExport(raw, "Founders.txt", "", "")
		if err != nil {
			t.Fatalf("ParseWhatsAppExport Android failed: %v", err)
		}
		if parsed.ChatType != "group" {
			t.Fatalf("expected group chat_type for 3 participants, got %q", parsed.ChatType)
		}
		if len(parsed.Messages) != 3 {
			t.Fatalf("expected 3 messages, got %d", len(parsed.Messages))
		}
		if parsed.Messages[1].MediaType != "media" {
			t.Fatalf("expected media_type=media, got %q", parsed.Messages[1].MediaType)
		}
	})

	t.Run("US 12-hour format", func(t *testing.T) {
		raw := "12/27/26, 2:22 PM - Ada Lovelace: Afternoon check-in\n" +
			"12/27/26, 12:05 AM - Ada Lovelace: Midnight note\n"
		parsed, err := ParseWhatsAppExport(raw, "WhatsApp Chat with Ada Lovelace.txt", "", "")
		if err != nil {
			t.Fatalf("ParseWhatsAppExport US failed: %v", err)
		}
		if parsed.Messages[0].SentAt != "2026-12-27T14:22:00Z" {
			t.Fatalf("US PM timestamp = %q", parsed.Messages[0].SentAt)
		}
		if parsed.Messages[1].SentAt != "2026-12-27T00:05:00Z" {
			t.Fatalf("US 12 AM timestamp = %q", parsed.Messages[1].SentAt)
		}
	})
}

func TestIngestTokensLifecycleAndBackupScrub(t *testing.T) {
	app := newTestApp(t)

	meta, secret, err := CreateIngestToken(app, "MacBook Chrome")
	if err != nil {
		t.Fatalf("CreateIngestToken: %v", err)
	}
	if !strings.HasPrefix(secret, IngestTokenPrefix) {
		t.Fatalf("expected %s prefix, got %q", IngestTokenPrefix, secret)
	}
	if !meta.Active || meta.Label != "MacBook Chrome" {
		t.Fatalf("unexpected token meta: %+v", meta)
	}

	// Authenticate succeeds with valid secret.
	rec, err := AuthenticateIngestToken(app, secret)
	if err != nil || rec.Id != meta.ID {
		t.Fatalf("AuthenticateIngestToken failed: %v", err)
	}

	// Rejects wrong token.
	if _, err := AuthenticateIngestToken(app, "echo_ing_wrongtoken0000000000000000"); err == nil {
		t.Fatalf("expected wrong token to fail")
	}

	// Portable backup scrubs ingest_tokens.
	liveDB := filepath.Join(app.DataDir(), "data.db")
	zipPath := filepath.Join(t.TempDir(), "echo-backup.zip")
	if err := CreatePortableBackup(context.Background(), zipPath, liveDB, app.DataDir(), t.TempDir(), nil, portablebackup.DefaultMaxBytes); err != nil {
		t.Fatalf("CreatePortableBackup: %v", err)
	}
	extractDir := t.TempDir()
	ext, err := portablebackup.ExtractAndValidate(context.Background(), zipPath, extractDir, portablebackup.ExtractOptions{
		ExpectedApp: "echo",
		MaxBytes:    portablebackup.DefaultMaxBytes,
	})
	if err != nil {
		t.Fatalf("ExtractAndValidate: %v", err)
	}
	db, err := sql.Open("sqlite3", ext.DBPath)
	if err != nil {
		t.Fatalf("open backup db: %v", err)
	}
	defer db.Close()
	var tokenCount int
	if err := db.QueryRow("SELECT count(*) FROM ingest_tokens").Scan(&tokenCount); err != nil {
		t.Fatalf("query ingest_tokens in backup: %v", err)
	}
	if tokenCount != 0 {
		t.Fatalf("expected 0 ingest_tokens in portable backup, got %d", tokenCount)
	}

	// Revoke token and verify it is rejected.
	revoked, err := RevokeIngestToken(app, meta.ID)
	if err != nil || revoked.Active {
		t.Fatalf("RevokeIngestToken: %+v %v", revoked, err)
	}
	if _, err := AuthenticateIngestToken(app, secret); err == nil {
		t.Fatalf("expected revoked token to fail")
	}
}

func TestDispatchReadAndWriteOps(t *testing.T) {
	app := newTestApp(t)

	_, err := DispatchWrite(app, "import.chat", map[string]any{
		"filename": "WhatsApp Chat with Grace Hopper.txt",
		"text":     "27/12/2026, 10:15 - Grace Hopper: Ship the compiler!\n",
	})
	if err != nil {
		t.Fatalf("import.chat op failed: %v", err)
	}

	stats, err := DispatchRead(app, "stats.overview", nil)
	if err != nil {
		t.Fatalf("stats.overview: %v", err)
	}
	sm := stats.(map[string]any)
	if sm["chats"].(int) != 1 || sm["messages"].(int) != 1 || sm["contacts"].(int) != 1 {
		t.Fatalf("unexpected stats: %+v", sm)
	}

	chatList, err := DispatchRead(app, "chat.list", map[string]any{"query": "Grace"})
	if err != nil {
		t.Fatalf("chat.list: %v", err)
	}
	chats := chatList.(map[string]any)["chats"].([]map[string]any)
	if len(chats) != 1 {
		t.Fatalf("expected 1 chat, got %d", len(chats))
	}
	chatID := chats[0]["id"].(string)

	// Add private note to chat.
	if _, err := DispatchWrite(app, "chat.note", map[string]any{"id": chatID, "notes": "Key engineering advisor"}); err != nil {
		t.Fatalf("chat.note: %v", err)
	}
	gotChat, err := DispatchRead(app, "chat.get", map[string]any{"id": chatID})
	if err != nil {
		t.Fatalf("chat.get: %v", err)
	}
	if gotChat.(map[string]any)["chat"].(map[string]any)["notes"] != "Key engineering advisor" {
		t.Fatalf("note did not persist: %+v", gotChat)
	}

	// Settings roundtrip.
	if _, err := DispatchWrite(app, "settings.mcp_redirects.set", map[string]any{
		"exceptions": []string{"https://claude.ai/api/mcp/auth_callback"},
	}); err != nil {
		t.Fatalf("settings.mcp_redirects.set: %v", err)
	}
	ex, err := MCPRedirectExceptions(app)
	if err != nil || len(ex) != 1 || ex[0] != "https://claude.ai/api/mcp/auth_callback" {
		t.Fatalf("MCPRedirectExceptions: %v %v", ex, err)
	}
}

func TestSidebarAuthoritativeHealingAndPoisonedMessageHealing(t *testing.T) {
	app := newTestApp(t)
	todayDate := nowUTC()[:10]

	// 1. Seed a poisoned audio message stamped with today's capture day + 20:26 UTC.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Messages: []IngestMessage{{
			ChatJID:       "393401234567@c.us",
			ChatTitle:     "Zio #blackberry",
			ChatType:      "dm",
			MediaType:     "audio",
			SentAt:        todayDate + "T20:26:00Z",
			SentPrecision: "minute",
			IsFromMe:      true,
		}},
	})
	if err != nil {
		t.Fatalf("seed poisoned audio: %v", err)
	}

	// 2. Live sidebar update (list_order > 0) must heal the poisoned chat preview/date immediately.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Chats: []IngestChat{{
			Title:              "Zio #blackberry",
			ListOrder:          3,
			LastMessageAt:      "2026-12-17T11:34:00Z",
			LastMessagePreview: "A prima vista!",
		}},
	})
	if err != nil {
		t.Fatalf("authoritative sidebar ingest: %v", err)
	}
	chatRec, err := app.FindFirstRecordByFilter("chats", "title = 'Zio #blackberry'")
	if err != nil || chatRec == nil {
		t.Fatalf("find chat: %v", err)
	}
	if chatRec.GetString("last_message_preview") != "A prima vista!" || chatRec.GetString("last_message_at") != "2026-12-17T11:34:00Z" {
		t.Fatalf("sidebar did not heal poisoned chat summary: at=%q preview=%q", chatRec.GetString("last_message_at"), chatRec.GetString("last_message_preview"))
	}

	// 3. Re-ingesting the audio with its true Oct 30 date heals the poisoned record in place without duplicates.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Messages: []IngestMessage{{
			ChatJID:       "393401234567@c.us",
			ChatTitle:     "Zio #blackberry",
			ChatType:      "dm",
			MediaType:     "audio",
			SentAt:        "2026-10-30T20:26:00Z",
			SentPrecision: "minute",
			IsFromMe:      true,
		}},
	})
	if err != nil {
		t.Fatalf("heal audio: %v", err)
	}
	msgs, err := app.FindRecordsByFilter("messages", "chat_id = {:cid}", "", 10, 0, dbx.Params{"cid": chatRec.Id})
	if err != nil {
		t.Fatalf("list messages: %v", err)
	}
	if len(msgs) != 1 {
		t.Fatalf("expected 1 healed audio message (no duplicate), got %d", len(msgs))
	}
	if msgs[0].GetString("sent_at") != "2026-10-30T20:26:00Z" {
		t.Fatalf("expected healed sent_at 2026-10-30T20:26:00Z, got %q", msgs[0].GetString("sent_at"))
	}
}

func TestChatMembersIngestAndMerge(t *testing.T) {
	app := newTestApp(t)
	tinyWebp := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="

	// Seed a 1:1 DM with Aemal Sayer + a group chat + messages + scraped drawer members.
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Chats: []IngestChat{
			{
				JID:      "491751112233@c.us",
				ChatType: "dm",
				Title:    "Aemal Sayer",
			},
			{
				JID:              "120363012345678@g.us",
				ChatType:         "group",
				Title:            "Full Day with Aemal at NLND",
				ParticipantNames: "~ Adeel, ~ Aemal Sayer, +49 175 2246038, You",
			},
		},
		Messages: []IngestMessage{
			{
				ChatJID:    "120363012345678@g.us",
				ChatTitle:  "Full Day with Aemal at NLND",
				ChatType:   "group",
				SenderJID:  "491751112233@c.us",
				SenderName: "Aemal Sayer",
				Body:       "Welcome everyone!",
				SentAt:     "2026-12-16T09:58:00Z",
			},
		},
		Members: []IngestChatMember{
			{
				ChatJID:     "120363012345678@g.us",
				ChatTitle:   "Full Day with Aemal at NLND",
				DisplayName: "Aemal Sayer",
				PushName:    "~ Aemal Sayer",
				Phone:       "+49 175 1112233",
				Role:        "Group admin",
				About:       "Building AI communities",
				AvatarData:  tinyWebp,
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch members: %v", err)
	}

	grp, err := app.FindFirstRecordByFilter("chats", "jid = '120363012345678@g.us'")
	if err != nil || grp == nil {
		t.Fatalf("find group: %v", err)
	}
	resAny, err := DispatchRead(app, "chat.members", map[string]any{"id": grp.Id})
	if err != nil {
		t.Fatalf("chat.members: %v", err)
	}
	res := resAny.(map[string]any)
	if res["total_members"].(int) != 4 {
		t.Fatalf("expected 4 merged members, got %v", res["total_members"])
	}
	if res["admin_count"].(int) != 1 || res["active_speakers_count"].(int) != 1 || res["dm_linked_count"].(int) != 1 {
		t.Fatalf("unexpected member summary counts: %+v", res)
	}
	members := res["members"].([]*mergedMember)
	if members[0].DisplayName != "Aemal Sayer" || members[0].Role != "admin" || members[0].AvatarData != tinyWebp || members[0].DMChatID == "" || members[0].MessagesInChat != 1 {
		t.Fatalf("expected Aemal Sayer first with admin+avatar+DM+1 msg, got %+v", members[0])
	}
}

func TestRefreshBacklogQueueAndComplete(t *testing.T) {
	app := newTestApp(t)
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Chats: []IngestChat{{
			JID:      "393401234567@c.us",
			ChatType: "dm",
			Title:    "Ada Montemagno",
		}},
	})
	if err != nil {
		t.Fatalf("seed chat: %v", err)
	}
	ch, err := app.FindFirstRecordByFilter("chats", "jid = '393401234567@c.us'")
	if err != nil || ch == nil {
		t.Fatalf("find chat: %v", err)
	}

	resAny, err := DispatchWrite(app, "refresh.queue", map[string]any{
		"resource_type": "chat",
		"resource_id":   ch.Id,
	})
	if err != nil {
		t.Fatalf("refresh.queue: %v", err)
	}
	res := resAny.(RefreshQueueResult)
	if res.WhatsAppURL != "https://web.whatsapp.com/send?phone=393401234567" {
		t.Fatalf("unexpected whatsapp_url: %q", res.WhatsAppURL)
	}
	if res.Job.TitleHash != TitleHash("Ada Montemagno") {
		t.Fatalf("unexpected title_hash: %q", res.Job.TitleHash)
	}

	// Exposed strictly PII-free on enrichment queue.
	q, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds(""), 25)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue: %v", err)
	}
	if len(q.PendingRefreshes) != 1 || q.PendingRefreshes[0].ID != res.Job.ID {
		t.Fatalf("expected 1 pending refresh, got %+v", q.PendingRefreshes)
	}

	// Completing via IngestBatch removes it from backlog.
	_, err = IngestBatch(app, IngestBatchRequest{
		Source:             "whatsapp_dom",
		RefreshCompletedID: res.Job.ID,
	})
	if err != nil {
		t.Fatalf("complete refresh batch: %v", err)
	}
	if got := ListPendingRefreshHints(app); len(got) != 0 {
		t.Fatalf("expected empty refresh backlog after completion, got %+v", got)
	}
}
