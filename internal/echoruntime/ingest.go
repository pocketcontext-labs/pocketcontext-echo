package echoruntime

import (
	"errors"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// IngestContact represents a WhatsApp contact captured passively or via export.
type IngestContact struct {
	JID      string `json:"jid,omitempty"`
	Phone    string `json:"phone,omitempty"`
	FullName string `json:"full_name,omitempty"`
	PushName   string `json:"push_name,omitempty"`
	About      string `json:"about,omitempty"`
	AvatarData string `json:"avatar_data,omitempty"`
	Notes      string `json:"notes,omitempty"`
}

// IngestChat represents a WhatsApp conversation (DM, group, community, broadcast).
type IngestChat struct {
	ChatKey            string `json:"chat_key,omitempty"`
	JID                string `json:"jid,omitempty"`
	ChatType           string `json:"chat_type,omitempty"`
	IsArchived         *bool  `json:"is_archived,omitempty"`
	ListOrder          int    `json:"list_order,omitempty"`
	AvatarData         string `json:"avatar_data,omitempty"`
	Title              string `json:"title,omitempty"`
	ParticipantNames   string `json:"participant_names,omitempty"`
	Description        string `json:"description,omitempty"`
	LastMessageAt      string `json:"last_message_at,omitempty"`
	LastMessagePreview string `json:"last_message_preview,omitempty"`
	Notes              string `json:"notes,omitempty"`
}

// IngestMessage represents a single WhatsApp message inside a chat.
type IngestMessage struct {
	ChatKey       string `json:"chat_key,omitempty"`
	ChatJID       string `json:"chat_jid,omitempty"`
	ChatTitle      string `json:"chat_title,omitempty"`
	ChatType       string `json:"chat_type,omitempty"`
	ChatIsArchived *bool  `json:"chat_is_archived,omitempty"`
	MessageUID     string `json:"message_uid,omitempty"`
	SenderJID     string `json:"sender_jid,omitempty"`
	SenderPhone   string `json:"sender_phone,omitempty"`
	SenderName    string `json:"sender_name,omitempty"`
	Body          string `json:"body,omitempty"`
	QuotedSender   string `json:"quoted_sender,omitempty"`
	QuotedBody     string `json:"quoted_body,omitempty"`
	MediaType      string `json:"media_type,omitempty"`
	MediaThumbData string `json:"media_thumb_data,omitempty"`
	SentAt         string `json:"sent_at,omitempty"`
	SentPrecision string `json:"sent_precision,omitempty"`
	IsFromMe      bool   `json:"is_from_me,omitempty"`
	Source        string `json:"source,omitempty"`
}

// IngestBatchRequest is the payload accepted by POST /api/ingest/batch and op "ingest.batch".
type IngestBatchRequest struct {
	Source             string             `json:"source,omitempty"`
	Surface            string             `json:"surface,omitempty"`
	PageURL            string             `json:"page_url,omitempty"`
	RefreshCompletedID string             `json:"refresh_completed_id,omitempty"`
	Contacts           []IngestContact    `json:"contacts,omitempty"`
	Chats              []IngestChat       `json:"chats,omitempty"`
	Messages           []IngestMessage    `json:"messages,omitempty"`
	Members            []IngestChatMember `json:"members,omitempty"`
}

// IngestBatchResult summarizes what a batch persisted.
type IngestBatchResult struct {
	OK               bool   `json:"ok"`
	RunID            string `json:"run_id"`
	ItemsReceived    int    `json:"items_received"`
	ItemsUpserted    int    `json:"items_upserted"`
	ItemsSkipped     int    `json:"items_skipped"`
	ContactsUpserted int    `json:"contacts_upserted"`
	ChatsUpserted    int    `json:"chats_upserted"`
	MessagesUpserted int    `json:"messages_upserted"`
	MembersUpserted  int    `json:"members_upserted"`
}

const maxBatchItems = 5000

func normalizeIngestSource(raw string) string {
	s := truncateText(raw, 64)
	if s == "" || s == "whatsapp_dom" {
		return "extension"
	}
	return s
}

// IngestBatch upserts contacts, chats, and messages idempotently in one transaction
// and appends an audit row to ingest_runs.
func IngestBatch(app core.App, req IngestBatchRequest) (IngestBatchResult, error) {
	received := len(req.Contacts) + len(req.Chats) + len(req.Messages) + len(req.Members)
	if received > maxBatchItems {
		return IngestBatchResult{}, errors.New("ingest batch exceeds 5000 items; split into smaller chunks")
	}

	source := normalizeIngestSource(req.Source)
	surface := truncateText(req.Surface, 64)
	if surface == "" {
		surface = "web_whatsapp"
	}
	pageURL := truncateText(req.PageURL, 512)
	now := nowUTC()

	res := IngestBatchResult{
		OK:            true,
		ItemsReceived: received,
	}

	err := app.RunInTransaction(func(tx core.App) error {
		contactsCol, err := tx.FindCollectionByNameOrId("contacts")
		if err != nil {
			return err
		}
		chatsCol, err := tx.FindCollectionByNameOrId("chats")
		if err != nil {
			return err
		}
		messagesCol, err := tx.FindCollectionByNameOrId("messages")
		if err != nil {
			return err
		}
		membersCol, _ := tx.FindCollectionByNameOrId("chat_members")
		runsCol, err := tx.FindCollectionByNameOrId("ingest_runs")
		if err != nil {
			return err
		}

		touchedChats := map[string]*core.Record{}
		authoritativeSidebarChats := map[string]bool{}

		// 1. Upsert explicit contacts.
		for _, in := range req.Contacts {
			rec, changed, err := upsertContact(tx, contactsCol, in, now)
			if err != nil {
				return err
			}
			if rec == nil {
				res.ItemsSkipped++
				continue
			}
			if changed {
				res.ContactsUpserted++
				res.ItemsUpserted++
			} else {
				res.ItemsSkipped++
			}
		}

		// 2. Upsert explicit chats.
		for _, in := range req.Chats {
			rec, changed, err := upsertChat(tx, chatsCol, in, now)
			if err != nil {
				return err
			}
			if rec == nil {
				res.ItemsSkipped++
				continue
			}
			touchedChats[rec.Id] = rec
			if in.ListOrder > 0 && strings.TrimSpace(in.LastMessageAt) != "" {
				authoritativeSidebarChats[rec.Id] = true
				pruneImpossiblePostSidebarGhosts(tx, rec.Id, rec.GetString("last_message_at"))
			}
			// For a DM chat with a personal JID or avatar, also sync the linked contact record.
			if rec.GetString("chat_type") == "dm" && !IsGroupJID(rec.GetString("jid")) {
				if rec.GetString("jid") != "" || rec.GetString("avatar_data") != "" {
					_, _, _ = upsertContact(tx, contactsCol, IngestContact{
						JID:        rec.GetString("jid"),
						Phone:      PhoneFromJID(rec.GetString("jid")),
						FullName:   rec.GetString("title"),
						AvatarData: rec.GetString("avatar_data"),
					}, now)
				}
			}
			if changed {
				res.ChatsUpserted++
				res.ItemsUpserted++
			} else {
				res.ItemsSkipped++
			}
		}

		// 3. Upsert messages (resolving/creating parent chat and sender contact).
		for _, in := range req.Messages {
			body := truncateText(in.Body, 16000)
			mediaType := NormalizeMediaType(in.MediaType)
			if body == "" && mediaType == "" {
				res.ItemsSkipped++
				continue
			}

			chatJID := NormalizeJID(in.ChatJID)
			chatTitle := truncateText(in.ChatTitle, 240)
			chatKey := strings.TrimSpace(in.ChatKey)
			if chatKey != "" && chatJID == "" && strings.HasPrefix(strings.ToLower(chatKey), "jid:") {
				chatJID = NormalizeJID(strings.TrimPrefix(strings.ToLower(chatKey), "jid:"))
			}
			if chatJID == "" && chatTitle == "" && chatKey == "" {
				res.ItemsSkipped++
				continue
			}

			chatRec, _, err := upsertChat(tx, chatsCol, IngestChat{
				ChatKey:    chatKey,
				JID:        chatJID,
				ChatType:   in.ChatType,
				IsArchived: in.ChatIsArchived,
				Title:      chatTitle,
			}, now)
			if err != nil {
				return err
			}
			if chatRec == nil {
				res.ItemsSkipped++
				continue
			}
			touchedChats[chatRec.Id] = chatRec

			senderName := truncateText(in.SenderName, 160)
			senderJID := NormalizeJID(in.SenderJID)
			senderPhone := NormalizePhone(in.SenderPhone)
			if senderJID == "" && !in.IsFromMe && chatRec.GetString("chat_type") == "dm" {
				if j := NormalizeJID(chatRec.GetString("jid")); j != "" && !IsGroupJID(j) && !IsBroadcastJID(j) {
					senderJID = j
				}
			}
			if senderPhone == "" && senderJID != "" {
				senderPhone = PhoneFromJID(senderJID)
			}
			if senderName == "" && !in.IsFromMe && chatRec.GetString("chat_type") == "dm" {
				senderName = chatRec.GetString("title")
			}

			senderContactID := ""
			if !in.IsFromMe && (senderJID != "" || senderPhone != "" || senderName != "") {
				contactRec, _, err := upsertContact(tx, contactsCol, IngestContact{
					JID:      senderJID,
					Phone:    senderPhone,
					FullName: senderName,
				}, now)
				if err != nil {
					return err
				}
				if contactRec != nil {
					senderContactID = contactRec.Id
				}
			}

			msgSource := truncateText(in.Source, 64)
			if msgSource == "" || msgSource == "whatsapp_dom" {
				msgSource = source
			}
			sentAt, parsedPrec := NormalizeTimestamp(in.SentAt)
			sentPrec := strings.TrimSpace(in.SentPrecision)
			if sentPrec == "" {
				sentPrec = parsedPrec
			}
			if sentAt == "" {
				sentAt = now
				if sentPrec == "" {
					sentPrec = "captured"
				}
			}

			changed, err := upsertMessage(tx, messagesCol, chatRec, senderContactID, senderName, body, mediaType, sentAt, sentPrec, msgSource, in, now)
			if err != nil {
				return err
			}
			if changed {
				res.MessagesUpserted++
				res.ItemsUpserted++
			} else {
				res.ItemsSkipped++
			}

			// Update chat preview only if this message has a real timestamp (never "captured")
			// and this batch didn't already receive an authoritative live sidebar row for this chat.
			if sentPrec != "captured" && !authoritativeSidebarChats[chatRec.Id] {
				preview := body
				if preview == "" && mediaType != "" {
					preview = "[" + mediaType + "]"
				}
				preview = truncateText(strings.ReplaceAll(preview, "\n", " "), 240)
				if maybeAdvanceChatLastMessage(chatRec, sentAt, preview, now) {
					if err := tx.Save(chatRec); err != nil {
						return err
					}
				}
			}
		}

		// 3b. Upsert group chat members (from Group Info drawer / members modal).
		for _, in := range req.Members {
			chatJID := NormalizeJID(in.ChatJID)
			chatTitle := truncateText(in.ChatTitle, 240)
			chatKey := strings.TrimSpace(in.ChatKey)
			if chatKey != "" && chatJID == "" && strings.HasPrefix(strings.ToLower(chatKey), "jid:") {
				chatJID = NormalizeJID(strings.TrimPrefix(strings.ToLower(chatKey), "jid:"))
			}
			if chatJID == "" && chatTitle == "" && chatKey == "" {
				res.ItemsSkipped++
				continue
			}
			chatRec, _, err := upsertChat(tx, chatsCol, IngestChat{
				ChatKey:  chatKey,
				JID:      chatJID,
				ChatType: "group",
				Title:    chatTitle,
			}, now)
			if err != nil {
				return err
			}
			if chatRec == nil {
				res.ItemsSkipped++
				continue
			}
			touchedChats[chatRec.Id] = chatRec
			rec, changed, err := upsertChatMember(tx, membersCol, contactsCol, chatRec, in, now)
			if err != nil {
				return err
			}
			if rec == nil {
				res.ItemsSkipped++
				continue
			}
			if changed {
				res.MembersUpserted++
				res.ItemsUpserted++
			} else {
				res.ItemsSkipped++
			}
		}

		// 4. Refresh accurate message_count and reconcile latest message preview/timestamp for every touched chat.
		for chatID, chatRec := range touchedChats {
			chatChanged := false
			var count int
			if err := tx.DB().NewQuery("SELECT count(*) FROM messages WHERE chat_id = {:cid}").Bind(dbx.Params{"cid": chatID}).Row(&count); err == nil {
				if count != chatRec.GetInt("message_count") {
					chatRec.Set("message_count", count)
					chatChanged = true
				}
			}
			// Recompute last_message_at / preview from the true latest real-timestamped message when
			// this batch did NOT provide an authoritative WhatsApp Web sidebar row (which also covers
			// non-message latest events like Video calls and heals previously poisoned previews).
			if count > 0 && !authoritativeSidebarChats[chatID] {
				var latestMsgs []*core.Record
				if lms, err := tx.FindRecordsByFilter("messages", "chat_id = {:cid} && sent_precision != 'captured'", "-sent_at,-created", 1, 0, dbx.Params{"cid": chatID}); err == nil && len(lms) > 0 {
					latestMsgs = lms
				}
				if len(latestMsgs) > 0 {
					lm := latestMsgs[0]
					lmAt := strings.TrimSpace(lm.GetString("sent_at"))
					lmPreview := strings.TrimSpace(lm.GetString("body"))
					if lmPreview == "" && lm.GetString("media_type") != "" {
						lmPreview = "[" + lm.GetString("media_type") + "]"
					}
					lmPreview = truncateText(strings.ReplaceAll(lmPreview, "\n", " "), 240)
					if lmAt != "" {
						existingAt := strings.TrimSpace(chatRec.GetString("last_message_at"))
						existingPreview := strings.TrimSpace(chatRec.GetString("last_message_preview"))
						// Only advance (never downgrade a newer authoritative sidebar event such as a recent Video call).
						if existingAt == "" || lmAt > existingAt {
							chatRec.Set("last_message_at", lmAt)
							chatChanged = true
							if lmPreview != "" && existingPreview != lmPreview {
								chatRec.Set("last_message_preview", lmPreview)
							}
						} else if existingPreview == "" && lmPreview != "" {
							chatRec.Set("last_message_preview", lmPreview)
							chatChanged = true
						}
					}
				}
			}
			if chatChanged {
				if err := tx.Save(chatRec); err != nil {
					return err
				}
			}
		}

		// 5. Log ingest run.
		runRec := core.NewRecord(runsCol)
		runRec.Set("source", source)
		runRec.Set("surface", surface)
		runRec.Set("items_received", res.ItemsReceived)
		runRec.Set("items_upserted", res.ItemsUpserted)
		runRec.Set("items_skipped", res.ItemsSkipped)
		runRec.Set("page_url", pageURL)
		if err := tx.Save(runRec); err != nil {
			return err
		}
		res.RunID = runRec.Id
		return nil
	})
	if err != nil {
		return IngestBatchResult{}, err
	}
	if strings.TrimSpace(req.RefreshCompletedID) != "" {
		CompleteRefreshJob(app, req.RefreshCompletedID, nil)
	}
	return res, nil
}

func upsertContact(tx core.App, col *core.Collection, in IngestContact, now string) (*core.Record, bool, error) {
	jid := NormalizeJID(in.JID)
	if IsGroupJID(jid) || IsBroadcastJID(jid) {
		jid = ""
	}
	phone := NormalizePhone(in.Phone)
	if phone == "" && jid != "" {
		phone = PhoneFromJID(jid)
	}
	fullName := truncateText(in.FullName, 160)
	pushName := truncateText(in.PushName, 160)
	about := truncateText(in.About, 1000)
	avatarData := ValidateAvatarData(in.AvatarData)
	notes := truncateText(in.Notes, 8000)

	nameForKey := fullName
	if nameForKey == "" {
		nameForKey = pushName
	}
	natKey := CanonicalContactKey(jid, phone, nameForKey)
	if natKey == "" {
		return nil, false, nil
	}

	existing := findContact(tx, natKey, jid, phone, nameForKey)
	if existing == nil {
		rec := core.NewRecord(col)
		rec.Id = RecordID("contacts", natKey)
		rec.Set("natural_key", natKey)
		rec.Set("jid", jid)
		rec.Set("phone", phone)
		rec.Set("full_name", fullName)
		rec.Set("push_name", pushName)
		rec.Set("about", about)
		rec.Set("avatar_data", avatarData)
		rec.Set("notes", notes)
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
		if err := tx.Save(rec); err != nil {
			return nil, false, err
		}
		return rec, true, nil
	}

	changed := false
	if jid != "" && existing.GetString("jid") == "" {
		existing.Set("jid", jid)
		changed = true
	}
	if phone != "" && existing.GetString("phone") == "" {
		existing.Set("phone", phone)
		changed = true
	}
	if fullName != "" && existing.GetString("full_name") == "" {
		existing.Set("full_name", fullName)
		changed = true
	} else if fullName != "" && looksLikePhone(existing.GetString("full_name")) && !looksLikePhone(fullName) {
		// Upgrade phone-number display title to real contact name.
		existing.Set("full_name", fullName)
		changed = true
	}
	if pushName != "" && existing.GetString("push_name") != pushName {
		existing.Set("push_name", pushName)
		changed = true
	}
	if about != "" && existing.GetString("about") != about {
		existing.Set("about", about)
		changed = true
	}
	if avatarData != "" && existing.GetString("avatar_data") != avatarData {
		existing.Set("avatar_data", avatarData)
		changed = true
	}
	if notes != "" && existing.GetString("notes") == "" {
		existing.Set("notes", notes)
		changed = true
	}
	if changed {
		existing.Set("last_seen_at", now)
		if err := tx.Save(existing); err != nil {
			return nil, false, err
		}
	}
	return existing, changed, nil
}

func findContact(tx core.App, natKey, jid, phone, name string) *core.Record {
	if rec, err := tx.FindFirstRecordByFilter("contacts", "natural_key = {:k}", dbx.Params{"k": natKey}); err == nil && rec != nil {
		return rec
	}
	if jid != "" {
		if rec, err := tx.FindFirstRecordByFilter("contacts", "jid = {:j}", dbx.Params{"j": jid}); err == nil && rec != nil {
			return rec
		}
	}
	if phone != "" {
		if rec, err := tx.FindFirstRecordByFilter("contacts", "phone = {:p}", dbx.Params{"p": phone}); err == nil && rec != nil {
			return rec
		}
	}
	if slug := SlugTitle(name); slug != "" {
		if rec, err := tx.FindFirstRecordByFilter("contacts", "natural_key = {:nk}", dbx.Params{"nk": "name:" + slug}); err == nil && rec != nil {
			return rec
		}
		// If a contact was previously saved with a JID/phone and the same display name, match it when incoming has no JID/phone.
		if jid == "" && phone == "" {
			var ids []string
			if err := tx.DB().NewQuery("SELECT id FROM contacts WHERE LOWER(TRIM(full_name)) = {:n} LIMIT 2").Bind(dbx.Params{"n": strings.ToLower(strings.TrimSpace(name))}).Column(&ids); err == nil && len(ids) == 1 {
				if rec, err := tx.FindRecordById("contacts", ids[0]); err == nil && rec != nil {
					return rec
				}
			}
		}
	}
	return nil
}

func upsertChat(tx core.App, col *core.Collection, in IngestChat, now string) (*core.Record, bool, error) {
	jid := NormalizeJID(in.JID)
	chatKey := strings.TrimSpace(in.ChatKey)
	if jid == "" && strings.HasPrefix(strings.ToLower(chatKey), "jid:") {
		jid = NormalizeJID(strings.TrimPrefix(strings.ToLower(chatKey), "jid:"))
	}
	title := truncateText(in.Title, 240)
	participants := truncateText(in.ParticipantNames, 2000)
	desc := truncateText(in.Description, 2000)
	avatarData := ValidateAvatarData(in.AvatarData)
	listOrder := in.ListOrder
	if listOrder < 0 {
		listOrder = 0
	}
	notes := truncateText(in.Notes, 8000)
	preview := truncateText(strings.ReplaceAll(in.LastMessagePreview, "\n", " "), 240)
	lastMsgAt, _ := NormalizeTimestamp(in.LastMessageAt)

	canonical := CanonicalChatKey(jid, title)
	if canonical == "" && chatKey != "" {
		canonical = strings.ToLower(chatKey)
	}
	if canonical == "" {
		return nil, false, nil
	}
	if title == "" {
		if jid != "" {
			if p := PhoneFromJID(jid); p != "" {
				title = p
			} else {
				title = jid
			}
		} else {
			title = canonical
		}
	}
	chatType := NormalizeChatType(in.ChatType, jid, participants)

	lowerChatKey := strings.ToLower(chatKey)
	existing := findChat(tx, canonical, lowerChatKey, jid, title)
	if existing == nil {
		storedChatKey := canonical
		if lowerChatKey != "" {
			storedChatKey = lowerChatKey
		}
		rec := core.NewRecord(col)
		rec.Id = RecordID("chats", canonical)
		rec.Set("natural_key", canonical)
		rec.Set("chat_key", storedChatKey)
		rec.Set("jid", jid)
		rec.Set("chat_type", chatType)
		rec.Set("is_archived", in.IsArchived != nil && *in.IsArchived)
		rec.Set("list_order", listOrder)
		rec.Set("avatar_data", avatarData)
		rec.Set("title", title)
		rec.Set("participant_names", participants)
		rec.Set("description", desc)
		rec.Set("last_message_at", lastMsgAt)
		rec.Set("last_message_preview", preview)
		rec.Set("message_count", 0)
		rec.Set("notes", notes)
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
		if err := tx.Save(rec); err != nil {
			return nil, false, err
		}
		return rec, true, nil
	}

	changed := false
	// Upgrade title-based chat with JID in place so messages never split!
	if jid != "" && existing.GetString("jid") == "" {
		existing.Set("jid", jid)
		existing.Set("chat_key", "jid:"+jid)
		changed = true
	}
	// Upgrade chat_type from dm -> group/community/broadcast if richer info arrives.
	if chatType != "dm" && existing.GetString("chat_type") == "dm" {
		existing.Set("chat_type", chatType)
		changed = true
	}
	if in.IsArchived != nil && existing.GetBool("is_archived") != *in.IsArchived {
		existing.Set("is_archived", *in.IsArchived)
		changed = true
	}
	if listOrder > 0 && existing.GetInt("list_order") != listOrder {
		existing.Set("list_order", listOrder)
		changed = true
	}
	if avatarData != "" && existing.GetString("avatar_data") != avatarData {
		existing.Set("avatar_data", avatarData)
		changed = true
	}
	if title != "" && (existing.GetString("title") == "" || (looksLikePhone(existing.GetString("title")) && !looksLikePhone(title))) {
		existing.Set("title", title)
		changed = true
	}
	if participants != "" && len(participants) > len(existing.GetString("participant_names")) {
		existing.Set("participant_names", participants)
		changed = true
	}
	if desc != "" && existing.GetString("description") != desc {
		existing.Set("description", desc)
		changed = true
	}
	if notes != "" && existing.GetString("notes") == "" {
		existing.Set("notes", notes)
		changed = true
	}
	if preview != "" || lastMsgAt != "" {
		// Live WhatsApp Web sidebar rows (list_order > 0 with parsed timestamp) are authoritative
		// and also heal any previously poisoned last_message_at/preview.
		if listOrder > 0 && lastMsgAt != "" {
			if existing.GetString("last_message_at") != lastMsgAt {
				existing.Set("last_message_at", lastMsgAt)
				changed = true
			}
			if preview != "" && existing.GetString("last_message_preview") != preview {
				existing.Set("last_message_preview", preview)
				changed = true
			}
		} else if maybeAdvanceChatLastMessage(existing, lastMsgAt, preview, now) {
			changed = true
		}
	}
	if changed {
		existing.Set("last_seen_at", now)
		if err := tx.Save(existing); err != nil {
			return nil, false, err
		}
	}
	return existing, changed, nil
}

// findChat resolves an existing chat by canonical key, explicit chat_key, JID, title slug, or unique title match,
// ensuring DOM capture (with JID) and .txt export / sidebar capture (title-only or chat_key-only) merge seamlessly.
func findChat(tx core.App, canonical, chatKey, jid, title string) *core.Record {
	if rec, err := tx.FindFirstRecordByFilter("chats", "natural_key = {:k} || chat_key = {:k}", dbx.Params{"k": canonical}); err == nil && rec != nil {
		return rec
	}
	if chatKey != "" && chatKey != canonical {
		if rec, err := tx.FindFirstRecordByFilter("chats", "natural_key = {:k} || chat_key = {:k}", dbx.Params{"k": chatKey}); err == nil && rec != nil {
			return rec
		}
	}
	if jid != "" {
		if rec, err := tx.FindFirstRecordByFilter("chats", "jid = {:j}", dbx.Params{"j": jid}); err == nil && rec != nil {
			return rec
		}
		// Check if a title-based chat already exists for this same title (e.g. imported from .txt before DOM saw its JID).
		if slug := SlugTitle(title); slug != "" {
			if rec, err := tx.FindFirstRecordByFilter("chats", "jid = '' && (natural_key = {:tk} || chat_key = {:tk})", dbx.Params{"tk": "title:" + slug}); err == nil && rec != nil {
				return rec
			}
		}
	}
	if slug := SlugTitle(title); slug != "" {
		if rec, err := tx.FindFirstRecordByFilter("chats", "natural_key = {:tk} || chat_key = {:tk}", dbx.Params{"tk": "title:" + slug}); err == nil && rec != nil {
			return rec
		}
		// If incoming has no JID, match an existing JID-backed chat with the exact same title when unambiguous.
		if jid == "" && title != "" {
			var ids []string
			if err := tx.DB().NewQuery("SELECT id FROM chats WHERE LOWER(TRIM(title)) = {:t} LIMIT 2").Bind(dbx.Params{"t": strings.ToLower(strings.TrimSpace(title))}).Column(&ids); err == nil && len(ids) == 1 {
				if rec, err := tx.FindRecordById("chats", ids[0]); err == nil && rec != nil {
					return rec
				}
			}
		}
	}
	return nil
}

// maybeAdvanceChatLastMessage updates last_message_at and last_message_preview ONLY when
// the incoming timestamp is at least as recent as the stored last_message_at (never overwrites with older messages).
func maybeAdvanceChatLastMessage(chatRec *core.Record, incomingAt, preview, now string) bool {
	existingAt := strings.TrimSpace(chatRec.GetString("last_message_at"))
	existingPreview := strings.TrimSpace(chatRec.GetString("last_message_preview"))

	if incomingAt == "" {
		// Sidebar item without parseable absolute timestamp: only fill if preview is currently empty.
		if existingPreview == "" && preview != "" {
			chatRec.Set("last_message_preview", preview)
			chatRec.Set("last_seen_at", now)
			return true
		}
		return false
	}

	if existingAt != "" && incomingAt < existingAt {
		return false
	}

	changed := false
	if incomingAt > existingAt {
		chatRec.Set("last_message_at", incomingAt)
		changed = true
	}
	if preview != "" && (incomingAt > existingAt || existingPreview == "") && existingPreview != preview {
		chatRec.Set("last_message_preview", preview)
		changed = true
	}
	if changed {
		chatRec.Set("last_seen_at", now)
	}
	return changed
}

func upsertMessage(
	tx core.App,
	col *core.Collection,
	chatRec *core.Record,
	senderContactID, senderName, body, mediaType, sentAt, sentPrec, source string,
	in IngestMessage,
	now string,
) (bool, error) {
	uid := truncateText(in.MessageUID, 256)
	quotedSender := truncateText(in.QuotedSender, 160)
	quotedBody := truncateText(in.QuotedBody, 2000)
	mediaThumbData := ValidateMediaThumbData(in.MediaThumbData)

	var natKey string
	if uid != "" {
		natKey = "uid:" + uid
	} else {
		natKey = MessageContentHash(chatRec.Id, senderName, body, sentAt, in.IsFromMe)
	}

	existing := findExistingMessage(tx, chatRec.Id, natKey, uid, senderName, body, mediaType, sentAt, in.IsFromMe)
	if existing == nil {
		rec := core.NewRecord(col)
		rec.Id = RecordID("messages", natKey)
		rec.Set("natural_key", natKey)
		rec.Set("chat_id", chatRec.Id)
		rec.Set("message_uid", uid)
		rec.Set("sender_contact_id", senderContactID)
		rec.Set("sender_name", senderName)
		rec.Set("body", body)
		rec.Set("quoted_sender", quotedSender)
		rec.Set("quoted_body", quotedBody)
		rec.Set("media_type", mediaType)
		rec.Set("media_thumb_data", mediaThumbData)
		rec.Set("sent_at", sentAt)
		rec.Set("sent_precision", sentPrec)
		rec.Set("is_from_me", in.IsFromMe)
		rec.Set("source", source)
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
		if err := tx.Save(rec); err != nil {
			return false, err
		}
		return true, nil
	}

	// Enrich/self-heal existing message when incoming has richer or more accurate metadata
	// (e.g. message_uid, media_thumb_data, real minute/second timestamp replacing captured fallback,
	// or authoritative direction from data-id).
	changed := false
	if uid != "" && existing.GetString("message_uid") == "" {
		existing.Set("message_uid", uid)
		changed = true
	}
	if senderContactID != "" && existing.GetString("sender_contact_id") == "" {
		existing.Set("sender_contact_id", senderContactID)
		changed = true
	}
	if senderName != "" && (existing.GetString("sender_name") == "" || (in.IsFromMe && !existing.GetBool("is_from_me"))) {
		existing.Set("sender_name", senderName)
		changed = true
	}
	if in.IsFromMe && !existing.GetBool("is_from_me") {
		existing.Set("is_from_me", true)
		existing.Set("sender_contact_id", "")
		changed = true
	}
	if quotedSender != "" && existing.GetString("quoted_sender") == "" {
		existing.Set("quoted_sender", quotedSender)
		changed = true
	}
	if quotedBody != "" && existing.GetString("quoted_body") == "" {
		existing.Set("quoted_body", quotedBody)
		changed = true
	}
	if mediaType != "" && existing.GetString("media_type") == "" {
		existing.Set("media_type", mediaType)
		changed = true
	}
	if mediaThumbData != "" && existing.GetString("media_thumb_data") != mediaThumbData {
		existing.Set("media_thumb_data", mediaThumbData)
		changed = true
	}
	existingPrec := existing.GetString("sent_precision")
	if (sentPrec == "minute" || sentPrec == "second") && existingPrec == "captured" && sentAt != "" {
		// Upgrade fallback capture timestamp to the real WhatsApp message timestamp.
		existing.Set("sent_at", sentAt)
		existing.Set("sent_precision", sentPrec)
		changed = true
	} else if sentPrec == "minute" && existingPrec == "minute" && sentAt != "" && existing.GetString("sent_at") != sentAt &&
		((uid != "" && existing.GetString("message_uid") == uid) ||
			isSameClockPoisonedCaptureDay(existing, sentAt)) {
		// Heal timezone-shifted or poisoned capture-day timestamps in place.
		existing.Set("sent_at", sentAt)
		changed = true
	} else if sentPrec == "second" && existingPrec != "second" && MinuteBucket(sentAt) == MinuteBucket(existing.GetString("sent_at")) {
		existing.Set("sent_at", sentAt)
		existing.Set("sent_precision", sentPrec)
		changed = true
	}
	if changed {
		existing.Set("last_seen_at", now)
		if err := tx.Save(existing); err != nil {
			return false, err
		}
	}
	return changed, nil
}

func findExistingMessage(tx core.App, chatID, natKey, uid, senderName, body, mediaType, sentAt string, isFromMe bool) *core.Record {
	if rec, err := tx.FindFirstRecordByFilter("messages", "natural_key = {:k}", dbx.Params{"k": natKey}); err == nil && rec != nil {
		return rec
	}
	if uid != "" {
		if rec, err := tx.FindFirstRecordByFilter("messages", "message_uid = {:u}", dbx.Params{"u": uid}); err == nil && rec != nil {
			return rec
		}
	}
	// Check content-hash natural key (matches when DOM has uid and .txt export didn't, or vice versa).
	contentKey := MessageContentHash(chatID, senderName, body, sentAt, isFromMe)
	if contentKey != natKey {
		if rec, err := tx.FindFirstRecordByFilter("messages", "natural_key = {:k}", dbx.Params{"k": contentKey}); err == nil && rec != nil {
			return rec
		}
	}
	// Self-heal: if an earlier capture stored this message with sent_precision="captured" (no real timestamp),
	// match it by same chat + body/media_type so we upgrade it in place instead of creating a duplicate.
	if body != "" || mediaType != "" {
		if cands, err := tx.FindRecordsByFilter(
			"messages",
			"chat_id = {:cid} && sent_precision = 'captured'",
			"-created",
			25,
			0,
			dbx.Params{"cid": chatID},
		); err == nil {
			targetNorm := normalizeWhitespace(body)
			for _, cand := range cands {
				if targetNorm != "" && normalizeWhitespace(cand.GetString("body")) == targetNorm {
					return cand
				}
				if targetNorm == "" && mediaType != "" && cand.GetString("body") == "" && cand.GetString("media_type") == mediaType && (uid == "" || cand.GetString("message_uid") == "" || cand.GetString("message_uid") == uid) {
					return cand
				}
			}
		}
	}
	// Cross-source dedup within the same chat & minute bucket (e.g. DOM "You" vs .txt "Alberto" for same body in same minute).
	bucket := MinuteBucket(sentAt)
	if bucket != "" && body != "" {
		candidates, err := tx.FindRecordsByFilter(
			"messages",
			"chat_id = {:cid} && sent_at >= {:start} && sent_at <= {:end}",
			"",
			20,
			0,
			dbx.Params{
				"cid":   chatID,
				"start": bucket + ":00Z",
				"end":   bucket + ":59Z",
			},
		)
		if err == nil {
			targetNorm := normalizeWhitespace(body)
			for _, cand := range candidates {
				if normalizeWhitespace(cand.GetString("body")) == targetNorm {
					return cand
				}
			}
		}
	}
	// Self-heal poisoned capture-day media/emoji messages (previously stamped with
	// first_seen_at's date + real HH:MM when no date divider was matched): match by
	// same chat + body + media_type + direction + identical HH:MM when existing date == capture day.
	if len(sentAt) >= 16 && (body != "" || mediaType != "") {
		if cands, err := tx.FindRecordsByFilter(
			"messages",
			"chat_id = {:cid} && sent_precision = 'minute'",
			"-sent_at",
			40,
			0,
			dbx.Params{"cid": chatID},
		); err == nil {
			targetNorm := normalizeWhitespace(body)
			for _, cand := range cands {
				if cand.GetString("media_type") != mediaType {
					continue
				}
				if normalizeWhitespace(cand.GetString("body")) != targetNorm {
					continue
				}
				// For media-only pre-fix ghosts without a thumbnail, also heal wrong-direction captures.
				if cand.GetBool("is_from_me") != isFromMe && !(targetNorm == "" && mediaType != "" && cand.GetString("media_thumb_data") == "") {
					continue
				}
				if uid != "" && cand.GetString("message_uid") != "" && cand.GetString("message_uid") != uid {
					continue
				}
				if isSameClockPoisonedCaptureDay(cand, sentAt) {
					return cand
				}
			}
		}
	}
	return nil
}

// isSameClockPoisonedCaptureDay reports whether an existing record was stamped with its
// capture day (first_seen_at's date) + the same local HH:MM clock (allowing ±1h DST shift)
// as an older real incoming sentAt.
func isSameClockPoisonedCaptureDay(existing *core.Record, incomingSentAt string) bool {
	exSent := strings.TrimSpace(existing.GetString("sent_at"))
	exFirst := strings.TrimSpace(existing.GetString("first_seen_at"))
	if len(exSent) < 16 || len(exFirst) < 10 || len(incomingSentAt) < 16 {
		return false
	}
	// Must have identical minute and UTC hour within ±1 (for DST transitions) and strictly earlier real date.
	if exSent[14:16] != incomingSentAt[14:16] {
		return false
	}
	exH := int(exSent[11]-'0')*10 + int(exSent[12]-'0')
	inH := int(incomingSentAt[11]-'0')*10 + int(incomingSentAt[12]-'0')
	hDiff := exH - inH
	if hDiff < 0 {
		hDiff = -hDiff
	}
	if hDiff > 1 && hDiff != 23 {
		return false
	}
	if incomingSentAt[:10] >= exSent[:10] {
		return false
	}
	// Existing sent_at date matches its capture day (first_seen_at).
	return exSent[:10] == exFirst[:10]
}

// pruneImpossiblePostSidebarGhosts removes pre-fix poisoned messages whose sent_at was
// stamped with their capture day (sent_at[:10] == first_seen_at[:10]) strictly MORE than
// 24 hours AFTER the chat's authoritative WhatsApp Web sidebar last_message_at.
func pruneImpossiblePostSidebarGhosts(tx core.App, chatID, sidebarLastAt string) {
	sbTime, err := time.Parse(time.RFC3339, strings.TrimSpace(sidebarLastAt))
	if err != nil {
		return
	}
	cutoff := sbTime.Add(24 * time.Hour).UTC().Format(time.RFC3339)
	cands, err := tx.FindRecordsByFilter(
		"messages",
		"chat_id = {:cid} && (source = 'extension' || source = 'whatsapp_dom') && sent_at > {:cut}",
		"-sent_at",
		100,
		0,
		dbx.Params{"cid": chatID, "cut": cutoff},
	)
	if err != nil {
		return
	}
	for _, cand := range cands {
		sent := strings.TrimSpace(cand.GetString("sent_at"))
		first := strings.TrimSpace(cand.GetString("first_seen_at"))
		if len(sent) < 10 || len(first) < 10 {
			continue
		}
		if sent[:10] == first[:10] {
			_ = tx.Delete(cand)
		}
	}
}

func looksLikePhone(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return false
	}
	digits := 0
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits++
		} else if r != '+' && r != ' ' && r != '-' && r != '(' && r != ')' {
			return false
		}
	}
	return digits >= 7
}
