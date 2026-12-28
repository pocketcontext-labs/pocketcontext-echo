package echoruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// EnrichmentKind identifies one category of incomplete WhatsApp archive data
// eligible for opt-in browser Autopilot backfill.
type EnrichmentKind string

const (
	EnrichmentKindChats    EnrichmentKind = "chats"
	EnrichmentKindHistory  EnrichmentKind = "history"
	EnrichmentKindContacts EnrichmentKind = "contacts"
	EnrichmentKindGroups   EnrichmentKind = "groups"
	EnrichmentKindArchived EnrichmentKind = "archived"
)

// shallowChatMessageThreshold marks chats with fewer than this many messages as
// eligible for read-only scroll-up history backfill.
const shallowChatMessageThreshold = 30

// EnrichmentItem is a minimal, strictly PII-free hint returned by
// GET /api/ingest/enrichment-queue for the Chrome extension Autopilot.
// Chat titles are hashed with SHA-256 so write-only ingest tokens can never read
// contact names, phone numbers, JIDs, or message contents.
type EnrichmentItem struct {
	Key       string         `json:"key"`
	Kind      EnrichmentKind `json:"kind"`
	TitleHash string         `json:"title_hash"`
	ChatType  string         `json:"chat_type"`
	Priority  int            `json:"priority"`
}

// EnrichmentQueueResponse summarizes pending enrichment hints, per-kind totals,
// and user-requested priority refresh jobs (all strictly PII-free).
type EnrichmentQueueResponse struct {
	Items            []EnrichmentItem     `json:"items"`
	Counts           map[string]int       `json:"counts"`
	PendingRefreshes []PendingRefreshHint `json:"pending_refreshes"`
}

type enrichmentCandidate struct {
	item   EnrichmentItem
	sortAt string
}

// TitleHash returns the lowercase hex SHA-256 digest of a normalized chat title.
// The Chrome extension computes the exact same hash locally on visible sidebar rows
// to prioritize missing chats without the server ever returning PII.
func TitleHash(title string) string {
	norm := strings.ToLower(normalizeWhitespace(title))
	if norm == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:])
}

// ParseEnrichmentKinds parses a comma-separated kinds query param.
// An empty input selects all four supported kinds.
func ParseEnrichmentKinds(raw string) map[EnrichmentKind]bool {
	all := map[EnrichmentKind]bool{
		EnrichmentKindChats:    true,
		EnrichmentKindHistory:  true,
		EnrichmentKindContacts: true,
		EnrichmentKindGroups:   true,
		EnrichmentKindArchived: true,
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return all
	}
	out := map[EnrichmentKind]bool{}
	for _, part := range strings.Split(trimmed, ",") {
		switch EnrichmentKind(strings.ToLower(strings.TrimSpace(part))) {
		case EnrichmentKindChats:
			out[EnrichmentKindChats] = true
		case EnrichmentKindHistory:
			out[EnrichmentKindHistory] = true
		case EnrichmentKindContacts:
			out[EnrichmentKindContacts] = true
		case EnrichmentKindGroups:
			out[EnrichmentKindGroups] = true
		case EnrichmentKindArchived:
			out[EnrichmentKindArchived] = true
		}
	}
	return out
}

// BuildEnrichmentQueue queries SQLite for chats, history, contacts, and groups that
// need backfill, returning only opaque SHA-256 title hashes and aggregate counts (never PII).
func BuildEnrichmentQueue(app core.App, kinds map[EnrichmentKind]bool, limit int) (*EnrichmentQueueResponse, error) {
	if limit <= 0 {
		limit = 25
	}
	if limit > 100 {
		limit = 100
	}
	if len(kinds) == 0 {
		return &EnrichmentQueueResponse{
			Items: []EnrichmentItem{},
			Counts: map[string]int{
				string(EnrichmentKindChats):    0,
				string(EnrichmentKindHistory):  0,
				string(EnrichmentKindContacts): 0,
				string(EnrichmentKindGroups):   0,
				string(EnrichmentKindArchived): 0,
			},
			PendingRefreshes: ListPendingRefreshHints(app),
		}, nil
	}

	unopenedChats, err := collectUnopenedChatEnrichments(app)
	if err != nil {
		return nil, err
	}
	shallowHistory, err := collectShallowHistoryEnrichments(app)
	if err != nil {
		return nil, err
	}
	incompleteContacts, err := collectIncompleteContactEnrichments(app)
	if err != nil {
		return nil, err
	}
	incompleteGroups, err := collectIncompleteGroupEnrichments(app)
	if err != nil {
		return nil, err
	}
	unopenedArchived, err := collectArchivedChatEnrichments(app)
	if err != nil {
		return nil, err
	}

	counts := map[string]int{
		string(EnrichmentKindChats):    len(unopenedChats),
		string(EnrichmentKindHistory):  len(shallowHistory),
		string(EnrichmentKindContacts): len(incompleteContacts),
		string(EnrichmentKindGroups):   len(incompleteGroups),
		string(EnrichmentKindArchived): len(unopenedArchived),
	}

	var combined []enrichmentCandidate
	if kinds[EnrichmentKindChats] {
		combined = append(combined, unopenedChats...)
	}
	if kinds[EnrichmentKindHistory] {
		combined = append(combined, shallowHistory...)
	}
	if kinds[EnrichmentKindContacts] {
		combined = append(combined, incompleteContacts...)
	}
	if kinds[EnrichmentKindGroups] {
		combined = append(combined, incompleteGroups...)
	}
	if kinds[EnrichmentKindArchived] {
		combined = append(combined, unopenedArchived...)
	}

	sort.Slice(combined, func(i, j int) bool {
		if combined[i].item.Priority != combined[j].item.Priority {
			return combined[i].item.Priority > combined[j].item.Priority
		}
		if combined[i].sortAt != combined[j].sortAt {
			return combined[i].sortAt > combined[j].sortAt
		}
		return combined[i].item.Key < combined[j].item.Key
	})

	items := make([]EnrichmentItem, 0, min(limit, len(combined)))
	seenHashes := map[string]bool{}
	for _, cand := range combined {
		if seenHashes[cand.item.TitleHash] {
			continue
		}
		seenHashes[cand.item.TitleHash] = true
		items = append(items, cand.item)
		if len(items) >= limit {
			break
		}
	}

	return &EnrichmentQueueResponse{
		Items:            items,
		Counts:           counts,
		PendingRefreshes: ListPendingRefreshHints(app),
	}, nil
}

// collectUnopenedChatEnrichments finds active (non-archived) chats with 0 captured messages.
func collectUnopenedChatEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	sql := `SELECT
		COALESCE(title, '') AS title,
		COALESCE(chat_type, 'dm') AS chat_type,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM chats
		WHERE COALESCE(message_count, 0) = 0
		  AND COALESCE(is_archived, 0) = 0
		  AND TRIM(COALESCE(title, '')) != ''
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	return buildCandidates(rows, EnrichmentKindChats, 100), nil
}

// collectArchivedChatEnrichments finds archived chats with 0 captured messages.
func collectArchivedChatEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	sql := `SELECT
		COALESCE(title, '') AS title,
		COALESCE(chat_type, 'dm') AS chat_type,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM chats
		WHERE COALESCE(is_archived, 0) = 1
		  AND COALESCE(message_count, 0) = 0
		  AND TRIM(COALESCE(title, '')) != ''
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	return buildCandidates(rows, EnrichmentKindArchived, 90), nil
}

// collectShallowHistoryEnrichments finds chats with only a shallow viewport of messages
// (1..29 messages) eligible for scroll-up history backfill.
func collectShallowHistoryEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	sql := `SELECT
		COALESCE(title, '') AS title,
		COALESCE(chat_type, 'dm') AS chat_type,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM chats
		WHERE COALESCE(message_count, 0) > 0
		  AND COALESCE(message_count, 0) < 30
		  AND TRIM(COALESCE(title, '')) != ''
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	return buildCandidates(rows, EnrichmentKindHistory, 80), nil
}

// collectIncompleteContactEnrichments finds DM chats missing contact phone or about bio.
func collectIncompleteContactEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	sql := `SELECT
		COALESCE(ch.title, '') AS title,
		COALESCE(ch.chat_type, 'dm') AS chat_type,
		COALESCE(ch.last_message_at, '') AS last_message_at,
		COALESCE(ch.last_seen_at, '') AS last_seen_at
		FROM chats ch
		WHERE TRIM(COALESCE(ch.title, '')) != ''
		  AND COALESCE(ch.chat_type, 'dm') = 'dm'
		  AND NOT EXISTS (
			SELECT 1 FROM contacts co
			WHERE (
				(TRIM(COALESCE(ch.jid, '')) != '' AND co.jid = ch.jid)
				OR LOWER(TRIM(COALESCE(co.full_name, ''))) = LOWER(TRIM(ch.title))
			)
			AND TRIM(COALESCE(co.phone, '')) != ''
			AND TRIM(COALESCE(co.about, '')) != ''
		  )
		ORDER BY ch.last_message_at DESC, ch.last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	return buildCandidates(rows, EnrichmentKindContacts, 70), nil
}

// collectIncompleteGroupEnrichments finds group chats missing a description.
func collectIncompleteGroupEnrichments(app core.App) ([]enrichmentCandidate, error) {
	var rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	}
	sql := `SELECT
		COALESCE(title, '') AS title,
		COALESCE(chat_type, 'group') AS chat_type,
		COALESCE(last_message_at, '') AS last_message_at,
		COALESCE(last_seen_at, '') AS last_seen_at
		FROM chats
		WHERE TRIM(COALESCE(title, '')) != ''
		  AND COALESCE(chat_type, 'dm') = 'group'
		  AND TRIM(COALESCE(description, '')) = ''
		ORDER BY last_message_at DESC, last_seen_at DESC
		LIMIT 250`
	if err := app.DB().NewQuery(sql).All(&rows); err != nil {
		return nil, err
	}
	return buildCandidates(rows, EnrichmentKindGroups, 65), nil
}

func buildCandidates(
	rows []struct {
		Title         string `db:"title"`
		ChatType      string `db:"chat_type"`
		LastMessageAt string `db:"last_message_at"`
		LastSeenAt    string `db:"last_seen_at"`
	},
	kind EnrichmentKind,
	priority int,
) []enrichmentCandidate {
	out := make([]enrichmentCandidate, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		hash := TitleHash(r.Title)
		if hash == "" || seen[hash] {
			continue
		}
		seen[hash] = true
		ct := strings.ToLower(strings.TrimSpace(r.ChatType))
		if ct == "" {
			ct = "dm"
		}
		sortAt := r.LastMessageAt
		if sortAt == "" {
			sortAt = r.LastSeenAt
		}
		out = append(out, enrichmentCandidate{
			item: EnrichmentItem{
				Key:       string(kind) + ":" + hash[:16],
				Kind:      kind,
				TitleHash: hash,
				ChatType:  ct,
				Priority:  priority,
			},
			sortAt: sortAt,
		})
	}
	return out
}
