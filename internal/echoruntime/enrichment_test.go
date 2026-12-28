package echoruntime

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEnrichmentQueuePrioritizationAndPIISafety(t *testing.T) {
	app := newTestApp(t)

	// Seed 4 chats representing all enrichment states:
	// 1) "Ada Lovelace" — sidebar only (0 messages) -> chats + contacts
	// 2) "Grace Hopper" — 2 messages, incomplete contact (no about) -> history + contacts
	// 3) "Founders Group" — 1 message, no description -> history + contacts
	// 4) "Complete Contact" — 35 messages, full contact (phone + about) -> complete (not queued!)
	completeMsgs := make([]IngestMessage, 0, 35)
	for i := 0; i < 35; i++ {
		completeMsgs = append(completeMsgs, IngestMessage{
			ChatJID:    "393401111111@c.us",
			ChatTitle:  "Complete Contact",
			ChatType:   "dm",
			MessageUID: fmt.Sprintf("false_393401111111@c.us_COMPLETE_%02d", i),
			SenderName: "Complete Contact",
			Body:       fmt.Sprintf("Private archive body #%d", i),
			SentAt:     "2026-12-27T10:00:00Z",
		})
	}

	archivedTrue := true
	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Contacts: []IngestContact{
			{
				JID:      "393401111111@c.us",
				Phone:    "+393401111111",
				FullName: "Complete Contact",
				About:    "Super secret bio text",
			},
		},
		Chats: []IngestChat{
			{Title: "Ada Lovelace", ChatType: "dm", LastMessagePreview: "Top secret sidebar preview"},
			{Title: "Archived Friend", ChatType: "dm", IsArchived: &archivedTrue, LastMessagePreview: "Hidden archived note"},
			{JID: "120363012345678@g.us", Title: "Founders Group", ChatType: "group"},
		},
		Messages: append(completeMsgs,
			IngestMessage{
				ChatJID:    "393402222222@c.us",
				ChatTitle:  "Grace Hopper",
				ChatType:   "dm",
				MessageUID: "false_393402222222@c.us_G1",
				SenderName: "Grace Hopper",
				Body:       "Confidential compiler note",
				SentAt:     "2026-12-27T11:00:00Z",
			},
			IngestMessage{
				ChatJID:    "120363012345678@g.us",
				ChatTitle:  "Founders Group",
				ChatType:   "group",
				MessageUID: "false_120363012345678@g.us_F1",
				SenderName: "Ada",
				Body:       "Group secret agenda",
				SentAt:     "2026-12-27T12:00:00Z",
			},
		),
	})
	if err != nil {
		t.Fatalf("seed IngestBatch failed: %v", err)
	}

	// Verify TitleHash determinism and normalization.
	if TitleHash("  Ada   Lovelace\u200e ") != TitleHash("ada lovelace") {
		t.Fatalf("TitleHash did not normalize whitespace/case/invisible chars")
	}

	// Directly test BuildEnrichmentQueue & DispatchRead("enrichment.queue").
	q, err := BuildEnrichmentQueue(app, ParseEnrichmentKinds(""), 25)
	if err != nil {
		t.Fatalf("BuildEnrichmentQueue failed: %v", err)
	}
	if q.Counts["chats"] != 1 {
		t.Fatalf("expected 1 active unopened chat, got %d (counts=%+v)", q.Counts["chats"], q.Counts)
	}
	if q.Counts["archived"] != 1 {
		t.Fatalf("expected 1 archived unopened chat, got %d (counts=%+v)", q.Counts["archived"], q.Counts)
	}
	if q.Counts["history"] != 2 {
		t.Fatalf("expected 2 shallow history chats, got %d (counts=%+v)", q.Counts["history"], q.Counts)
	}
	if q.Counts["contacts"] != 3 {
		t.Fatalf("expected 3 incomplete DM contacts, got %d (counts=%+v)", q.Counts["contacts"], q.Counts)
	}
	if q.Counts["groups"] != 1 {
		t.Fatalf("expected 1 incomplete group, got %d (counts=%+v)", q.Counts["groups"], q.Counts)
	}
	// Deduplicated by TitleHash across kinds: Ada (100), Archived Friend (90), Founders Group & Grace Hopper (80).
	if len(q.Items) != 4 {
		t.Fatalf("expected 4 deduplicated items, got %d: %+v", len(q.Items), q.Items)
	}
	if q.Items[0].Kind != EnrichmentKindChats || q.Items[0].TitleHash != TitleHash("Ada Lovelace") || q.Items[0].Priority != 100 {
		t.Fatalf("expected Ada Lovelace unopened chat first, got %+v", q.Items[0])
	}
	if q.Items[1].Kind != EnrichmentKindArchived || q.Items[1].TitleHash != TitleHash("Archived Friend") || q.Items[1].Priority != 90 {
		t.Fatalf("expected Archived Friend second with priority 90, got %+v", q.Items[1])
	}

	// Verify chat.list filtering by archived category.
	archList, err := DispatchRead(app, "chat.list", map[string]any{"chat_type": "archived"})
	if err != nil {
		t.Fatalf("chat.list archived failed: %v", err)
	}
	archMap := archList.(map[string]any)
	if archMap["count"] != 1 {
		t.Fatalf("expected 1 archived chat in chat.list, got %+v", archMap)
	}
	activeList, err := DispatchRead(app, "chat.list", map[string]any{"chat_type": "all", "archived": "active"})
	if err != nil {
		t.Fatalf("chat.list active failed: %v", err)
	}
	activeMap := activeList.(map[string]any)
	if activeMap["count"] != 4 {
		t.Fatalf("expected 4 active chats in chat.list, got %+v", activeMap)
	}

	// Verify strict PII non-leakage in serialized JSON.
	raw, err := json.Marshal(q)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	rawStr := string(raw)
	for _, forbidden := range []string{
		"Ada Lovelace",
		"Archived Friend",
		"Hidden archived note",
		"Grace Hopper",
		"Founders Group",
		"Complete Contact",
		"393401111111",
		"393402222222",
		"120363012345678",
		"Top secret",
		"Confidential",
		"Group secret",
		"Super secret bio",
	} {
		if strings.Contains(rawStr, forbidden) {
			t.Fatalf("enrichment queue leaked PII %q in response: %s", forbidden, rawStr)
		}
	}

	// Test filtered kinds via DispatchRead("enrichment.queue").
	out, err := DispatchRead(app, "enrichment.queue", map[string]any{
		"kinds": "contacts",
		"limit": 2,
	})
	if err != nil {
		t.Fatalf("DispatchRead enrichment.queue failed: %v", err)
	}
	filtered, ok := out.(*EnrichmentQueueResponse)
	if !ok {
		t.Fatalf("unexpected type %T", out)
	}
	if len(filtered.Items) != 2 {
		t.Fatalf("expected 2 filtered items, got %d", len(filtered.Items))
	}
	for _, item := range filtered.Items {
		if item.Kind != EnrichmentKindContacts {
			t.Fatalf("expected contacts kind only, got %+v", item)
		}
	}
}

func TestEnrichmentQueueIngestTokenAuth(t *testing.T) {
	app := newTestApp(t)
	meta, secret, err := CreateIngestToken(app, "Autopilot Token")
	if err != nil {
		t.Fatalf("CreateIngestToken failed: %v", err)
	}

	// Unauthenticated request rejected.
	if _, err := AuthenticateIngestToken(app, ""); err == nil {
		t.Fatalf("expected empty ingest token to fail")
	}
	// Active token accepted.
	if _, err := AuthenticateIngestToken(app, secret); err != nil {
		t.Fatalf("expected active ingest token to succeed, got %v", err)
	}
	// Revoked token rejected.
	if _, err := RevokeIngestToken(app, meta.ID); err != nil {
		t.Fatalf("RevokeIngestToken failed: %v", err)
	}
	if _, err := AuthenticateIngestToken(app, secret); err == nil {
		t.Fatalf("expected revoked ingest token to fail")
	}

	// Verify httptest request header helper still works cleanly.
	req := httptest.NewRequest(http.MethodGet, "/api/ingest/enrichment-queue?kinds=chats&limit=10", nil)
	req.Header.Set(IngestTokenHeader, secret)
	if _, err := AuthenticateIngestToken(app, req.Header.Get(IngestTokenHeader)); err == nil {
		t.Fatalf("expected revoked token in request header to fail")
	}
}

func TestChatVisualOrderAndAvatarValidation(t *testing.T) {
	app := newTestApp(t)
	validWebP := "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
	invalidSVG := "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+"

	if ValidateAvatarData(validWebP) == "" {
		t.Fatalf("expected valid WebP data URI to pass")
	}
	if ValidateAvatarData(invalidSVG) != "" {
		t.Fatalf("expected SVG data URI to be rejected")
	}

	_, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Chats: []IngestChat{
			{Title: "Third Row", ListOrder: 145, AvatarData: invalidSVG},
			{Title: "First Row", ListOrder: 1, AvatarData: validWebP},
			{Title: "Second Row", ListOrder: 73},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch failed: %v", err)
	}

	res, err := DispatchRead(app, "chat.list", map[string]any{"archived": "active"})
	if err != nil {
		t.Fatalf("chat.list failed: %v", err)
	}
	chats := res.(map[string]any)["chats"].([]map[string]any)
	if len(chats) != 3 {
		t.Fatalf("expected 3 chats, got %d", len(chats))
	}
	if chats[0]["title"] != "First Row" || chats[1]["title"] != "Second Row" || chats[2]["title"] != "Third Row" {
		t.Fatalf("expected exact WhatsApp visual order [First, Second, Third], got [%v, %v, %v]", chats[0]["title"], chats[1]["title"], chats[2]["title"])
	}
	if chats[0]["avatar_data"] != validWebP {
		t.Fatalf("expected First Row to retain validated avatar_data")
	}
	if chats[2]["avatar_data"] != "" {
		t.Fatalf("expected invalid SVG avatar_data to be stripped, got %q", chats[2]["avatar_data"])
	}

	// Verify >5000 char avatar_data and media_thumb_data persist cleanly (PocketBase default TextField max is 5000!).
	largeAvatar := "data:image/webp;base64," + strings.Repeat("AAAA", 2500) // ~10 KiB
	largeThumb := "data:image/webp;base64," + strings.Repeat("BBBB", 6000)  // ~24 KiB
	if _, err := IngestBatch(app, IngestBatchRequest{
		Source: "whatsapp_dom",
		Chats: []IngestChat{
			{Title: "Photo Chat", AvatarData: largeAvatar},
		},
		Messages: []IngestMessage{
			{
				ChatTitle:      "Photo Chat",
				MessageUID:     "true_393401112233@c.us_LARGEPHOTO",
				MediaType:      "photo",
				MediaThumbData: largeThumb,
				IsFromMe:       true,
				SentAt:         "2026-12-27T13:54:00Z",
				SentPrecision:  "minute",
			},
		},
	}); err != nil {
		t.Fatalf("IngestBatch with >5000 char avatar_data and media_thumb_data failed: %v", err)
	}
}
