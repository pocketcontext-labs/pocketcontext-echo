package echoruntime

import (
	"errors"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1810900000EchoSchema, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900000_echo_schema.js")
	core.AppMigrations.Register(migrate1810900100EchoChatArchived, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900100_echo_chat_archived.js")
	core.AppMigrations.Register(migrate1810900200EchoAvatarsAndOrder, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900200_echo_avatars_and_order.js")
	core.AppMigrations.Register(migrate1810900300EchoMediaThumbs, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900300_echo_media_thumbs.js")
	core.AppMigrations.Register(migrate1810900400EchoTextFieldLimits, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900400_echo_text_field_limits.js")
	core.AppMigrations.Register(migrate1810900500EchoChatMembers, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900500_echo_chat_members.js")
	core.AppMigrations.Register(migrate1810900600EchoHealLegacyDuplicates, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900600_echo_heal_legacy_duplicates.js")
	core.AppMigrations.Register(migrate1810900700EchoCleanCallSVGLabels, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900700_echo_clean_call_svg_labels.js")
	core.AppMigrations.Register(migrate1810900800EchoNormalizeExtensionSource, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900800_echo_normalize_extension_source.js")
	core.AppMigrations.Register(migrate1810900900EchoMirrorTextFieldLimits, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900900_echo_mirror_textfield_limits.js")
}

// migrate1810900900EchoMirrorTextFieldLimits ensures every large text, JSON,
// and inline media column declares an explicit TextField.Max above PocketBase's
// implicit 5000-character default (verified by mirror.CheckTextFieldLimits).
func migrate1810900900EchoMirrorTextFieldLimits(app core.App) error {
	setTextMax := func(colName string, limits map[string]int) error {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil || col == nil {
			return err
		}
		changed := false
		for fieldName, maxLen := range limits {
			if tf, ok := col.Fields.GetByName(fieldName).(*core.TextField); ok && tf != nil {
				if tf.Max < maxLen {
					tf.Max = maxLen
					changed = true
				}
			}
		}
		if !changed {
			return nil
		}
		return app.Save(col)
	}

	if err := setTextMax("contacts", map[string]int{
		"about":       16384,
		"avatar_data": 65536,
		"notes":       16384,
	}); err != nil {
		return err
	}
	if err := setTextMax("chats", map[string]int{
		"description": 16384,
		"avatar_data": 65536,
		"notes":       16384,
	}); err != nil {
		return err
	}
	if err := setTextMax("messages", map[string]int{
		"body":             32768,
		"quoted_body":      16384,
		"media_thumb_data": 131072,
	}); err != nil {
		return err
	}
	if err := setTextMax("chat_members", map[string]int{
		"about":       16384,
		"avatar_data": 65536,
	}); err != nil {
		return err
	}
	if err := setTextMax("echo_settings", map[string]int{
		"value_json": 65536,
	}); err != nil {
		return err
	}
	return nil
}

// migrate1810900800EchoNormalizeExtensionSource aligns legacy "whatsapp_dom"
// source labels to "extension" across ingest_runs and messages (matching Pulse & Wire).
func migrate1810900800EchoNormalizeExtensionSource(app core.App) error {
	_, _ = app.DB().NewQuery("UPDATE ingest_runs SET source = 'extension' WHERE source = 'whatsapp_dom'").Execute()
	_, _ = app.DB().NewQuery("UPDATE messages SET source = 'extension' WHERE source = 'whatsapp_dom'").Execute()
	return nil
}

// migrate1810900700EchoCleanCallSVGLabels strips accidentally captured SVG <title>
// tokens ("tail-out", "wds-ic-...") from call message bodies and chat previews.
func migrate1810900700EchoCleanCallSVGLabels(app core.App) error {
	stripSVGParts := func(raw string) string {
		parts := strings.Split(raw, " · ")
		kept := make([]string, 0, len(parts))
		for _, p := range parts {
			t := strings.TrimSpace(p)
			low := strings.ToLower(t)
			if t == "" ||
				strings.HasPrefix(low, "tail-in") ||
				strings.HasPrefix(low, "tail-out") ||
				strings.HasPrefix(low, "wds-ic-") ||
				strings.HasPrefix(low, "ic-") ||
				strings.HasPrefix(low, "msg-") ||
				strings.HasPrefix(low, "status-") {
				continue
			}
			kept = append(kept, t)
		}
		return strings.Join(kept, " · ")
	}

	if msgs, err := app.FindRecordsByFilter("messages", "media_type = 'call' || body ~ 'wds-ic-' || body ~ 'tail-out'", "", 500, 0); err == nil {
		for _, m := range msgs {
			oldBody := m.GetString("body")
			newBody := stripSVGParts(oldBody)
			if newBody != "" && newBody != oldBody {
				m.Set("body", newBody)
				_ = app.Save(m)
			}
		}
	}
	if chats, err := app.FindRecordsByFilter("chats", "last_message_preview ~ 'wds-ic-' || last_message_preview ~ 'tail-out'", "", 200, 0); err == nil {
		for _, ch := range chats {
			oldPrev := ch.GetString("last_message_preview")
			newPrev := stripSVGParts(oldPrev)
			if newPrev != "" && newPrev != oldPrev {
				ch.Set("last_message_preview", newPrev)
				_ = app.Save(ch)
			}
		}
	}
	return nil
}

// migrate1810900600EchoHealLegacyDuplicates removes duplicate messages created by
// earlier pre-fix extension builds (exact 1-hour UTC/local timezone-shifted text duplicates
// and same-minute identical media duplicates), then refreshes chat message_count.
func migrate1810900600EchoHealLegacyDuplicates(app core.App) error {
	chats, err := app.FindRecordsByFilter("chats", "", "", 5000, 0)
	if err != nil {
		return nil
	}
	scoreRecord := func(r *core.Record) int {
		s := 0
		if r.GetString("message_uid") != "" {
			s += 4
		}
		if r.GetString("media_thumb_data") != "" {
			s += 4
		}
		if r.GetString("sent_precision") == "second" || r.GetString("sent_precision") == "minute" {
			s += 2
		}
		if r.GetBool("is_from_me") {
			s += 1
		}
		return s
	}

	for _, ch := range chats {
		msgs, err := app.FindRecordsByFilter("messages", "chat_id = {:cid}", "sent_at,created", 2000, 0, dbx.Params{"cid": ch.Id})
		if err != nil || len(msgs) < 2 {
			continue
		}
		deleted := map[string]bool{}
		for i := 0; i < len(msgs); i++ {
			if deleted[msgs[i].Id] {
				continue
			}
			a := msgs[i]
			aBody := normalizeWhitespace(a.GetString("body"))
			aMedia := a.GetString("media_type")
			aTime, aErr := time.Parse(time.RFC3339, a.GetString("sent_at"))
			if aErr != nil {
				continue
			}
			for j := i + 1; j < len(msgs); j++ {
				if deleted[msgs[j].Id] {
					continue
				}
				b := msgs[j]
				bBody := normalizeWhitespace(b.GetString("body"))
				bMedia := b.GetString("media_type")
				if aBody != bBody || aMedia != bMedia {
					continue
				}
				bTime, bErr := time.Parse(time.RFC3339, b.GetString("sent_at"))
				if bErr != nil {
					continue
				}
				diff := bTime.Sub(aTime)
				if diff < 0 {
					diff = -diff
				}
				isSameMinuteDup := MinuteBucket(a.GetString("sent_at")) == MinuteBucket(b.GetString("sent_at")) &&
					(a.GetString("message_uid") == "" || b.GetString("message_uid") == "" || a.GetString("message_uid") == b.GetString("message_uid"))
				// Exact 1-hour CET/UTC timezone-shift duplicate on identical multi-char text messages
				isOneHourTzDup := len(aBody) >= 12 && diff == time.Hour && a.GetBool("is_from_me") == b.GetBool("is_from_me")

				if !isSameMinuteDup && !isOneHourTzDup {
					continue
				}
				// For 1-hour TZ dup, prefer the earlier UTC (local->UTC subtracted 1h for CET) or higher-scored record.
				var drop *core.Record
				if isOneHourTzDup {
					if aTime.Before(bTime) {
						drop = b
					} else {
						drop = a
					}
				} else if scoreRecord(a) >= scoreRecord(b) {
					drop = b
				} else {
					drop = a
				}
				if err := app.Delete(drop); err == nil {
					deleted[drop.Id] = true
					if drop.Id == a.Id {
						break
					}
				}
			}
		}
		if len(deleted) > 0 {
			var count int
			if err := app.DB().NewQuery("SELECT count(*) FROM messages WHERE chat_id = {:cid}").Bind(dbx.Params{"cid": ch.Id}).Row(&count); err == nil {
				ch.Set("message_count", count)
				_ = app.Save(ch)
			}
		}
	}
	return nil
}

func migrate1810900500EchoChatMembers(app core.App) error {
	return ensureChatMembersCollection(app)
}

func migrate1810900400EchoTextFieldLimits(app core.App) error {
	setTextMax := func(colName string, limits map[string]int) error {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil || col == nil {
			return err
		}
		changed := false
		for fieldName, maxLen := range limits {
			if tf, ok := col.Fields.GetByName(fieldName).(*core.TextField); ok && tf != nil {
				if tf.Max < maxLen {
					tf.Max = maxLen
					changed = true
				}
			}
		}
		if !changed {
			return nil
		}
		return app.Save(col)
	}

	if err := setTextMax("contacts", map[string]int{
		"avatar_data": 65536,
		"notes":       16384,
	}); err != nil {
		return err
	}
	if err := setTextMax("chats", map[string]int{
		"avatar_data": 65536,
		"notes":       16384,
	}); err != nil {
		return err
	}
	if err := setTextMax("messages", map[string]int{
		"body":             32768,
		"media_thumb_data": 131072,
	}); err != nil {
		return err
	}
	return nil
}

func migrate1810900300EchoMediaThumbs(app core.App) error {
	if msgs, err := app.FindCollectionByNameOrId("messages"); err == nil && msgs != nil {
		if msgs.Fields.GetByName("media_thumb_data") == nil {
			msgs.Fields.Add(&core.TextField{Name: "media_thumb_data"})
			return app.Save(msgs)
		}
	}
	return nil
}

func migrate1810900200EchoAvatarsAndOrder(app core.App) error {
	if chats, err := app.FindCollectionByNameOrId("chats"); err == nil && chats != nil {
		changed := false
		if chats.Fields.GetByName("avatar_data") == nil {
			chats.Fields.Add(&core.TextField{Name: "avatar_data"})
			changed = true
		}
		if chats.Fields.GetByName("list_order") == nil {
			chats.Fields.Add(&core.NumberField{Name: "list_order", OnlyInt: true})
			changed = true
		}
		if chats.GetIndex("idx_chats_list_order") == "" {
			chats.AddIndex("idx_chats_list_order", false, "list_order", "")
			changed = true
		}
		if changed {
			if err := app.Save(chats); err != nil {
				return err
			}
		}
	}
	if contacts, err := app.FindCollectionByNameOrId("contacts"); err == nil && contacts != nil {
		if contacts.Fields.GetByName("avatar_data") == nil {
			contacts.Fields.Add(&core.TextField{Name: "avatar_data"})
			if err := app.Save(contacts); err != nil {
				return err
			}
		}
	}
	return nil
}

func migrate1810900100EchoChatArchived(app core.App) error {
	col, err := app.FindCollectionByNameOrId("chats")
	if err != nil || col == nil {
		return err
	}
	changed := false
	if col.Fields.GetByName("is_archived") == nil {
		col.Fields.Add(&core.BoolField{Name: "is_archived"})
		changed = true
	}
	if col.GetIndex("idx_chats_is_archived") == "" {
		col.AddIndex("idx_chats_is_archived", false, "is_archived", "")
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(col)
}

func migrate1810900000EchoSchema(app core.App) error {
	if err := ensureContactsCollection(app); err != nil {
		return err
	}
	if err := ensureChatsCollection(app); err != nil {
		return err
	}
	if err := ensureMessagesCollection(app); err != nil {
		return err
	}
	if err := ensureChatMembersCollection(app); err != nil {
		return err
	}
	if err := ensureIngestRunsCollection(app); err != nil {
		return err
	}
	if err := ensureIngestTokensCollection(app); err != nil {
		return err
	}
	if err := ensureEchoSettingsCollection(app); err != nil {
		return err
	}
	return nil
}

func ensureBaseCollection(app core.App, name string) (*core.Collection, bool, error) {
	col, err := app.FindCollectionByNameOrId(name)
	if err == nil && col != nil {
		return col, false, nil
	}
	return core.NewBaseCollection(name), true, nil
}

func lockRules(col *core.Collection) {
	col.ListRule = nil
	col.ViewRule = nil
	col.CreateRule = nil
	col.UpdateRule = nil
	col.DeleteRule = nil
}

func ensureContactsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "contacts")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "jid"},
		&core.TextField{Name: "phone"},
		&core.TextField{Name: "full_name"},
		&core.TextField{Name: "push_name"},
		&core.TextField{Name: "about"},
		&core.TextField{Name: "avatar_data", Max: 65536},
		&core.TextField{Name: "notes", Max: 16384},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_contacts_natural_key", true, "natural_key", "")
	col.AddIndex("idx_contacts_jid", false, "jid", "")
	col.AddIndex("idx_contacts_phone", false, "phone", "")
	col.AddIndex("idx_contacts_last_seen_at", false, "last_seen_at", "")
	return app.Save(col)
}

func ensureChatsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "chats")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "chat_key"},
		&core.TextField{Name: "jid"},
		&core.TextField{Name: "chat_type"},
		&core.BoolField{Name: "is_archived"},
		&core.NumberField{Name: "list_order", OnlyInt: true},
		&core.TextField{Name: "avatar_data", Max: 65536},
		&core.TextField{Name: "title"},
		&core.TextField{Name: "participant_names"},
		&core.TextField{Name: "description"},
		&core.TextField{Name: "last_message_at"},
		&core.TextField{Name: "last_message_preview"},
		&core.NumberField{Name: "message_count", OnlyInt: true},
		&core.TextField{Name: "notes", Max: 16384},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_chats_natural_key", true, "natural_key", "")
	col.AddIndex("idx_chats_chat_key", false, "chat_key", "")
	col.AddIndex("idx_chats_jid", false, "jid", "")
	col.AddIndex("idx_chats_chat_type", false, "chat_type", "")
	col.AddIndex("idx_chats_is_archived", false, "is_archived", "")
	col.AddIndex("idx_chats_list_order", false, "list_order", "")
	col.AddIndex("idx_chats_last_message_at", false, "last_message_at", "")
	return app.Save(col)
}

func ensureMessagesCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "messages")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "chat_id", Required: true},
		&core.TextField{Name: "message_uid"},
		&core.TextField{Name: "sender_contact_id"},
		&core.TextField{Name: "sender_name"},
		&core.TextField{Name: "body", Max: 32768},
		&core.TextField{Name: "quoted_sender"},
		&core.TextField{Name: "quoted_body"},
		&core.TextField{Name: "media_type"},
		&core.TextField{Name: "media_thumb_data", Max: 131072},
		&core.TextField{Name: "sent_at"},
		&core.TextField{Name: "sent_precision"},
		&core.BoolField{Name: "is_from_me"},
		&core.TextField{Name: "source"},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_messages_natural_key", true, "natural_key", "")
	col.AddIndex("idx_messages_chat_id", false, "chat_id", "")
	col.AddIndex("idx_messages_message_uid", false, "message_uid", "")
	col.AddIndex("idx_messages_sender_contact_id", false, "sender_contact_id", "")
	col.AddIndex("idx_messages_sent_at", false, "sent_at", "")
	return app.Save(col)
}

func ensureChatMembersCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "chat_members")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "chat_id", Required: true},
		&core.TextField{Name: "contact_id"},
		&core.TextField{Name: "display_name"},
		&core.TextField{Name: "push_name"},
		&core.TextField{Name: "phone"},
		&core.TextField{Name: "jid"},
		&core.TextField{Name: "role"},
		&core.TextField{Name: "about", Max: 2000},
		&core.TextField{Name: "avatar_data", Max: 65536},
		&core.BoolField{Name: "is_self"},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_chat_members_natural_key", true, "natural_key", "")
	col.AddIndex("idx_chat_members_chat_id", false, "chat_id", "")
	col.AddIndex("idx_chat_members_contact_id", false, "contact_id", "")
	col.AddIndex("idx_chat_members_phone", false, "phone", "")
	return app.Save(col)
}

func ensureIngestRunsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "ingest_runs")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "source"},
		&core.TextField{Name: "surface"},
		&core.NumberField{Name: "items_received", OnlyInt: true},
		&core.NumberField{Name: "items_upserted", OnlyInt: true},
		&core.NumberField{Name: "items_skipped", OnlyInt: true},
		&core.TextField{Name: "page_url"},
		&core.AutodateField{Name: "created", OnCreate: true},
	)
	col.AddIndex("idx_ingest_runs_created", false, "created", "")
	return app.Save(col)
}

func ensureIngestTokensCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "ingest_tokens")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "label"},
		&core.TextField{Name: "token_prefix"},
		&core.TextField{Name: "token_hash", Required: true},
		&core.TextField{Name: "last_used_at"},
		&core.TextField{Name: "revoked_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
	)
	col.AddIndex("idx_ingest_tokens_hash", true, "token_hash", "")
	return app.Save(col)
}

func ensureEchoSettingsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "echo_settings")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "key", Required: true},
		&core.TextField{Name: "value_json"},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_echo_settings_key", true, "key", "")
	return app.Save(col)
}
