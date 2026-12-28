package echoruntime

import (
	"fmt"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

func newMigratedTestApp(t *testing.T) core.App {
	t.Helper()
	dir := t.TempDir()
	app := core.NewBaseApp(core.BaseAppConfig{DataDir: dir})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap test app: %v", err)
	}
	if err := app.RunAppMigrations(); err != nil {
		t.Fatalf("run app migrations: %v", err)
	}
	t.Cleanup(func() {
		_ = app.ResetBootstrapState()
	})
	return app
}

func TestMirrorTextFieldLimits(t *testing.T) {
	app := newMigratedTestApp(t)

	violations, err := mirror.CheckTextFieldLimits(app, mirror.TextFieldLintOptions{})
	if err != nil {
		t.Fatalf("CheckTextFieldLimits failed: %v", err)
	}
	if len(violations) > 0 {
		t.Fatalf("mirror.CheckTextFieldLimits reported violations:\n- %s", strings.Join(violations, "\n- "))
	}
}

func TestMirrorMemoryBudget(t *testing.T) {
	app := newMigratedTestApp(t)

	// Tiny valid base64 PNG avatar + synthetic media thumbnail to simulate realistic ingest payloads.
	sampleAvatar := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="

	rep, err := mirror.CheckMemoryBudget(140<<20, 120<<20, func() error {
		const numChats = 12
		const msgsPerChat = 25
		chats := make([]IngestChat, 0, numChats)
		msgs := make([]IngestMessage, 0, numChats*msgsPerChat)
		for c := 0; c < numChats; c++ {
			jid := fmt.Sprintf("39340000%04d@c.us", c)
			title := fmt.Sprintf("Synthetic Contact %02d", c)
			chats = append(chats, IngestChat{
				ChatKey:            "jid:" + jid,
				JID:                jid,
				ChatType:           "dm",
				Title:              title,
				AvatarData:         sampleAvatar,
				ListOrder:          c + 1,
				LastMessageAt:      "2026-12-27T12:00:00Z",
				LastMessagePreview: "Latest synthetic preview",
			})
			for m := 0; m < msgsPerChat; m++ {
				msgs = append(msgs, IngestMessage{
					ChatKey:        "jid:" + jid,
					ChatJID:        jid,
					ChatTitle:      title,
					MessageUID:     fmt.Sprintf("false_%s_MSG_%03d", jid, m),
					SenderName:     title,
					Body:           fmt.Sprintf("Synthetic message #%d in chat %d with enough text to test memory.", m, c),
					MediaThumbData: sampleAvatar,
					SentAt:         fmt.Sprintf("2026-12-27T11:%02d:00Z", m%60),
					SentPrecision:  "minute",
				})
			}
		}
		_, err := IngestBatch(app, IngestBatchRequest{
			Source:   "extension",
			Surface:  "active_chat",
			Chats:    chats,
			Messages: msgs,
		})
		return err
	})
	if err != nil {
		t.Fatalf("CheckMemoryBudget exceeded budget (report=%+v): %v", rep, err)
	}
}

func TestChatKeyAndJIDNonSplitting(t *testing.T) {
	app := newMigratedTestApp(t)

	// 1. First sync via sidebar using only chat_key + title (no JID yet).
	res1, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "sidebar",
		Chats: []IngestChat{
			{
				ChatKey:            "title:project-alpha",
				ChatType:           "group",
				Title:              "Project Alpha",
				ListOrder:          1,
				LastMessageAt:      "2026-12-27T10:00:00Z",
				LastMessagePreview: "Kickoff notes",
			},
		},
		Messages: []IngestMessage{
			{
				ChatKey:    "title:project-alpha",
				ChatTitle:  "Project Alpha",
				ChatType:   "group",
				SenderName: "Ada Lovelace",
				Body:       "Kickoff notes",
				SentAt:     "2026-12-27T10:00:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("batch 1 (chat_key only) failed: %v", err)
	}
	if res1.ChatsUpserted != 1 || res1.MessagesUpserted != 1 {
		t.Fatalf("unexpected batch 1 counts: %+v", res1)
	}

	// 2. Later sync via active chat DOM providing both JID and title (plus jid: chat_key).
	res2, err := IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "active_chat",
		Chats: []IngestChat{
			{
				ChatKey:  "jid:120363042000000001@g.us",
				JID:      "120363042000000001@g.us",
				ChatType: "group",
				Title:    "Project Alpha",
			},
		},
		Messages: []IngestMessage{
			{
				ChatKey:    "jid:120363042000000001@g.us",
				ChatJID:    "120363042000000001@g.us",
				ChatTitle:  "Project Alpha",
				ChatType:   "group",
				MessageUID: "false_120363042000000001@g.us_M2",
				SenderName: "Grace Hopper",
				Body:       "Follow-up with real JID",
				SentAt:     "2026-12-27T10:05:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("batch 2 (with jid) failed: %v", err)
	}
	if res2.MessagesUpserted != 1 {
		t.Fatalf("unexpected batch 2 counts: %+v", res2)
	}

	// 3. Subsequent sidebar sync again using only original title: chat_key (no JID).
	_, err = IngestBatch(app, IngestBatchRequest{
		Source:  "extension",
		Surface: "sidebar",
		Chats: []IngestChat{
			{
				ChatKey:            "title:project-alpha",
				ChatType:           "group",
				Title:              "Project Alpha",
				ListOrder:          1,
				LastMessageAt:      "2026-12-27T10:10:00Z",
				LastMessagePreview: "Third update",
			},
		},
		Messages: []IngestMessage{
			{
				ChatKey:    "title:project-alpha",
				ChatTitle:  "Project Alpha",
				ChatType:   "group",
				SenderName: "Ada Lovelace",
				Body:       "Third update",
				SentAt:     "2026-12-27T10:10:00Z",
			},
		},
	})
	if err != nil {
		t.Fatalf("batch 3 (original chat_key) failed: %v", err)
	}

	// Assert strictly 1 chat exists, upgraded with JID, holding all 3 messages.
	chats, err := app.FindAllRecords("chats")
	if err != nil {
		t.Fatalf("FindAllRecords chats: %v", err)
	}
	if len(chats) != 1 {
		t.Fatalf("chat split into %d records; expected 1", len(chats))
	}
	ch := chats[0]
	if ch.GetString("jid") != "120363042000000001@g.us" {
		t.Fatalf("expected chat jid upgraded, got %q", ch.GetString("jid"))
	}
	if ch.GetString("chat_key") != "jid:120363042000000001@g.us" {
		t.Fatalf("expected chat_key upgraded to jid:, got %q", ch.GetString("chat_key"))
	}
	if ch.GetInt("message_count") != 3 {
		t.Fatalf("expected 3 messages on merged chat, got %d", ch.GetInt("message_count"))
	}

	msgs, err := app.FindAllRecords("messages")
	if err != nil {
		t.Fatalf("FindAllRecords messages: %v", err)
	}
	if len(msgs) != 3 {
		t.Fatalf("expected 3 total messages, got %d", len(msgs))
	}
	for _, m := range msgs {
		if m.GetString("chat_id") != ch.Id {
			t.Fatalf("message %s linked to wrong chat_id %s (want %s)", m.Id, m.GetString("chat_id"), ch.Id)
		}
	}
}
