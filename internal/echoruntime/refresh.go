package echoruntime

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

const (
	settingRefreshBacklog = "refresh_backlog"
	refreshBacklogTTL     = 10 * time.Minute
	maxRefreshBacklogSize = 12
)

// PendingRefreshHint is a strictly PII-free priority refresh job exposed to the
// Chrome extension on GET /api/ingest/enrichment-queue so opening a resource's
// WhatsApp link immediately triggers a fresh mirror pull.
type PendingRefreshHint struct {
	ID           string `json:"id"`
	ResourceType string `json:"resource_type"`
	TitleHash    string `json:"title_hash"`
	PhoneHash    string `json:"phone_hash,omitempty"`
	ChatType     string `json:"chat_type"`
	IsArchived   bool   `json:"is_archived"`
	WantsHistory bool   `json:"wants_history"`
	WantsInfo    bool   `json:"wants_info"`
	WantsMembers bool   `json:"wants_members"`
	WantsMedia   bool   `json:"wants_media"`
	RequestedAt  string `json:"requested_at"`
	ExpiresAt    string `json:"expires_at"`
}

// RefreshQueueResult is returned to the authenticated owner UI/MCP caller when
// queueing a refresh job and resolving the direct WhatsApp Web URL.
type RefreshQueueResult struct {
	OK          bool               `json:"ok"`
	WhatsAppURL string             `json:"whatsapp_url"`
	Job         PendingRefreshHint `json:"job"`
	Pending     int                `json:"pending_count"`
}

// WhatsAppURLForPhone builds the best WhatsApp Web URL for a resource.
// Personal phone numbers / @c.us JIDs jump directly to that conversation via /send?phone=...;
// groups and title-only resources open https://web.whatsapp.com/ where the extension
// immediately selects the target chat from the priority refresh backlog.
func WhatsAppURLForPhone(phone, jid string) string {
	digits := PhoneDigits(phone)
	if digits == "" {
		j := NormalizeJID(jid)
		if j != "" && !IsGroupJID(j) && !IsBroadcastJID(j) && strings.HasSuffix(j, "@c.us") {
			digits = PhoneDigits(j)
		}
	}
	if digits != "" {
		return "https://web.whatsapp.com/send?phone=" + digits
	}
	return "https://web.whatsapp.com/"
}

// RefreshPathForResource builds Echo's internal trigger link for a resource.
func RefreshPathForResource(resourceType, id string) string {
	rt := strings.ToLower(strings.TrimSpace(resourceType))
	cleanID := strings.TrimSpace(id)
	if rt == "" || cleanID == "" {
		return ""
	}
	return fmt.Sprintf("/#/open-wa/%s/%s", rt, cleanID)
}

func randomRefreshID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "ref_" + hex.EncodeToString(b[:])
}

func loadRefreshBacklog(app core.App) ([]PendingRefreshHint, error) {
	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = {:key}", dbx.Params{"key": settingRefreshBacklog})
	if err != nil || rec == nil {
		return []PendingRefreshHint{}, nil
	}
	raw := strings.TrimSpace(rec.GetString("value_json"))
	if raw == "" {
		return []PendingRefreshHint{}, nil
	}
	var items []PendingRefreshHint
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return []PendingRefreshHint{}, nil
	}
	now := time.Now().UTC()
	live := make([]PendingRefreshHint, 0, len(items))
	for _, it := range items {
		if it.ID == "" || (it.TitleHash == "" && it.PhoneHash == "") {
			continue
		}
		exp, err := time.Parse(time.RFC3339, it.ExpiresAt)
		if err != nil || !exp.After(now) {
			continue
		}
		live = append(live, it)
	}
	return live, nil
}

func saveRefreshBacklog(app core.App, items []PendingRefreshHint) error {
	if len(items) > maxRefreshBacklogSize {
		items = items[len(items)-maxRefreshBacklogSize:]
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	rec, err := app.FindFirstRecordByFilter("echo_settings", "key = {:key}", dbx.Params{"key": settingRefreshBacklog})
	if err != nil || rec == nil {
		col, colErr := app.FindCollectionByNameOrId("echo_settings")
		if colErr != nil {
			return colErr
		}
		rec = core.NewRecord(col)
		rec.Set("key", settingRefreshBacklog)
	}
	rec.Set("value_json", string(encoded))
	return app.Save(rec)
}

// ListPendingRefreshHints returns all non-expired PII-free priority refresh jobs.
func ListPendingRefreshHints(app core.App) []PendingRefreshHint {
	items, err := loadRefreshBacklog(app)
	if err != nil {
		return []PendingRefreshHint{}
	}
	return items
}

// CompleteRefreshJob removes a completed refresh job by ID (or matching title hashes)
// after the Chrome extension finishes pulling fresh data into Echo.
func CompleteRefreshJob(app core.App, jobID string, ingestedTitleHashes map[string]bool) {
	items, err := loadRefreshBacklog(app)
	if err != nil || len(items) == 0 {
		return
	}
	cleanID := strings.TrimSpace(jobID)
	remaining := make([]PendingRefreshHint, 0, len(items))
	changed := false
	for _, it := range items {
		if cleanID != "" && it.ID == cleanID {
			changed = true
			continue
		}
		if len(ingestedTitleHashes) > 0 && it.TitleHash != "" && ingestedTitleHashes[it.TitleHash] {
			changed = true
			continue
		}
		remaining = append(remaining, it)
	}
	if changed {
		_ = saveRefreshBacklog(app, remaining)
	}
}

// EnqueueRefreshJob resolves any Echo resource (chat, group_members, contact, message),
// queues a strictly PII-free priority refresh job in echo_settings, and returns the
// best WhatsApp Web URL to open.
func EnqueueRefreshJob(app core.App, resourceType, resourceID string) (RefreshQueueResult, error) {
	rt := strings.ToLower(strings.TrimSpace(resourceType))
	id := strings.TrimSpace(resourceID)
	if id == "" {
		return RefreshQueueResult{}, errors.New("resource_id is required")
	}

	var (
		title        string
		phone        string
		jid          string
		chatType     = "dm"
		isArchived   = false
		wantsHistory = true
		wantsInfo    = true
		wantsMembers = false
		wantsMedia   = true
	)

	switch rt {
	case "chat", "members", "group_members":
		ch, err := app.FindRecordById("chats", id)
		if err != nil || ch == nil {
			return RefreshQueueResult{}, errors.New("chat not found")
		}
		title = ch.GetString("title")
		jid = ch.GetString("jid")
		chatType = ch.GetString("chat_type")
		if chatType == "" {
			chatType = "dm"
		}
		isArchived = ch.GetBool("is_archived")
		if !IsGroupJID(jid) {
			phone = PhoneFromJID(jid)
		}
		if phone == "" && looksLikePhone(title) {
			phone = NormalizePhone(title)
		}
		if chatType == "group" || rt == "members" || rt == "group_members" {
			wantsMembers = true
		}

	case "contact":
		c, err := app.FindRecordById("contacts", id)
		if err != nil || c == nil {
			return RefreshQueueResult{}, errors.New("contact not found")
		}
		title = c.GetString("full_name")
		if title == "" {
			title = c.GetString("push_name")
		}
		phone = c.GetString("phone")
		jid = c.GetString("jid")
		if title == "" {
			title = phone
		}
		// Check if there is a linked DM chat (for archived status & exact sidebar title).
		if jid != "" {
			if ch, err := app.FindFirstRecordByFilter("chats", "jid = {:j}", dbx.Params{"j": NormalizeJID(jid)}); err == nil && ch != nil {
				if ch.GetString("title") != "" {
					title = ch.GetString("title")
				}
				isArchived = ch.GetBool("is_archived")
			}
		}

	case "message":
		m, err := app.FindRecordById("messages", id)
		if err != nil || m == nil {
			return RefreshQueueResult{}, errors.New("message not found")
		}
		ch, err := app.FindRecordById("chats", m.GetString("chat_id"))
		if err != nil || ch == nil {
			return RefreshQueueResult{}, errors.New("message chat not found")
		}
		title = ch.GetString("title")
		jid = ch.GetString("jid")
		chatType = ch.GetString("chat_type")
		if chatType == "" {
			chatType = "dm"
		}
		isArchived = ch.GetBool("is_archived")
		if !IsGroupJID(jid) {
			phone = PhoneFromJID(jid)
		}
		if phone == "" && looksLikePhone(title) {
			phone = NormalizePhone(title)
		}
		if chatType == "group" {
			wantsMembers = true
		}

	default:
		return RefreshQueueResult{}, fmt.Errorf("unsupported resource_type %q (use chat, members, contact, or message)", resourceType)
	}

	titleHash := TitleHash(title)
	phoneHash := ""
	if d := PhoneDigits(phone); d != "" {
		phoneHash = TitleHash(d)
	}
	if titleHash == "" && phoneHash == "" {
		return RefreshQueueResult{}, errors.New("resource has no matchable title or phone")
	}

	now := time.Now().UTC()
	job := PendingRefreshHint{
		ID:           randomRefreshID(),
		ResourceType: rt,
		TitleHash:    titleHash,
		PhoneHash:    phoneHash,
		ChatType:     chatType,
		IsArchived:   isArchived,
		WantsHistory: wantsHistory,
		WantsInfo:    wantsInfo,
		WantsMembers: wantsMembers,
		WantsMedia:   wantsMedia,
		RequestedAt:  now.Format(time.RFC3339),
		ExpiresAt:    now.Add(refreshBacklogTTL).Format(time.RFC3339),
	}

	existing, _ := loadRefreshBacklog(app)
	// Deduplicate any prior pending job for the exact same chat/contact hash.
	next := make([]PendingRefreshHint, 0, len(existing)+1)
	for _, it := range existing {
		if (titleHash != "" && it.TitleHash == titleHash) || (phoneHash != "" && it.PhoneHash == phoneHash) {
			continue
		}
		next = append(next, it)
	}
	next = append(next, job)
	if err := saveRefreshBacklog(app, next); err != nil {
		return RefreshQueueResult{}, err
	}

	return RefreshQueueResult{
		OK:          true,
		WhatsAppURL: WhatsAppURLForPhone(phone, jid),
		Job:         job,
		Pending:     len(next),
	}, nil
}
