package echoruntime

import (
	"errors"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// ParsedExport holds the normalized chat and messages parsed from a WhatsApp .txt export.
type ParsedExport struct {
	ChatTitle        string
	ChatType         string
	ParticipantNames []string
	Messages         []IngestMessage
	SystemLines      int
}

// Match iOS: [27/12/2026, 14:22:10] rest  or  [12/27/26, 2:22:10 PM] rest
var iosLineRe = regexp.MustCompile(`^\[(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?\]\s+(.*)$`)

// Match Android: 27/12/2026, 14:22 - rest  or  12/27/26, 2:22 PM - rest  or  2026-12-27, 14:22 - rest
var androidLineRe = regexp.MustCompile(`^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?\s*[-–—]\s+(.*)$`)

type rawExportLine struct {
	a, b, c   int
	hour      int
	min       int
	sec       int
	hasSec    bool
	ampm      string
	rest      string
	isBracket bool
}

// InferChatTitleFromFilename extracts the chat title from official WhatsApp export filenames
// (e.g. "WhatsApp Chat with Ada Lovelace.txt" -> "Ada Lovelace").
func InferChatTitleFromFilename(filename, fallback string) string {
	if explicit := truncateText(fallback, 240); explicit != "" {
		return explicit
	}
	base := strings.TrimSpace(filepath.Base(filename))
	if base == "" || base == "." || base == "/" {
		return "WhatsApp Chat"
	}
	ext := filepath.Ext(base)
	if strings.EqualFold(ext, ".txt") {
		base = strings.TrimSuffix(base, ext)
	}
	base = strings.TrimSpace(cleanInvisible(base))
	prefixes := []string{
		"WhatsApp Chat with ",
		"WhatsApp Chat - ",
		"Chat WhatsApp con ",
		"Chat de WhatsApp con ",
		"Conversa do WhatsApp com ",
		"WhatsApp-Chat mit ",
		"Discussion WhatsApp avec ",
	}
	lower := strings.ToLower(base)
	for _, p := range prefixes {
		if strings.HasPrefix(lower, strings.ToLower(p)) {
			base = strings.TrimSpace(base[len(p):])
			break
		}
	}
	if base == "" || strings.EqualFold(base, "_chat") || strings.EqualFold(base, "chat") {
		return "WhatsApp Chat"
	}
	return truncateText(base, 240)
}

// ParseWhatsAppExport parses official iOS and Android WhatsApp exported .txt files.
func ParseWhatsAppExport(text, filename, explicitChatTitle, myName string) (ParsedExport, error) {
	if strings.TrimSpace(text) == "" {
		return ParsedExport{}, errors.New("chat export text is empty")
	}

	title := InferChatTitleFromFilename(filename, explicitChatTitle)
	myNameNorm := strings.ToLower(strings.TrimSpace(cleanInvisible(myName)))

	rawLines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	parsed := make([]rawExportLine, 0, len(rawLines))
	lineIndex := make([]int, 0, len(rawLines))

	// First pass: detect all timestamped headers to disambiguate DMY vs MDY date order.
	hasFirstGT12 := false
	hasSecondGT12 := false
	hasYMD := false
	hasAMPM := false
	hasTwoDigitYear := false

	for idx, raw := range rawLines {
		cleaned := strings.TrimLeft(cleanInvisible(raw), " \t")
		var m []string
		isBracket := false
		if m = iosLineRe.FindStringSubmatch(cleaned); m != nil {
			isBracket = true
		} else if m = androidLineRe.FindStringSubmatch(cleaned); m != nil {
			isBracket = false
		}
		if m == nil {
			continue
		}
		a, _ := strconv.Atoi(m[1])
		b, _ := strconv.Atoi(m[2])
		c, _ := strconv.Atoi(m[3])
		hour, _ := strconv.Atoi(m[4])
		min, _ := strconv.Atoi(m[5])
		sec := 0
		hasSec := m[6] != ""
		if hasSec {
			sec, _ = strconv.Atoi(m[6])
		}
		ampm := strings.ToUpper(strings.TrimSpace(m[7]))

		if a >= 1000 {
			hasYMD = true
		} else {
			if a > 12 {
				hasFirstGT12 = true
			}
			if b > 12 {
				hasSecondGT12 = true
			}
			if c < 100 {
				hasTwoDigitYear = true
			}
		}
		if ampm != "" {
			hasAMPM = true
		}
		parsed = append(parsed, rawExportLine{
			a: a, b: b, c: c,
			hour: hour, min: min, sec: sec, hasSec: hasSec,
			ampm: ampm, rest: m[8], isBracket: isBracket,
		})
		lineIndex = append(lineIndex, idx)
	}

	if len(parsed) == 0 {
		return ParsedExport{}, errors.New("no WhatsApp export message timestamps found")
	}

	// Determine date order.
	dateOrder := "dmy"
	if hasYMD {
		dateOrder = "ymd"
	} else if hasSecondGT12 && !hasFirstGT12 {
		dateOrder = "mdy"
	} else if hasFirstGT12 && !hasSecondGT12 {
		dateOrder = "dmy"
	} else if hasAMPM && hasTwoDigitYear {
		// US WhatsApp exports default to M/D/YY, h:mm AM/PM.
		dateOrder = "mdy"
	}

	var result ParsedExport
	result.ChatTitle = title
	participantsSet := map[string]bool{}
	var participants []string

	for i, entry := range parsed {
		startLine := lineIndex[i]
		endLine := len(rawLines)
		if i+1 < len(parsed) {
			endLine = lineIndex[i+1]
		}

		// Attach multi-line continuations.
		fullRest := entry.rest
		for j := startLine + 1; j < endLine; j++ {
			cont := cleanInvisible(rawLines[j])
			if strings.TrimSpace(cont) == "" && j == endLine-1 {
				continue
			}
			fullRest += "\n" + cont
		}
		fullRest = strings.TrimRight(fullRest, "\n")

		// System notices lack a "Sender: body" separator.
		colonIdx := strings.Index(fullRest, ": ")
		if colonIdx <= 0 {
			result.SystemLines++
			continue
		}
		sender := strings.TrimSpace(cleanInvisible(fullRest[:colonIdx]))
		body := strings.TrimSpace(cleanInvisible(fullRest[colonIdx+2:]))
		if sender == "" || isSystemNoticeBody(body) {
			result.SystemLines++
			continue
		}

		sentAt, prec := buildExportTimestamp(entry, dateOrder)
		mediaType, cleanedBody := detectExportMedia(body)

		isFromMe := false
		senderLow := strings.ToLower(sender)
		if senderLow == "you" || senderLow == "me" || (myNameNorm != "" && senderLow == myNameNorm) {
			isFromMe = true
		}

		if !participantsSet[sender] {
			participantsSet[sender] = true
			participants = append(participants, sender)
		}

		result.Messages = append(result.Messages, IngestMessage{
			ChatTitle:     title,
			SenderName:    sender,
			Body:          cleanedBody,
			MediaType:     mediaType,
			SentAt:        sentAt,
			SentPrecision: prec,
			IsFromMe:      isFromMe,
			Source:        "whatsapp_export",
		})
	}

	result.ParticipantNames = participants
	if len(participants) > 2 {
		result.ChatType = "group"
	} else {
		result.ChatType = "dm"
	}
	for i := range result.Messages {
		result.Messages[i].ChatType = result.ChatType
	}
	return result, nil
}

func buildExportTimestamp(e rawExportLine, order string) (string, string) {
	var year, month, day int
	switch order {
	case "ymd":
		year, month, day = e.a, e.b, e.c
	case "mdy":
		month, day, year = e.a, e.b, e.c
	default:
		day, month, year = e.a, e.b, e.c
	}
	if year < 100 {
		year += 2000
	}
	hour := e.hour
	if e.ampm == "PM" && hour < 12 {
		hour += 12
	} else if e.ampm == "AM" && hour == 12 {
		hour = 0
	}
	prec := "minute"
	if e.hasSec {
		prec = "second"
	}
	t := time.Date(year, time.Month(month), day, hour, e.min, e.sec, 0, time.UTC)
	return t.Format(time.RFC3339), prec
}

func isSystemNoticeBody(body string) bool {
	low := strings.ToLower(strings.TrimSpace(body))
	if low == "" {
		return true
	}
	notices := []string{
		"messages and calls are end-to-end encrypted",
		"i messaggi e le chiamate sono crittografati end-to-end",
		"los mensajes y las llamadas están cifrados de extremo a extremo",
		"les messages et les appels sont chiffrés de bout en bout",
		"nachrichten und anrufe sind ende-zu-ende-verschlüsselt",
		"this message was deleted",
		"you deleted this message",
		"null",
	}
	for _, n := range notices {
		if strings.Contains(low, n) {
			return true
		}
	}
	return false
}

func detectExportMedia(body string) (string, string) {
	trimmed := strings.TrimSpace(body)
	low := strings.ToLower(trimmed)
	switch {
	case low == "<media omitted>" || low == "media omitted":
		return "media", trimmed
	case low == "image omitted" || low == "photo omitted" || low == "gif omitted":
		return "photo", trimmed
	case low == "video omitted":
		return "video", trimmed
	case low == "audio omitted" || low == "voice note omitted":
		return "audio", trimmed
	case low == "sticker omitted":
		return "sticker", trimmed
	case low == "document omitted":
		return "document", trimmed
	case low == "contact card omitted":
		return "contact", trimmed
	case strings.HasPrefix(low, "<attached:") && strings.HasSuffix(low, ">"):
		inner := strings.ToLower(trimmed)
		switch {
		case strings.Contains(inner, ".jpg") || strings.Contains(inner, ".jpeg") || strings.Contains(inner, ".png") || strings.Contains(inner, ".webp"):
			return "photo", trimmed
		case strings.Contains(inner, ".mp4") || strings.Contains(inner, ".mov"):
			return "video", trimmed
		case strings.Contains(inner, ".opus") || strings.Contains(inner, ".m4a") || strings.Contains(inner, ".ogg") || strings.Contains(inner, ".mp3"):
			return "audio", trimmed
		case strings.Contains(inner, ".pdf") || strings.Contains(inner, ".doc") || strings.Contains(inner, ".xlsx"):
			return "document", trimmed
		default:
			return "media", trimmed
		}
	}
	return "", trimmed
}

// ImportWhatsAppChatResult returns the parse + ingest summary for a .txt import.
type ImportWhatsAppChatResult struct {
	OK               bool              `json:"ok"`
	ChatTitle        string            `json:"chat_title"`
	ChatType         string            `json:"chat_type"`
	ParsedMessages   int               `json:"parsed_messages"`
	SystemSkipped    int               `json:"system_skipped"`
	ParticipantNames []string          `json:"participant_names"`
	Ingest           IngestBatchResult `json:"ingest"`
}

// ImportWhatsAppChat parses a WhatsApp exported .txt file and ingests it idempotently.
func ImportWhatsAppChat(app core.App, filename, chatTitle, myName, text string) (ImportWhatsAppChatResult, error) {
	parsed, err := ParseWhatsAppExport(text, filename, chatTitle, myName)
	if err != nil {
		return ImportWhatsAppChatResult{}, err
	}
	batch := IngestBatchRequest{
		Source:  "whatsapp_export",
		Surface: "chat_export",
		Chats: []IngestChat{{
			Title:            parsed.ChatTitle,
			ChatType:         parsed.ChatType,
			ParticipantNames: strings.Join(parsed.ParticipantNames, ", "),
		}},
		Messages: parsed.Messages,
	}
	ingestRes, err := IngestBatch(app, batch)
	if err != nil {
		return ImportWhatsAppChatResult{}, err
	}
	return ImportWhatsAppChatResult{
		OK:               true,
		ChatTitle:        parsed.ChatTitle,
		ChatType:         parsed.ChatType,
		ParsedMessages:   len(parsed.Messages),
		SystemSkipped:    parsed.SystemLines,
		ParticipantNames: parsed.ParticipantNames,
		Ingest:           ingestRes,
	}, nil
}
