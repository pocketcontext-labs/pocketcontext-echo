package echoruntime

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
	"time"
	"unicode"
)

const idAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789"

// RecordID derives a deterministic 15-character PocketBase-compatible record ID
// from a collection name and natural key.
func RecordID(collection, naturalKey string) string {
	sum := sha256.Sum256([]byte(collection + "\x00" + naturalKey))
	var b strings.Builder
	b.Grow(15)
	for i := 0; i < 15; i++ {
		b.WriteByte(idAlphabet[int(sum[i])%len(idAlphabet)])
	}
	return b.String()
}

var jidPattern = regexp.MustCompile(`^[a-z0-9._+-]+@[a-z0-9.-]+$`)

// NormalizeJID canonicalizes WhatsApp JIDs (e.g. 393401234567@c.us, 120363...@g.us).
func NormalizeJID(raw string) string {
	s := strings.ToLower(strings.TrimSpace(cleanInvisible(raw)))
	if s == "" {
		return ""
	}
	if strings.HasSuffix(s, "@s.whatsapp.net") {
		s = strings.TrimSuffix(s, "@s.whatsapp.net") + "@c.us"
	}
	if !jidPattern.MatchString(s) {
		return ""
	}
	return s
}

// IsGroupJID reports whether a normalized JID represents a WhatsApp group.
func IsGroupJID(jid string) bool {
	return strings.HasSuffix(NormalizeJID(jid), "@g.us")
}

// IsBroadcastJID reports whether a normalized JID represents a broadcast list or status.
func IsBroadcastJID(jid string) bool {
	j := NormalizeJID(jid)
	return strings.HasSuffix(j, "@broadcast") || strings.HasSuffix(j, "@newsletter")
}

// NormalizePhone trims and collapses a phone number while keeping a leading '+'.
func NormalizePhone(raw string) string {
	s := strings.TrimSpace(cleanInvisible(raw))
	if s == "" {
		return ""
	}
	hasPlus := strings.HasPrefix(s, "+")
	var digits strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		}
	}
	d := digits.String()
	if len(d) < 7 || len(d) > 16 {
		return ""
	}
	if hasPlus {
		return "+" + d
	}
	return "+" + d
}

// PhoneDigits extracts raw digits from a phone string or personal JID (e.g. 393401234567@c.us).
func PhoneDigits(raw string) string {
	s := strings.TrimSpace(cleanInvisible(raw))
	if idx := strings.IndexByte(s, '@'); idx > 0 {
		s = s[:idx]
	}
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	d := b.String()
	if len(d) < 7 || len(d) > 16 {
		return ""
	}
	return d
}

// PhoneFromJID extracts a formatted "+digits" phone number from a personal @c.us JID.
func PhoneFromJID(jid string) string {
	j := NormalizeJID(jid)
	if !strings.HasSuffix(j, "@c.us") {
		return ""
	}
	d := PhoneDigits(j)
	if d == "" {
		return ""
	}
	return "+" + d
}

// SlugTitle produces a stable lowercase slug for chat titles or contact names.
// When the input has no alphanumeric characters (e.g. emoji-only group names),
// it hashes the trimmed input so distinct names never collide.
func SlugTitle(raw string) string {
	cleaned := strings.TrimSpace(cleanInvisible(raw))
	if cleaned == "" {
		return ""
	}
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(cleaned) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if slug == "" {
		sum := sha256.Sum256([]byte(cleaned))
		return "u-" + hex.EncodeToString(sum[:8])
	}
	if len(slug) > 96 {
		sum := sha256.Sum256([]byte(cleaned))
		return slug[:80] + "-" + hex.EncodeToString(sum[:6])
	}
	return slug
}

// CanonicalChatKey returns the canonical key for a chat: "jid:<jid>" when a valid
// JID is present, otherwise "title:<slug>".
func CanonicalChatKey(jid, title string) string {
	if j := NormalizeJID(jid); j != "" {
		return "jid:" + j
	}
	if slug := SlugTitle(title); slug != "" {
		return "title:" + slug
	}
	return ""
}

// CanonicalContactKey returns the canonical natural key for a contact.
func CanonicalContactKey(jid, phone, name string) string {
	if j := NormalizeJID(jid); j != "" && !IsGroupJID(j) && !IsBroadcastJID(j) {
		return "jid:" + j
	}
	if d := PhoneDigits(phone); d != "" {
		return "phone:" + d
	}
	if slug := SlugTitle(name); slug != "" {
		return "name:" + slug
	}
	return ""
}

// NormalizeChatType returns one of dm, group, community, or broadcast.
func NormalizeChatType(raw, jid, participants string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "dm", "direct", "private":
		return "dm"
	case "group":
		return "group"
	case "community":
		return "community"
	case "broadcast", "channel", "newsletter":
		return "broadcast"
	}
	if IsGroupJID(jid) {
		return "group"
	}
	if IsBroadcastJID(jid) {
		return "broadcast"
	}
	if strings.Contains(participants, ",") {
		return "group"
	}
	return "dm"
}

// NormalizeTimestamp parses ISO-8601 / RFC3339 timestamps into UTC RFC3339.
// Returns ("", "") if unparseable or empty.
func NormalizeTimestamp(raw string) (string, string) {
	s := strings.TrimSpace(cleanInvisible(raw))
	if s == "" {
		return "", ""
	}
	layouts := []struct {
		layout    string
		precision string
	}{
		{time.RFC3339Nano, "second"},
		{time.RFC3339, "second"},
		{"2006-01-02 15:04:05Z07:00", "second"},
		{"2006-01-02 15:04:05", "second"},
		{"2006-01-02T15:04:05", "second"},
		{"2006-01-02T15:04Z", "minute"},
		{"2006-01-02T15:04", "minute"},
		{"2006-01-02 15:04", "minute"},
		{"2006-01-02", "day"},
	}
	for _, l := range layouts {
		if t, err := time.Parse(l.layout, s); err == nil {
			return t.UTC().Format(time.RFC3339), l.precision
		}
	}
	return "", ""
}

// MinuteBucket returns "YYYY-MM-DDTHH:MM" from an RFC3339 UTC timestamp for deduplication.
func MinuteBucket(iso string) string {
	if len(iso) >= 16 {
		return iso[:16]
	}
	return iso
}

// MessageContentHash computes a stable dedup key for (chatID, sender, body, minute).
func MessageContentHash(chatID, senderName, body, sentAt string, isFromMe bool) string {
	normBody := normalizeWhitespace(body)
	normSender := strings.ToLower(normalizeWhitespace(senderName))
	if isFromMe && normSender == "" {
		normSender = "me"
	}
	bucket := MinuteBucket(sentAt)
	sum := sha256.Sum256([]byte(chatID + "\x00" + normSender + "\x00" + normBody + "\x00" + bucket))
	return "msg:" + hex.EncodeToString(sum[:16])
}

// MessageBodyMinuteHash computes a looser dedup fingerprint (chatID, body, minute)
// to match messages across DOM capture (which may label outgoing sender as "You")
// and WhatsApp .txt exports (which label outgoing sender with the owner's profile name).
func MessageBodyMinuteHash(chatID, body, sentAt string) string {
	normBody := normalizeWhitespace(body)
	bucket := MinuteBucket(sentAt)
	sum := sha256.Sum256([]byte(chatID + "\x00" + normBody + "\x00" + bucket))
	return hex.EncodeToString(sum[:16])
}

// NormalizeMediaType canonicalizes media indicators.
func NormalizeMediaType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "text", "none":
		return ""
	case "photo", "image", "img", "picture", "gif":
		return "photo"
	case "video", "vid":
		return "video"
	case "audio", "voice", "ptt":
		return "audio"
	case "document", "doc", "file", "pdf":
		return "document"
	case "sticker":
		return "sticker"
	case "contact", "vcard":
		return "contact"
	case "location":
		return "location"
	case "poll":
		return "poll"
	case "call", "video_call", "voice_call":
		return "call"
	default:
		return "media"
	}
}

func normalizeWhitespace(s string) string {
	return strings.Join(strings.Fields(cleanInvisible(s)), " ")
}

func cleanInvisible(s string) string {
	if s == "" {
		return ""
	}
	return strings.Map(func(r rune) rune {
		switch r {
		case '\ufeff', '\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069':
			return -1
		case '\u202f', '\u00a0':
			return ' '
		default:
			return r
		}
	}, s)
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

const (
	maxAvatarDataBytes     = 48 * 1024
	maxMediaThumbDataBytes = 96 * 1024
)

// ValidateAvatarData verifies that raw is a safe, bounded base64 data URI for a
// WebP, JPEG, or PNG image (rejects SVG/HTML/arbitrary schemes). Returns "" if invalid.
func ValidateAvatarData(raw string) string {
	return validateImageDataURI(raw, maxAvatarDataBytes)
}

// ValidateMediaThumbData verifies that raw is a safe, bounded base64 data URI for a
// WebP, JPEG, or PNG message thumbnail (<= 96 KiB).
func ValidateMediaThumbData(raw string) string {
	return validateImageDataURI(raw, maxMediaThumbDataBytes)
}

func validateImageDataURI(raw string, maxBytes int) string {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > maxBytes {
		return ""
	}
	var payload string
	switch {
	case strings.HasPrefix(s, "data:image/webp;base64,"):
		payload = strings.TrimPrefix(s, "data:image/webp;base64,")
	case strings.HasPrefix(s, "data:image/jpeg;base64,"):
		payload = strings.TrimPrefix(s, "data:image/jpeg;base64,")
	case strings.HasPrefix(s, "data:image/png;base64,"):
		payload = strings.TrimPrefix(s, "data:image/png;base64,")
	default:
		return ""
	}
	if len(payload) < 16 {
		return ""
	}
	for i := 0; i < len(payload); i++ {
		c := payload[i]
		ok := (c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '+' || c == '/' || c == '='
		if !ok {
			return ""
		}
	}
	return s
}

func truncateText(s string, maxRunes int) string {
	s = strings.TrimSpace(cleanInvisible(s))
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}
