package echoruntime

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestSearchGlobalFacetedAndOperators(t *testing.T) {
	app := newTestApp(t)
	now := time.Now().UTC()
	tsRecent := now.Add(-2 * time.Hour).Format(time.RFC3339)
	tsMedium := now.Add(-15 * 24 * time.Hour).Format(time.RFC3339)
	tsOld := now.Add(-400 * 24 * time.Hour).Format(time.RFC3339)

	boolPtr := func(v bool) *bool { return &v }

	_, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "active_chat",
		Contacts: []IngestContact{
			{
				JID:      "393401112233@c.us",
				FullName: "Ada Lovelace",
				PushName: "ada_l",
				Phone:    "+393401112233",
				About:    "Analytical engine architect in Zurich",
			},
			{
				JID:      "393409998877@c.us",
				FullName: "Grace Hopper",
				PushName: "grace",
				Phone:    "+393409998877",
				About:    "Compiler pioneer",
			},
		},
		Chats: []IngestChat{
			{
				JID:                "393401112233@c.us",
				ChatType:           "dm",
				Title:              "Ada Lovelace",
				LastMessageAt:      tsRecent,
				LastMessagePreview: "Let's finalize the Zurich flight itinerary",
				IsArchived:         boolPtr(false),
			},
			{
				JID:                "120363000111@g.us",
				ChatType:           "group",
				Title:              "Project Rocket",
				ParticipantNames:   "Ada Lovelace, Grace Hopper",
				Description:        "Rocket engine architecture and budget",
				LastMessageAt:      tsMedium,
				LastMessagePreview: "Budget spreadsheet uploaded",
				IsArchived:         boolPtr(true),
			},
		},
		Messages: []IngestMessage{
			{
				ChatJID:    "393401112233@c.us",
				ChatTitle:  "Ada Lovelace",
				MessageUID: "msg_zurich_1",
				SenderName: "Ada Lovelace",
				Body:       "Let's finalize the Zurich flight itinerary before Friday",
				SentAt:     tsRecent,
				IsFromMe:   false,
			},
			{
				ChatJID:    "393401112233@c.us",
				ChatTitle:  "Ada Lovelace",
				MessageUID: "msg_zurich_2",
				SenderName: "You",
				Body:       "Confirmed Zurich hotel reservation with photo receipt",
				MediaType:  "image",
				SentAt:     tsRecent,
				IsFromMe:   true,
			},
			{
				ChatJID:    "120363000111@g.us",
				ChatTitle:  "Project Rocket",
				MessageUID: "msg_rocket_old",
				SenderName: "Grace Hopper",
				Body:       "Legacy budget spreadsheet from last year",
				MediaType:  "document",
				SentAt:     tsOld,
				IsFromMe:   false,
			},
		},
	})
	if err != nil {
		t.Fatalf("IngestBatch seed failed: %v", err)
	}

	// Add private notes to one chat and one contact to test with_notes / has:note.
	chats, err := app.FindAllRecords("chats")
	if err != nil || len(chats) < 2 {
		t.Fatalf("expected 2 chats, got %d (err=%v)", len(chats), err)
	}
	for _, ch := range chats {
		if ch.GetString("title") == "Ada Lovelace" {
			ch.Set("notes", "VIP Zurich itinerary partner")
			if err := app.Save(ch); err != nil {
				t.Fatalf("save chat note: %v", err)
			}
		}
	}
	contacts, err := app.FindAllRecords("contacts")
	if err != nil || len(contacts) < 2 {
		t.Fatalf("expected 2 contacts, got %d (err=%v)", len(contacts), err)
	}
	for _, c := range contacts {
		if c.GetString("full_name") == "Ada Lovelace" {
			c.Set("notes", "Met in Zurich conference")
			if err := app.Save(c); err != nil {
				t.Fatalf("save contact note: %v", err)
			}
		}
	}

	// 1. Basic multi-entity search for "Zurich" matches messages, chat, and contact + populates facets.
	raw, err := DispatchRead(app, "search.global", map[string]any{
		"query": "Zurich",
	})
	if err != nil {
		t.Fatalf("search.global failed: %v", err)
	}
	res, ok := raw.(GlobalSearchResponse)
	if !ok {
		t.Fatalf("expected GlobalSearchResponse, got %T", raw)
	}
	if res.Total != 4 {
		t.Fatalf("expected 4 Zurich hits (2 messages + 1 chat + 1 contact), got %d (%+v)", res.Total, res.Hits)
	}
	if len(res.HighlightTerms) == 0 || res.HighlightTerms[0] != "zurich" {
		t.Fatalf("expected highlight term 'zurich', got %v", res.HighlightTerms)
	}
	if len(res.Facets.Types) != 3 {
		t.Fatalf("expected 3 type facet buckets, got %d", len(res.Facets.Types))
	}
	if res.Facets.Attributes.WithNotes != 2 {
		t.Fatalf("expected with_notes facet=2, got %d", res.Facets.Attributes.WithNotes)
	}
	if res.Facets.Attributes.WithMedia != 1 {
		t.Fatalf("expected with_media facet=1, got %d", res.Facets.Attributes.WithMedia)
	}
	if res.Facets.Attributes.FromMe != 1 {
		t.Fatalf("expected from_me facet=1, got %d", res.Facets.Attributes.FromMe)
	}

	// Verify required JSON fields on each entity type.
	rawBytes, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("marshal response: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(rawBytes, &decoded); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	seenTypes := map[string]bool{}
	for _, h := range res.Hits {
		seenTypes[h.Type] = true
		switch h.Type {
		case "message":
			if h.ID == "" || h.ChatID == "" || h.ChatTitle == "" || h.SenderName == "" || h.Snippet == "" || h.Timestamp == "" {
				t.Fatalf("message hit missing required fields: %+v", h)
			}
			if !strings.HasPrefix(h.EchoHref, "#/chats/") || !strings.Contains(h.EchoHref, "?msg=") {
				t.Fatalf("unexpected message echo_href: %q", h.EchoHref)
			}
		case "chat":
			if h.ID == "" || h.Title == "" || h.ChatType == "" || h.Snippet == "" || h.Timestamp == "" || !h.HasNote || h.MessageCount != 2 {
				t.Fatalf("chat hit missing required fields: %+v", h)
			}
		case "contact":
			if h.ID == "" || h.Title == "" || h.Subtitle == "" || h.Snippet == "" || h.Timestamp == "" || !h.HasNote {
				t.Fatalf("contact hit missing required fields: %+v", h)
			}
		}
	}
	if !seenTypes["message"] || !seenTypes["chat"] || !seenTypes["contact"] {
		t.Fatalf("expected all 3 entity types in Zurich hits, got %v", seenTypes)
	}

	// 2. Exact phrase + exclusion ("flight itinerary" -hotel)
	raw2, err := DispatchRead(app, "search.global", map[string]any{
		"query": `"flight itinerary" -hotel`,
	})
	if err != nil {
		t.Fatalf("phrase/exclude search failed: %v", err)
	}
	res2 := raw2.(GlobalSearchResponse)
	if res2.Total != 2 { // 1 message + 1 chat preview
		t.Fatalf("expected 2 hits for exact phrase -hotel, got %d", res2.Total)
	}

	// 3. Operators: type:message + has:media + is:mine
	raw3, err := DispatchRead(app, "search.global", map[string]any{
		"query": "type:message has:media is:mine Zurich",
	})
	if err != nil {
		t.Fatalf("operator search failed: %v", err)
	}
	res3 := raw3.(GlobalSearchResponse)
	if res3.Total != 1 || res3.Hits[0].Type != "message" || !res3.Hits[0].HasMedia || !res3.Hits[0].IsFromMe {
		t.Fatalf("expected 1 media/mine message hit, got %+v", res3.Hits)
	}

	// 4. Operator: from:Grace + chat:Rocket + is:archived
	raw4, err := DispatchRead(app, "search.global", map[string]any{
		"query": "from:Grace chat:Rocket is:archived",
	})
	if err != nil {
		t.Fatalf("from/chat/archived search failed: %v", err)
	}
	res4 := raw4.(GlobalSearchResponse)
	if res4.Total != 2 { // 1 archived chat + 1 message in archived chat
		t.Fatalf("expected 2 hits for from:Grace chat:Rocket is:archived, got %d (%+v)", res4.Total, res4.Hits)
	}

	// 5. Date window filter (30d excludes 400d-old message)
	raw5, err := DispatchRead(app, "search.global", map[string]any{
		"query": "budget",
		"date":  "30d",
	})
	if err != nil {
		t.Fatalf("date filter search failed: %v", err)
	}
	res5 := raw5.(GlobalSearchResponse)
	if res5.Total != 1 || res5.Hits[0].Type != "chat" {
		t.Fatalf("expected only recent Project Rocket chat within 30d, got %+v", res5.Hits)
	}

	// 6. Type param filter preserves other type facet counts!
	raw6, err := DispatchRead(app, "search.global", map[string]any{
		"query": "Zurich",
		"types": []string{"contact"},
	})
	if err != nil {
		t.Fatalf("type param search failed: %v", err)
	}
	res6 := raw6.(GlobalSearchResponse)
	if res6.Total != 1 || res6.Hits[0].Type != "contact" {
		t.Fatalf("expected 1 contact hit, got %+v", res6.Hits)
	}
	if res6.Facets.Types[0].Count != 2 || res6.Facets.Types[1].Count != 1 || res6.Facets.Types[2].Count != 1 {
		t.Fatalf("expected preserved facet counts [2,1,1], got %+v", res6.Facets.Types)
	}

	// 7. Pagination (limit + offset + has_more)
	raw7, err := DispatchRead(app, "search.global", map[string]any{
		"query":  "Zurich",
		"limit":  2,
		"offset": 0,
		"sort":   "newest",
	})
	if err != nil {
		t.Fatalf("paginated search failed: %v", err)
	}
	res7 := raw7.(GlobalSearchResponse)
	if len(res7.Hits) != 2 || !res7.HasMore || res7.Total != 4 {
		t.Fatalf("expected page 1 len=2 has_more=true total=4, got len=%d has_more=%v total=%d", len(res7.Hits), res7.HasMore, res7.Total)
	}
	raw7b, err := DispatchRead(app, "search.global", map[string]any{
		"query":  "Zurich",
		"limit":  2,
		"offset": 2,
		"sort":   "newest",
	})
	if err != nil {
		t.Fatalf("paginated search page 2 failed: %v", err)
	}
	res7b := raw7b.(GlobalSearchResponse)
	if len(res7b.Hits) != 2 || res7b.HasMore {
		t.Fatalf("expected page 2 len=2 has_more=false, got len=%d has_more=%v", len(res7b.Hits), res7b.HasMore)
	}
}

func TestOpChatGetPagination(t *testing.T) {
	app := newTestApp(t)
	base := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	msgs := make([]IngestMessage, 0, 5)
	for i := 0; i < 5; i++ {
		msgs = append(msgs, IngestMessage{
			ChatJID:    "393405556677@c.us",
			ChatTitle:  "Paging Chat",
			MessageUID: "pg_" + string(rune('a'+i)),
			SenderName: "Paging Chat",
			Body:       "Message #" + string(rune('1'+i)),
			SentAt:     base.Add(time.Duration(i) * time.Minute).Format(time.RFC3339),
		})
	}
	if _, err := IngestBatch(app, IngestBatchRequest{Source: "extension", Messages: msgs}); err != nil {
		t.Fatalf("seed paging chat: %v", err)
	}
	chats, err := app.FindAllRecords("chats")
	if err != nil || len(chats) != 1 {
		t.Fatalf("expected 1 chat, got %d", len(chats))
	}
	chatID := chats[0].Id

	// Page 1: newest 2 messages (Message #4, Message #5 chronologically ascending).
	p1Raw, err := DispatchRead(app, "chat.get", map[string]any{"id": chatID, "limit": 2, "offset": 0})
	if err != nil {
		t.Fatalf("chat.get page 1: %v", err)
	}
	p1 := p1Raw.(map[string]any)
	if p1["has_more"] != true || p1["next_offset"] != 2 || p1["total_messages"] != 5 {
		t.Fatalf("unexpected page 1 metadata: %+v", p1)
	}
	p1Msgs := p1["messages"].([]map[string]any)
	if len(p1Msgs) != 2 || p1Msgs[0]["body"] != "Message #4" || p1Msgs[1]["body"] != "Message #5" {
		t.Fatalf("expected chronological [Message #4, Message #5], got %+v", p1Msgs)
	}

	// Page 2: next older 2 messages (Message #2, Message #3).
	p2Raw, err := DispatchRead(app, "chat.get", map[string]any{"id": chatID, "limit": 2, "offset": 2})
	if err != nil {
		t.Fatalf("chat.get page 2: %v", err)
	}
	p2 := p2Raw.(map[string]any)
	if p2["has_more"] != true || p2["next_offset"] != 4 {
		t.Fatalf("unexpected page 2 metadata: %+v", p2)
	}
	p2Msgs := p2["messages"].([]map[string]any)
	if len(p2Msgs) != 2 || p2Msgs[0]["body"] != "Message #2" || p2Msgs[1]["body"] != "Message #3" {
		t.Fatalf("expected chronological [Message #2, Message #3], got %+v", p2Msgs)
	}

	// Page 3: oldest 1 message (Message #1), has_more = false.
	p3Raw, err := DispatchRead(app, "chat.get", map[string]any{"id": chatID, "limit": 2, "offset": 4})
	if err != nil {
		t.Fatalf("chat.get page 3: %v", err)
	}
	p3 := p3Raw.(map[string]any)
	if p3["has_more"] != false || p3["next_offset"] != 5 {
		t.Fatalf("unexpected page 3 metadata: %+v", p3)
	}
	p3Msgs := p3["messages"].([]map[string]any)
	if len(p3Msgs) != 1 || p3Msgs[0]["body"] != "Message #1" {
		t.Fatalf("expected [Message #1], got %+v", p3Msgs)
	}
}
