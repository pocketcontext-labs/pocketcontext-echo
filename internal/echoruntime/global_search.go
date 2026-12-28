package echoruntime

import (
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"github.com/pocketcontext-labs/pocketcontext-core/mirror"
)

const (
	globalSearchMaxMessages = 8000
	globalSearchMaxChats    = 2000
	globalSearchMaxContacts = 2000
)

// GlobalSearchHit represents one ranked result from Echo's cross-entity global search.
type GlobalSearchHit struct {
	Type            string   `json:"type"`
	ID              string   `json:"id"`
	Title           string   `json:"title"`
	Subtitle        string   `json:"subtitle,omitempty"`
	Snippet         string   `json:"snippet"`
	Timestamp       string   `json:"timestamp"`
	Score           float64  `json:"score"`
	MatchedFields   []string `json:"matched_fields"`
	EchoHref        string   `json:"echo_href"`
	RefreshPath     string   `json:"refresh_path,omitempty"`
	AvatarData      string   `json:"avatar_data,omitempty"`
	ChatID          string   `json:"chat_id,omitempty"`
	ChatTitle       string   `json:"chat_title,omitempty"`
	ChatType        string   `json:"chat_type,omitempty"`
	SenderName      string   `json:"sender_name,omitempty"`
	SenderContactID string   `json:"sender_contact_id,omitempty"`
	MediaType       string   `json:"media_type,omitempty"`
	HasMedia        bool     `json:"has_media"`
	IsFromMe        bool     `json:"is_from_me"`
	HasNote         bool     `json:"has_note"`
	IsArchived      bool     `json:"is_archived"`
	MessageCount    int      `json:"message_count"`
}

// GlobalSearchFacetBucket represents a single facet option and its live hit count.
type GlobalSearchFacetBucket struct {
	Value string `json:"value"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

// GlobalSearchAttributeFacets reports live counts for boolean attribute filters.
type GlobalSearchAttributeFacets struct {
	WithNotes int `json:"with_notes"`
	WithMedia int `json:"with_media"`
	FromMe    int `json:"from_me"`
	Archived  int `json:"archived"`
}

// GlobalSearchFacets bundles all facet dimensions returned alongside search hits.
type GlobalSearchFacets struct {
	Types      []GlobalSearchFacetBucket   `json:"types"`
	Dates      []GlobalSearchFacetBucket   `json:"dates"`
	Attributes GlobalSearchAttributeFacets `json:"attributes"`
}

// GlobalSearchResponse is the structured payload returned by the `search.global` read op.
type GlobalSearchResponse struct {
	Query          string             `json:"query"`
	TookMS         int64              `json:"took_ms"`
	Total          int                `json:"total"`
	HasMore        bool               `json:"has_more"`
	HighlightTerms []string           `json:"highlight_terms"`
	Hits           []GlobalSearchHit  `json:"hits"`
	Facets         GlobalSearchFacets `json:"facets"`
}

type searchChatRow struct {
	ID                 string `db:"id"`
	Title              string `db:"title"`
	ChatType           string `db:"chat_type"`
	JID                string `db:"jid"`
	ParticipantNames   string `db:"participant_names"`
	Description        string `db:"description"`
	LastMessagePreview string `db:"last_message_preview"`
	LastMessageAt      string `db:"last_message_at"`
	LastSeenAt         string `db:"last_seen_at"`
	Updated            string `db:"updated"`
	Created            string `db:"created"`
	Notes              string `db:"notes"`
	AvatarData         string `db:"avatar_data"`
	MessageCount       int    `db:"message_count"`
	IsArchived         bool   `db:"is_archived"`
}

type searchContactRow struct {
	ID         string `db:"id"`
	FullName   string `db:"full_name"`
	PushName   string `db:"push_name"`
	Phone      string `db:"phone"`
	JID        string `db:"jid"`
	About      string `db:"about"`
	Notes      string `db:"notes"`
	AvatarData string `db:"avatar_data"`
	LastSeenAt string `db:"last_seen_at"`
	Updated    string `db:"updated"`
	Created    string `db:"created"`
}

type searchMessageRow struct {
	ID              string `db:"id"`
	ChatID          string `db:"chat_id"`
	SenderContactID string `db:"sender_contact_id"`
	SenderName      string `db:"sender_name"`
	Body            string `db:"body"`
	QuotedSender    string `db:"quoted_sender"`
	QuotedBody      string `db:"quoted_body"`
	MediaType       string `db:"media_type"`
	HasThumb        bool   `db:"has_thumb"`
	SentAt          string `db:"sent_at"`
	LastSeenAt      string `db:"last_seen_at"`
	Created         string `db:"created"`
	IsFromMe        bool   `db:"is_from_me"`
}

func opSearchGlobal(app core.App, input map[string]any) (any, error) {
	started := time.Now()
	now := started.UTC()

	rawQuery := strings.TrimSpace(strInput(input, "query"))
	if rawQuery == "" {
		rawQuery = strings.TrimSpace(strInput(input, "q"))
	}

	pq := mirror.ParseGlobalQuery(
		rawQuery,
		"type", "in", "kind",
		"from", "sender", "by",
		"chat",
		"is", "has",
	)

	// Parse explicit type filter params (`types` array or `type` string).
	paramTypes := map[string]bool{}
	for _, raw := range stringSliceInput(input, "types") {
		if norm := normalizeSearchEntityType(raw); norm != "" {
			paramTypes[norm] = true
		}
	}
	if singleType := normalizeSearchEntityType(strInput(input, "type")); singleType != "" {
		paramTypes[singleType] = true
	}

	// Parse inline type:/in:/kind: operators from the query string.
	opTypes := map[string]bool{}
	for _, raw := range pq.OperatorValues("type", "in", "kind") {
		if norm := normalizeSearchEntityType(raw); norm != "" {
			opTypes[norm] = true
		}
	}

	// Parse date window.
	dateWindow := normalizeDateWindow(strInput(input, "date"))
	if dateWindow == "all" {
		if alt := normalizeDateWindow(strInput(input, "date_range")); alt != "all" {
			dateWindow = alt
		}
	}

	// Parse boolean attributes from params + inline is:/has: operators.
	withNotes := boolInput(input, "with_notes")
	withMedia := boolInput(input, "with_media")
	fromMe := boolInput(input, "from_me")
	archivedOnly := boolInput(input, "archived")

	for _, raw := range pq.OperatorValues("is", "has") {
		switch strings.ToLower(strings.TrimSpace(raw)) {
		case "note", "notes":
			withNotes = true
		case "media", "photo", "photos", "image", "video", "document", "audio", "voice", "call":
			withMedia = true
		case "mine", "me", "self", "sent":
			fromMe = true
		case "archived", "archive":
			archivedOnly = true
		}
	}

	fromFilters := lowerTrimSlice(pq.OperatorValues("from", "sender", "by"))
	chatFilters := lowerTrimSlice(pq.OperatorValues("chat"))

	sortMode := strings.ToLower(strings.TrimSpace(strInput(input, "sort")))
	if sortMode != "newest" {
		sortMode = "relevance"
	}
	limit := clampInt(intInput(input, "limit", 30), 1, 100)
	offset := clampInt(intInput(input, "offset", 0), 0, 100000)

	// Load bounded rows via parameterized SQL queries.
	var chatRows []searchChatRow
	if err := app.DB().NewQuery(`
		SELECT
			id,
			COALESCE(title, '') AS title,
			COALESCE(chat_type, '') AS chat_type,
			COALESCE(jid, '') AS jid,
			COALESCE(participant_names, '') AS participant_names,
			COALESCE(description, '') AS description,
			COALESCE(last_message_preview, '') AS last_message_preview,
			COALESCE(last_message_at, '') AS last_message_at,
			COALESCE(last_seen_at, '') AS last_seen_at,
			COALESCE(updated, '') AS updated,
			COALESCE(created, '') AS created,
			COALESCE(notes, '') AS notes,
			COALESCE(avatar_data, '') AS avatar_data,
			COALESCE(message_count, 0) AS message_count,
			COALESCE(is_archived, 0) AS is_archived
		FROM chats
		ORDER BY last_message_at DESC, last_seen_at DESC, updated DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": globalSearchMaxChats}).All(&chatRows); err != nil {
		return nil, fmt.Errorf("search chats scan: %w", err)
	}

	chatByID := make(map[string]searchChatRow, len(chatRows))
	for _, ch := range chatRows {
		chatByID[ch.ID] = ch
	}

	var contactRows []searchContactRow
	if err := app.DB().NewQuery(`
		SELECT
			id,
			COALESCE(full_name, '') AS full_name,
			COALESCE(push_name, '') AS push_name,
			COALESCE(phone, '') AS phone,
			COALESCE(jid, '') AS jid,
			COALESCE(about, '') AS about,
			COALESCE(notes, '') AS notes,
			COALESCE(avatar_data, '') AS avatar_data,
			COALESCE(last_seen_at, '') AS last_seen_at,
			COALESCE(updated, '') AS updated,
			COALESCE(created, '') AS created
		FROM contacts
		ORDER BY last_seen_at DESC, updated DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": globalSearchMaxContacts}).All(&contactRows); err != nil {
		return nil, fmt.Errorf("search contacts scan: %w", err)
	}

	var messageRows []searchMessageRow
	if err := app.DB().NewQuery(`
		SELECT
			id,
			COALESCE(chat_id, '') AS chat_id,
			COALESCE(sender_contact_id, '') AS sender_contact_id,
			COALESCE(sender_name, '') AS sender_name,
			COALESCE(body, '') AS body,
			COALESCE(quoted_sender, '') AS quoted_sender,
			COALESCE(quoted_body, '') AS quoted_body,
			COALESCE(media_type, '') AS media_type,
			CASE WHEN COALESCE(media_thumb_data, '') != '' THEN 1 ELSE 0 END AS has_thumb,
			COALESCE(sent_at, '') AS sent_at,
			COALESCE(last_seen_at, '') AS last_seen_at,
			COALESCE(created, '') AS created,
			COALESCE(is_from_me, 0) AS is_from_me
		FROM messages
		ORDER BY sent_at DESC, created DESC
		LIMIT {:limit}
	`).Bind(dbx.Params{"limit": globalSearchMaxMessages}).All(&messageRows); err != nil {
		return nil, fmt.Errorf("search messages scan: %w", err)
	}

	// Score base candidates across all 3 entity types (respecting text query,
	// exclusions, inline type:/from:/chat: operators).
	candidates := make([]GlobalSearchHit, 0, 128)

	// 1. Score messages.
	if len(opTypes) == 0 || opTypes["message"] {
		for _, m := range messageRows {
			ch := chatByID[m.ChatID]
			chatTitle := strings.TrimSpace(ch.Title)
			senderName := strings.TrimSpace(m.SenderName)
			if senderName == "" && m.IsFromMe {
				senderName = "You"
			}

			if len(fromFilters) > 0 {
				fromHay := strings.ToLower(strings.TrimSpace(senderName + " " + chatTitle))
				if m.IsFromMe {
					fromHay += " you me"
				}
				if !matchesAllSubstrings(fromHay, fromFilters) {
					continue
				}
			}
			if len(chatFilters) > 0 {
				chatHay := strings.ToLower(strings.TrimSpace(chatTitle + " " + ch.ParticipantNames + " " + ch.JID))
				if !matchesAllSubstrings(chatHay, chatFilters) {
					continue
				}
			}

			fields := []mirror.ScoredField{
				{Name: "body", Text: m.Body, Weight: 3.0},
				{Name: "sender_name", Text: senderName, Weight: 2.0},
				{Name: "chat_title", Text: chatTitle, Weight: 1.8},
				{Name: "quoted_body", Text: m.QuotedBody, Weight: 1.6},
				{Name: "quoted_sender", Text: m.QuotedSender, Weight: 1.0},
				{Name: "media_type", Text: m.MediaType, Weight: 0.9},
			}
			score, ok, matchedFields := mirror.ScoreTextFields(pq, fields)
			if !ok {
				continue
			}

			ts := firstNonEmptyStr(m.SentAt, m.LastSeenAt, m.Created)
			score += mirror.RecencyScoreBoost(ts, now)

			snippetSrc := chooseBestSnippetSource(pq.HighlightTerms, m.Body, m.QuotedBody)
			if snippetSrc == "" && m.MediaType != "" {
				snippetSrc = "[" + m.MediaType + "]"
			}
			snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)

			title := chatTitle
			if title == "" {
				title = firstNonEmptyStr(senderName, "Message")
			}
			subtitle := senderName
			if subtitle == "" {
				subtitle = "Contact"
			}
			if m.IsFromMe && !strings.EqualFold(subtitle, "You") {
				subtitle = subtitle + " (You)"
			}

			hasMedia := strings.TrimSpace(m.MediaType) != "" || m.HasThumb
			if matchedFields == nil {
				matchedFields = []string{}
			}
			href := "#/messages/" + url.PathEscape(m.ID)
			if m.ChatID != "" {
				href = "#/chats/" + url.PathEscape(m.ChatID) + "?msg=" + url.QueryEscape(m.ID)
			}

			candidates = append(candidates, GlobalSearchHit{
				Type:            "message",
				ID:              m.ID,
				Title:           title,
				Subtitle:        subtitle,
				Snippet:         snippet,
				Timestamp:       ts,
				Score:           score,
				MatchedFields:   matchedFields,
				EchoHref:        href,
				RefreshPath:     RefreshPathForResource("message", m.ID),
				ChatID:          m.ChatID,
				ChatTitle:       chatTitle,
				ChatType:        ch.ChatType,
				SenderName:      senderName,
				SenderContactID: m.SenderContactID,
				MediaType:       m.MediaType,
				HasMedia:        hasMedia,
				IsFromMe:        m.IsFromMe,
				HasNote:         false,
				IsArchived:      ch.IsArchived,
				MessageCount:    0,
			})
		}
	}

	// 2. Score chats.
	if len(opTypes) == 0 || opTypes["chat"] {
		for _, ch := range chatRows {
			if len(fromFilters) > 0 {
				fromHay := strings.ToLower(strings.TrimSpace(ch.Title + " " + ch.ParticipantNames + " " + ch.JID))
				if !matchesAllSubstrings(fromHay, fromFilters) {
					continue
				}
			}
			if len(chatFilters) > 0 {
				chatHay := strings.ToLower(strings.TrimSpace(ch.Title + " " + ch.ParticipantNames + " " + ch.JID))
				if !matchesAllSubstrings(chatHay, chatFilters) {
					continue
				}
			}

			fields := []mirror.ScoredField{
				{Name: "title", Text: ch.Title, Weight: 3.5},
				{Name: "notes", Text: ch.Notes, Weight: 2.5},
				{Name: "participant_names", Text: ch.ParticipantNames, Weight: 2.0},
				{Name: "description", Text: ch.Description, Weight: 1.8},
				{Name: "last_message_preview", Text: ch.LastMessagePreview, Weight: 1.5},
				{Name: "jid", Text: ch.JID, Weight: 1.0},
			}
			score, ok, matchedFields := mirror.ScoreTextFields(pq, fields)
			if !ok {
				continue
			}

			ts := firstNonEmptyStr(ch.LastMessageAt, ch.LastSeenAt, ch.Updated, ch.Created)
			score += mirror.RecencyScoreBoost(ts, now)

			snippetSrc := chooseBestSnippetSource(pq.HighlightTerms, ch.Notes, ch.LastMessagePreview, ch.Description, ch.ParticipantNames)
			snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)

			title := firstNonEmptyStr(ch.Title, ch.JID, "Untitled Chat")
			subtitleParts := []string{}
			if ch.ChatType != "" {
				subtitleParts = append(subtitleParts, strings.ToUpper(ch.ChatType[:1])+ch.ChatType[1:])
			}
			if ch.MessageCount > 0 {
				if ch.MessageCount == 1 {
					subtitleParts = append(subtitleParts, "1 message")
				} else {
					subtitleParts = append(subtitleParts, fmt.Sprintf("%d messages", ch.MessageCount))
				}
			}
			if ch.ParticipantNames != "" {
				subtitleParts = append(subtitleParts, ch.ParticipantNames)
			}

			if matchedFields == nil {
				matchedFields = []string{}
			}
			candidates = append(candidates, GlobalSearchHit{
				Type:          "chat",
				ID:            ch.ID,
				Title:         title,
				Subtitle:      strings.Join(subtitleParts, " · "),
				Snippet:       snippet,
				Timestamp:     ts,
				Score:         score,
				MatchedFields: matchedFields,
				EchoHref:      "#/chats/" + url.PathEscape(ch.ID),
				RefreshPath:   RefreshPathForResource("chat", ch.ID),
				AvatarData:    ch.AvatarData,
				ChatID:        ch.ID,
				ChatTitle:     title,
				ChatType:      ch.ChatType,
				HasMedia:      false,
				IsFromMe:      false,
				HasNote:       strings.TrimSpace(ch.Notes) != "",
				IsArchived:    ch.IsArchived,
				MessageCount:  ch.MessageCount,
			})
		}
	}

	// 3. Score contacts (skipped when `chat:` operator is set).
	if (len(opTypes) == 0 || opTypes["contact"]) && len(chatFilters) == 0 {
		for _, c := range contactRows {
			if len(fromFilters) > 0 {
				fromHay := strings.ToLower(strings.TrimSpace(c.FullName + " " + c.PushName + " " + c.Phone + " " + c.JID))
				if !matchesAllSubstrings(fromHay, fromFilters) {
					continue
				}
			}

			fields := []mirror.ScoredField{
				{Name: "full_name", Text: c.FullName, Weight: 3.5},
				{Name: "push_name", Text: c.PushName, Weight: 2.8},
				{Name: "notes", Text: c.Notes, Weight: 2.5},
				{Name: "phone", Text: c.Phone, Weight: 2.4},
				{Name: "about", Text: c.About, Weight: 1.8},
				{Name: "jid", Text: c.JID, Weight: 1.2},
			}
			score, ok, matchedFields := mirror.ScoreTextFields(pq, fields)
			if !ok {
				continue
			}

			ts := firstNonEmptyStr(c.LastSeenAt, c.Updated, c.Created)
			score += mirror.RecencyScoreBoost(ts, now)

			title := firstNonEmptyStr(c.FullName, c.PushName, c.Phone, c.JID, "Unnamed Contact")
			subtitleParts := []string{}
			if c.PushName != "" && !strings.EqualFold(c.PushName, title) {
				subtitleParts = append(subtitleParts, "~"+c.PushName)
			}
			if c.Phone != "" && c.Phone != title {
				subtitleParts = append(subtitleParts, c.Phone)
			}
			if len(subtitleParts) == 0 && c.JID != "" && c.JID != title {
				subtitleParts = append(subtitleParts, c.JID)
			}
			subtitle := strings.Join(subtitleParts, " · ")

			snippetSrc := chooseBestSnippetSource(pq.HighlightTerms, c.Notes, c.About, subtitle)
			snippet := mirror.BuildCenteredSnippet(snippetSrc, pq.HighlightTerms, 220)

			if matchedFields == nil {
				matchedFields = []string{}
			}
			candidates = append(candidates, GlobalSearchHit{
				Type:          "contact",
				ID:            c.ID,
				Title:         title,
				Subtitle:      subtitle,
				Snippet:       snippet,
				Timestamp:     ts,
				Score:         score,
				MatchedFields: matchedFields,
				EchoHref:      "#/contacts/" + url.PathEscape(c.ID),
				RefreshPath:   RefreshPathForResource("contact", c.ID),
				AvatarData:    c.AvatarData,
				HasMedia:      false,
				IsFromMe:      false,
				HasNote:       strings.TrimSpace(c.Notes) != "",
				IsArchived:    false,
				MessageCount:  0,
			})
		}
	}

	matchesAttrs := func(h GlobalSearchHit) bool {
		if withNotes && !h.HasNote {
			return false
		}
		if withMedia && !h.HasMedia {
			return false
		}
		if fromMe && !h.IsFromMe {
			return false
		}
		if archivedOnly && !h.IsArchived {
			return false
		}
		return true
	}
	matchesParamTypes := func(h GlobalSearchHit) bool {
		if len(paramTypes) == 0 {
			return true
		}
		return paramTypes[h.Type]
	}

	// Compute live facet counts.
	typeCounts := map[string]int{"message": 0, "chat": 0, "contact": 0}
	dateCounts := map[string]int{"7d": 0, "30d": 0, "90d": 0, "365d": 0}
	var attrFacets GlobalSearchAttributeFacets

	filtered := make([]GlobalSearchHit, 0, len(candidates))
	for _, h := range candidates {
		inDate := mirror.MatchesDateWindow(h.Timestamp, dateWindow, now)
		inAttrs := matchesAttrs(h)
		inType := matchesParamTypes(h)

		// Type facets: respect date + attributes, ignore active type pills.
		if inDate && inAttrs {
			typeCounts[h.Type]++
		}
		// Date facets: respect type + attributes, ignore active date window.
		if inType && inAttrs {
			for _, w := range []string{"7d", "30d", "90d", "365d"} {
				if mirror.MatchesDateWindow(h.Timestamp, w, now) {
					dateCounts[w]++
				}
			}
		}
		// Attribute facets: respect type + date.
		if inType && inDate {
			if h.HasNote {
				attrFacets.WithNotes++
			}
			if h.HasMedia {
				attrFacets.WithMedia++
			}
			if h.IsFromMe {
				attrFacets.FromMe++
			}
			if h.IsArchived {
				attrFacets.Archived++
			}
		}

		if inType && inDate && inAttrs {
			filtered = append(filtered, h)
		}
	}

	sort.SliceStable(filtered, func(i, j int) bool {
		if sortMode == "newest" {
			if filtered[i].Timestamp != filtered[j].Timestamp {
				return filtered[i].Timestamp > filtered[j].Timestamp
			}
			return filtered[i].Score > filtered[j].Score
		}
		if filtered[i].Score != filtered[j].Score {
			return filtered[i].Score > filtered[j].Score
		}
		return filtered[i].Timestamp > filtered[j].Timestamp
	})

	total := len(filtered)
	start := offset
	if start > total {
		start = total
	}
	end := start + limit
	if end > total {
		end = total
	}
	pageHits := filtered[start:end]
	if pageHits == nil {
		pageHits = []GlobalSearchHit{}
	}

	highlightTerms := pq.HighlightTerms
	if highlightTerms == nil {
		highlightTerms = []string{}
	}

	return GlobalSearchResponse{
		Query:          pq.Raw,
		TookMS:         time.Since(started).Milliseconds(),
		Total:          total,
		HasMore:        end < total,
		HighlightTerms: highlightTerms,
		Hits:           pageHits,
		Facets: GlobalSearchFacets{
			Types: []GlobalSearchFacetBucket{
				{Value: "message", Label: "Messages", Count: typeCounts["message"]},
				{Value: "chat", Label: "Chats", Count: typeCounts["chat"]},
				{Value: "contact", Label: "Contacts", Count: typeCounts["contact"]},
			},
			Dates: []GlobalSearchFacetBucket{
				{Value: "7d", Label: "Last 7 days", Count: dateCounts["7d"]},
				{Value: "30d", Label: "Last 30 days", Count: dateCounts["30d"]},
				{Value: "90d", Label: "Last 90 days", Count: dateCounts["90d"]},
				{Value: "365d", Label: "Last year", Count: dateCounts["365d"]},
			},
			Attributes: attrFacets,
		},
	}, nil
}

func normalizeSearchEntityType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "message", "messages", "msg", "msgs":
		return "message"
	case "chat", "chats", "dm", "dms", "group", "groups":
		return "chat"
	case "contact", "contacts", "person", "people":
		return "contact"
	default:
		return ""
	}
}

func normalizeDateWindow(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "7d", "30d", "90d", "365d":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "all"
	}
}

func chooseBestSnippetSource(highlightTerms []string, candidates ...string) string {
	if len(highlightTerms) > 0 {
		for _, c := range candidates {
			trimmed := strings.TrimSpace(c)
			if trimmed == "" {
				continue
			}
			low := strings.ToLower(trimmed)
			for _, term := range highlightTerms {
				if term != "" && strings.Contains(low, strings.ToLower(term)) {
					return trimmed
				}
			}
		}
	}
	for _, c := range candidates {
		if trimmed := strings.TrimSpace(c); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func lowerTrimSlice(vals []string) []string {
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if t := strings.ToLower(strings.TrimSpace(v)); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func matchesAllSubstrings(haystackLower string, needles []string) bool {
	for _, n := range needles {
		if n != "" && !strings.Contains(haystackLower, n) {
			return false
		}
	}
	return true
}

func boolInput(m map[string]any, key string) bool {
	v, ok := m[key]
	if !ok || v == nil {
		return false
	}
	switch b := v.(type) {
	case bool:
		return b
	case string:
		low := strings.ToLower(strings.TrimSpace(b))
		return low == "true" || low == "1" || low == "yes"
	case float64:
		return b != 0
	case int:
		return b != 0
	default:
		return false
	}
}

func stringSliceInput(m map[string]any, key string) []string {
	v, ok := m[key]
	if !ok || v == nil {
		return nil
	}
	switch s := v.(type) {
	case []string:
		return s
	case []any:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if str, ok := item.(string); ok && strings.TrimSpace(str) != "" {
				out = append(out, str)
			}
		}
		return out
	case string:
		if strings.TrimSpace(s) == "" {
			return nil
		}
		return strings.Split(s, ",")
	default:
		return nil
	}
}
