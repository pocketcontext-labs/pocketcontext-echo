package echoruntime

import (
	"errors"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1810900000EchoSchema, func(app core.App) error {
		return errors.New("Echo schema rollback requires a deliberate backup restore.")
	}, "1810900000_echo_schema.js")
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
		&core.TextField{Name: "notes"},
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
		&core.TextField{Name: "title"},
		&core.TextField{Name: "participant_names"},
		&core.TextField{Name: "description"},
		&core.TextField{Name: "last_message_at"},
		&core.TextField{Name: "last_message_preview"},
		&core.NumberField{Name: "message_count", OnlyInt: true},
		&core.TextField{Name: "notes"},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_chats_natural_key", true, "natural_key", "")
	col.AddIndex("idx_chats_chat_key", false, "chat_key", "")
	col.AddIndex("idx_chats_jid", false, "jid", "")
	col.AddIndex("idx_chats_chat_type", false, "chat_type", "")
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
		&core.TextField{Name: "body"},
		&core.TextField{Name: "quoted_sender"},
		&core.TextField{Name: "quoted_body"},
		&core.TextField{Name: "media_type"},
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
