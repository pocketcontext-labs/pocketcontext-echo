package echoruntime

import (
	"errors"
	"sort"
	"strings"

	"ganigeorgiev.com/pocketbase/dbx"
	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

// IngestChatMember represents a member of a WhatsApp group captured from the
// Group Info drawer or members list.
type IngestChatMember struct {
	ChatKey     string `json:"chat_key,omitempty"`
	ChatJID     string `json:"chat_jid,omitempty"`
	ChatTitle   string `json:"chat_title,omitempty"`
	JID         string `json:"jid,omitempty"`
	Phone       string `json:"phone,omitempty"`
	DisplayName string `json:"display_name,omitempty"`
	PushName    string `json:"push_name,omitempty"`
	Role        string `json:"role,omitempty"`
	About       string `json:"about,omitempty"`
	AvatarData  string `json:"avatar_data,omitempty"`
	IsSelf      bool   `json:"is_self,omitempty"`
}

func normalizeMemberRole(raw string) string {
	low := strings.ToLower(strings.TrimSpace(raw))
	if strings.Contains(low, "admin") {
		return "admin"
	}
	return "member"
}

func cleanPushName(raw string) string {
	s := strings.TrimSpace(cleanInvisible(raw))
	s = strings.TrimLeft(s, "~ ")
	return truncateText(s, 160)
}

func isSelfMemberName(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(cleanInvisible(raw))) {
	case "you", "tu", "du", "vous", "tú":
		return true
	default:
		return false
	}
}

func upsertChatMember(
	tx core.App,
	membersCol *core.Collection,
	contactsCol *core.Collection,
	chatRec *core.Record,
	in IngestChatMember,
	now string,
) (*core.Record, bool, error) {
	if membersCol == nil || chatRec == nil {
		return nil, false, nil
	}
	jid := NormalizeJID(in.JID)
	if IsGroupJID(jid) || IsBroadcastJID(jid) {
		jid = ""
	}
	displayName := truncateText(in.DisplayName, 160)
	pushName := cleanPushName(in.PushName)
	if strings.HasPrefix(strings.TrimSpace(displayName), "~") {
		cleaned := cleanPushName(displayName)
		if pushName == "" {
			pushName = cleaned
		}
		displayName = cleaned
	}
	phone := NormalizePhone(in.Phone)
	if phone == "" && jid != "" {
		phone = PhoneFromJID(jid)
	}
	if phone == "" && looksLikePhone(displayName) {
		phone = NormalizePhone(displayName)
	}
	isSelf := in.IsSelf || isSelfMemberName(displayName)
	role := normalizeMemberRole(in.Role)
	about := truncateText(in.About, 1000)
	avatarData := ValidateAvatarData(in.AvatarData)

	if displayName == "" && pushName == "" && phone == "" && jid == "" {
		return nil, false, nil
	}
	if displayName == "" {
		switch {
		case pushName != "":
			displayName = pushName
		case phone != "":
			displayName = phone
		default:
			displayName = jid
		}
	}

	// Upsert linked contact record for non-self members so Contacts & Chats share avatars/bios/phones!
	contactID := ""
	if !isSelf {
		contactFullName := displayName
		if looksLikePhone(contactFullName) && pushName != "" {
			contactFullName = pushName
		}
		contactRec, _, err := upsertContact(tx, contactsCol, IngestContact{
			JID:        jid,
			Phone:      phone,
			FullName:   contactFullName,
			PushName:   pushName,
			About:      about,
			AvatarData: avatarData,
		}, now)
		if err != nil {
			return nil, false, err
		}
		if contactRec != nil {
			contactID = contactRec.Id
		}
	}

	memberKey := ""
	switch {
	case isSelf:
		memberKey = "self"
	case contactID != "":
		memberKey = "contact:" + contactID
	case jid != "":
		memberKey = "jid:" + jid
	case phone != "":
		memberKey = "phone:" + PhoneDigits(phone)
	default:
		memberKey = "name:" + SlugTitle(displayName)
	}
	natKey := chatRec.Id + ":" + memberKey

	existing := findExistingChatMember(tx, chatRec.Id, natKey, contactID, jid, phone, displayName)
	if existing == nil {
		rec := core.NewRecord(membersCol)
		rec.Id = RecordID("chat_members", natKey)
		rec.Set("natural_key", natKey)
		rec.Set("chat_id", chatRec.Id)
		rec.Set("contact_id", contactID)
		rec.Set("display_name", displayName)
		rec.Set("push_name", pushName)
		rec.Set("phone", phone)
		rec.Set("jid", jid)
		rec.Set("role", role)
		rec.Set("about", about)
		rec.Set("avatar_data", avatarData)
		rec.Set("is_self", isSelf)
		rec.Set("first_seen_at", now)
		rec.Set("last_seen_at", now)
		if err := tx.Save(rec); err != nil {
			return nil, false, err
		}
		return rec, true, nil
	}

	changed := false
	if contactID != "" && existing.GetString("contact_id") == "" {
		existing.Set("contact_id", contactID)
		changed = true
	}
	if jid != "" && existing.GetString("jid") == "" {
		existing.Set("jid", jid)
		changed = true
	}
	if phone != "" && existing.GetString("phone") == "" {
		existing.Set("phone", phone)
		changed = true
	}
	if displayName != "" && (existing.GetString("display_name") == "" || (looksLikePhone(existing.GetString("display_name")) && !looksLikePhone(displayName))) {
		existing.Set("display_name", displayName)
		changed = true
	}
	if pushName != "" && existing.GetString("push_name") != pushName {
		existing.Set("push_name", pushName)
		changed = true
	}
	if role == "admin" && existing.GetString("role") != "admin" {
		existing.Set("role", "admin")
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
	if isSelf && !existing.GetBool("is_self") {
		existing.Set("is_self", true)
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

func findExistingChatMember(tx core.App, chatID, natKey, contactID, jid, phone, displayName string) *core.Record {
	if rec, err := tx.FindFirstRecordByFilter("chat_members", "natural_key = {:k}", dbx.Params{"k": natKey}); err == nil && rec != nil {
		return rec
	}
	if contactID != "" {
		if rec, err := tx.FindFirstRecordByFilter("chat_members", "chat_id = {:cid} && contact_id = {:ct}", dbx.Params{"cid": chatID, "ct": contactID}); err == nil && rec != nil {
			return rec
		}
	}
	if jid != "" {
		if rec, err := tx.FindFirstRecordByFilter("chat_members", "chat_id = {:cid} && jid = {:j}", dbx.Params{"cid": chatID, "j": jid}); err == nil && rec != nil {
			return rec
		}
	}
	if phone != "" {
		if rec, err := tx.FindFirstRecordByFilter("chat_members", "chat_id = {:cid} && phone = {:p}", dbx.Params{"cid": chatID, "p": phone}); err == nil && rec != nil {
			return rec
		}
	}
	if slug := SlugTitle(displayName); slug != "" {
		if rec, err := tx.FindFirstRecordByFilter("chat_members", "natural_key = {:nk}", dbx.Params{"nk": chatID + ":name:" + slug}); err == nil && rec != nil {
			return rec
		}
	}
	return nil
}

func parseParticipantNamesList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	seen := map[string]bool{}
	for _, p := range parts {
		s := strings.TrimSpace(cleanInvisible(p))
		if s == "" || s == "~" || s == "…" || s == "..." {
			continue
		}
		key := strings.ToLower(s)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, s)
	}
	return out
}

func countChatMembers(app core.App, chatRec *core.Record) int {
	if chatRec == nil {
		return 0
	}
	var stored int
	_ = app.DB().NewQuery("SELECT count(*) FROM chat_members WHERE chat_id = {:cid}").Bind(dbx.Params{"cid": chatRec.Id}).Row(&stored)
	parsed := len(parseParticipantNamesList(chatRec.GetString("participant_names")))
	if stored > parsed {
		return stored
	}
	return parsed
}

type mergedMember struct {
	ID                   string `json:"id"`
	ChatID               string `json:"chat_id"`
	ContactID            string `json:"contact_id"`
	DMChatID             string `json:"dm_chat_id"`
	DisplayName          string `json:"display_name"`
	PushName             string `json:"push_name"`
	Phone                string `json:"phone"`
	JID                  string `json:"jid"`
	Role                 string `json:"role"`
	About                string `json:"about"`
	Notes                string `json:"notes"`
	AvatarData           string `json:"avatar_data"`
	IsSelf               bool   `json:"is_self"`
	MessagesInChat       int    `json:"messages_in_chat"`
	LastMessageInChatAt  string `json:"last_message_in_chat_at"`
	Source               string `json:"source"`
	LastSeenAt           string `json:"last_seen_at"`
	WhatsAppURL          string `json:"whatsapp_url"`
	RefreshPath          string `json:"refresh_path"`
}

func opChatMembers(app core.App, input map[string]any) (any, error) {
	id := strings.TrimSpace(strInput(input, "id"))
	if id == "" {
		return nil, errors.New("chat id is required")
	}
	chatRec, err := app.FindRecordById("chats", id)
	if err != nil || chatRec == nil {
		return nil, errors.New("chat not found")
	}

	query := strings.ToLower(strings.TrimSpace(strInput(input, "query")))
	roleFilter := strings.ToLower(strings.TrimSpace(strInput(input, "role")))

	// Preload contacts & DM chats for fast cross-referencing of avatars, bios, phones, notes, and 1:1 DM links.
	allContacts, _ := app.FindRecordsByFilter("contacts", "", "", 5000, 0)
	contactByID := map[string]*core.Record{}
	contactByJID := map[string]*core.Record{}
	contactByPhone := map[string]*core.Record{}
	contactByName := map[string]*core.Record{}
	for _, c := range allContacts {
		contactByID[c.Id] = c
		if j := NormalizeJID(c.GetString("jid")); j != "" {
			contactByJID[j] = c
		}
		if d := PhoneDigits(c.GetString("phone")); d != "" {
			contactByPhone[d] = c
		}
		if fn := strings.ToLower(strings.TrimSpace(cleanInvisible(c.GetString("full_name")))); fn != "" {
			if _, exists := contactByName[fn]; !exists {
				contactByName[fn] = c
			}
		}
		if pn := strings.ToLower(cleanPushName(c.GetString("push_name"))); pn != "" {
			if _, exists := contactByName[pn]; !exists {
				contactByName[pn] = c
			}
		}
	}

	dmChats, _ := app.FindRecordsByFilter("chats", "chat_type = 'dm'", "", 2000, 0)
	dmByJID := map[string]string{}
	dmByPhone := map[string]string{}
	dmByTitle := map[string]string{}
	for _, ch := range dmChats {
		if j := NormalizeJID(ch.GetString("jid")); j != "" {
			dmByJID[j] = ch.Id
			if d := PhoneDigits(j); d != "" {
				dmByPhone[d] = ch.Id
			}
		}
		if t := strings.ToLower(strings.TrimSpace(cleanInvisible(ch.GetString("title")))); t != "" {
			if _, exists := dmByTitle[t]; !exists {
				dmByTitle[t] = ch.Id
			}
			if d := PhoneDigits(t); d != "" {
				dmByPhone[d] = ch.Id
			}
		}
	}

	// Aggregate message activity per sender inside this group.
	type msgStat struct {
		count  int
		lastAt string
		name   string
		cid    string
		isSelf bool
	}
	msgStatsByCID := map[string]*msgStat{}
	msgStatsByName := map[string]*msgStat{}
	var selfMsgStat *msgStat
	chatMsgs, _ := app.FindRecordsByFilter("messages", "chat_id = {:cid}", "-sent_at", 5000, 0, dbx.Params{"cid": chatRec.Id})
	for _, m := range chatMsgs {
		sentAt := m.GetString("sent_at")
		if m.GetBool("is_from_me") {
			if selfMsgStat == nil {
				selfMsgStat = &msgStat{name: "You", isSelf: true, lastAt: sentAt}
			}
			selfMsgStat.count++
			if sentAt > selfMsgStat.lastAt {
				selfMsgStat.lastAt = sentAt
			}
			continue
		}
		cid := strings.TrimSpace(m.GetString("sender_contact_id"))
		sname := strings.TrimSpace(cleanInvisible(m.GetString("sender_name")))
		if cid != "" {
			st := msgStatsByCID[cid]
			if st == nil {
				st = &msgStat{cid: cid, name: sname, lastAt: sentAt}
				msgStatsByCID[cid] = st
			}
			st.count++
			if sentAt > st.lastAt {
				st.lastAt = sentAt
			}
			if st.name == "" && sname != "" {
				st.name = sname
			}
		}
		if sname != "" {
			nk := strings.ToLower(cleanPushName(sname))
			st := msgStatsByName[nk]
			if st == nil {
				st = &msgStat{cid: cid, name: sname, lastAt: sentAt}
				msgStatsByName[nk] = st
			}
			st.count++
			if sentAt > st.lastAt {
				st.lastAt = sentAt
			}
			if st.cid == "" && cid != "" {
				st.cid = cid
			}
		}
	}

	// Merge members cleanly across chat_members, message senders, and chat.participant_names.
	members := make([]*mergedMember, 0, 32)
	byContactID := map[string]*mergedMember{}
	byPhone := map[string]*mergedMember{}
	byName := map[string]*mergedMember{}
	var selfMember *mergedMember

	indexMember := func(mm *mergedMember) {
		if mm.IsSelf {
			selfMember = mm
		}
		if mm.ContactID != "" {
			byContactID[mm.ContactID] = mm
		}
		if d := PhoneDigits(mm.Phone); d != "" {
			byPhone[d] = mm
		}
		if dn := strings.ToLower(cleanPushName(mm.DisplayName)); dn != "" {
			byName[dn] = mm
		}
		if pn := strings.ToLower(cleanPushName(mm.PushName)); pn != "" {
			byName[pn] = mm
		}
	}

	enrichFromContactAndDM := func(mm *mergedMember) {
		if mm.IsSelf {
			if selfMsgStat != nil {
				mm.MessagesInChat = selfMsgStat.count
				mm.LastMessageInChatAt = selfMsgStat.lastAt
			}
			return
		}
		var cRec *core.Record
		if mm.ContactID != "" {
			cRec = contactByID[mm.ContactID]
		}
		if cRec == nil && mm.JID != "" {
			cRec = contactByJID[NormalizeJID(mm.JID)]
		}
		if cRec == nil && mm.Phone != "" {
			cRec = contactByPhone[PhoneDigits(mm.Phone)]
		}
		if cRec == nil && mm.DisplayName != "" {
			cRec = contactByName[strings.ToLower(cleanPushName(mm.DisplayName))]
		}
		if cRec == nil && mm.PushName != "" {
			cRec = contactByName[strings.ToLower(cleanPushName(mm.PushName))]
		}
		if cRec != nil {
			mm.ContactID = cRec.Id
			if mm.JID == "" {
				mm.JID = cRec.GetString("jid")
			}
			if mm.Phone == "" {
				mm.Phone = cRec.GetString("phone")
			}
			if mm.DisplayName == "" || (looksLikePhone(mm.DisplayName) && cRec.GetString("full_name") != "" && !looksLikePhone(cRec.GetString("full_name"))) {
				if fn := cRec.GetString("full_name"); fn != "" {
					mm.DisplayName = fn
				}
			}
			if mm.PushName == "" {
				mm.PushName = cleanPushName(cRec.GetString("push_name"))
			}
			if mm.About == "" {
				mm.About = cRec.GetString("about")
			}
			if mm.Notes == "" {
				mm.Notes = cRec.GetString("notes")
			}
			if mm.AvatarData == "" {
				mm.AvatarData = cRec.GetString("avatar_data")
			}
			if mm.LastSeenAt == "" {
				mm.LastSeenAt = cRec.GetString("last_seen_at")
			}
		}
		// Match 1:1 DM chat
		if mm.DMChatID == "" && mm.JID != "" {
			mm.DMChatID = dmByJID[NormalizeJID(mm.JID)]
		}
		if mm.DMChatID == "" && mm.Phone != "" {
			mm.DMChatID = dmByPhone[PhoneDigits(mm.Phone)]
		}
		if mm.DMChatID == "" && mm.DisplayName != "" {
			mm.DMChatID = dmByTitle[strings.ToLower(strings.TrimSpace(mm.DisplayName))]
		}
		mm.WhatsAppURL = WhatsAppURLForPhone(mm.Phone, mm.JID)
		if mm.ContactID != "" {
			mm.RefreshPath = RefreshPathForResource("contact", mm.ContactID)
		} else {
			mm.RefreshPath = RefreshPathForResource("members", chatRec.Id)
		}
		// Attach message activity in this chat
		if mm.ContactID != "" {
			if st := msgStatsByCID[mm.ContactID]; st != nil && st.count > mm.MessagesInChat {
				mm.MessagesInChat = st.count
				mm.LastMessageInChatAt = st.lastAt
			}
		}
		for _, candName := range []string{mm.DisplayName, mm.PushName, mm.Phone} {
			nk := strings.ToLower(cleanPushName(candName))
			if nk == "" {
				continue
			}
			if st := msgStatsByName[nk]; st != nil && st.count > mm.MessagesInChat {
				mm.MessagesInChat = st.count
				mm.LastMessageInChatAt = st.lastAt
			}
		}
	}

	// 1. Authoritative scraped chat_members records.
	storedRows, _ := app.FindRecordsByFilter("chat_members", "chat_id = {:cid}", "", 2000, 0, dbx.Params{"cid": chatRec.Id})
	for _, r := range storedRows {
		mm := &mergedMember{
			ID:          r.Id,
			ChatID:      chatRec.Id,
			ContactID:   r.GetString("contact_id"),
			DisplayName: r.GetString("display_name"),
			PushName:    cleanPushName(r.GetString("push_name")),
			Phone:       r.GetString("phone"),
			JID:         r.GetString("jid"),
			Role:        normalizeMemberRole(r.GetString("role")),
			About:       r.GetString("about"),
			AvatarData:  r.GetString("avatar_data"),
			IsSelf:      r.GetBool("is_self"),
			Source:      "drawer",
			LastSeenAt:  r.GetString("last_seen_at"),
		}
		enrichFromContactAndDM(mm)
		members = append(members, mm)
		indexMember(mm)
	}

	// 2. Active senders from captured messages in this group (even before opening Group Info drawer).
	for cid, st := range msgStatsByCID {
		if byContactID[cid] != nil {
			continue
		}
		cRec := contactByID[cid]
		name := st.name
		phone := ""
		if cRec != nil {
			if cRec.GetString("full_name") != "" {
				name = cRec.GetString("full_name")
			}
			phone = cRec.GetString("phone")
		}
		if phone == "" && looksLikePhone(name) {
			phone = NormalizePhone(name)
		}
		if d := PhoneDigits(phone); d != "" && byPhone[d] != nil {
			existing := byPhone[d]
			if existing.ContactID == "" {
				existing.ContactID = cid
			}
			enrichFromContactAndDM(existing)
			indexMember(existing)
			continue
		}
		if nk := strings.ToLower(cleanPushName(name)); nk != "" && byName[nk] != nil {
			existing := byName[nk]
			if existing.ContactID == "" {
				existing.ContactID = cid
			}
			enrichFromContactAndDM(existing)
			indexMember(existing)
			continue
		}
		mm := &mergedMember{
			ID:                  "sender:" + cid,
			ChatID:              chatRec.Id,
			ContactID:           cid,
			DisplayName:         name,
			Phone:               phone,
			Role:                "member",
			MessagesInChat:      st.count,
			LastMessageInChatAt: st.lastAt,
			Source:              "messages",
		}
		enrichFromContactAndDM(mm)
		members = append(members, mm)
		indexMember(mm)
	}

	// 3. Remaining participants from WhatsApp header subtitle (chats.participant_names).
	for _, rawP := range parseParticipantNamesList(chatRec.GetString("participant_names")) {
		isSelf := isSelfMemberName(rawP)
		if isSelf {
			if selfMember == nil {
				mm := &mergedMember{
					ID:          "self:" + chatRec.Id,
					ChatID:      chatRec.Id,
					DisplayName: "You",
					Role:        "member",
					IsSelf:      true,
					Source:      "header",
				}
				enrichFromContactAndDM(mm)
				members = append(members, mm)
				indexMember(mm)
			}
			continue
		}
		isTilde := strings.HasPrefix(rawP, "~")
		cleaned := cleanPushName(rawP)
		phone := ""
		if looksLikePhone(cleaned) {
			phone = NormalizePhone(cleaned)
		}
		if d := PhoneDigits(phone); d != "" && byPhone[d] != nil {
			continue
		}
		if nk := strings.ToLower(cleaned); nk != "" && byName[nk] != nil {
			continue
		}
		mm := &mergedMember{
			ID:          "participant:" + SlugTitle(cleaned),
			ChatID:      chatRec.Id,
			DisplayName: cleaned,
			PushName:    "",
			Phone:       phone,
			Role:        "member",
			Source:      "header",
		}
		if isTilde {
			mm.PushName = cleaned
		}
		enrichFromContactAndDM(mm)
		// Avoid duplicate if contact resolution matched an existing member.
		if mm.ContactID != "" && byContactID[mm.ContactID] != nil {
			continue
		}
		members = append(members, mm)
		indexMember(mm)
	}

	// Summary counts (computed before search/role filtering).
	totalCount := len(members)
	adminCount := 0
	activeCount := 0
	dmLinkedCount := 0
	drawerEnrichedCount := 0
	for _, m := range members {
		if m.Role == "admin" {
			adminCount++
		}
		if m.MessagesInChat > 0 {
			activeCount++
		}
		if m.DMChatID != "" {
			dmLinkedCount++
		}
		if m.Source == "drawer" {
			drawerEnrichedCount++
		}
	}

	// Sort: Admins -> Active speakers (desc) -> Rich info (avatar/DM/phone) -> Alphabetical.
	sort.Slice(members, func(i, j int) bool {
		a, b := members[i], members[j]
		if (a.Role == "admin") != (b.Role == "admin") {
			return a.Role == "admin"
		}
		if a.MessagesInChat != b.MessagesInChat {
			return a.MessagesInChat > b.MessagesInChat
		}
		aScore := 0
		if a.AvatarData != "" {
			aScore += 4
		}
		if a.DMChatID != "" {
			aScore += 2
		}
		if a.Phone != "" || a.About != "" {
			aScore += 1
		}
		bScore := 0
		if b.AvatarData != "" {
			bScore += 4
		}
		if b.DMChatID != "" {
			bScore += 2
		}
		if b.Phone != "" || b.About != "" {
			bScore += 1
		}
		if aScore != bScore {
			return aScore > bScore
		}
		return strings.ToLower(a.DisplayName) < strings.ToLower(b.DisplayName)
	})

	// Apply optional role & search query filters.
	filtered := make([]*mergedMember, 0, len(members))
	for _, m := range members {
		switch roleFilter {
		case "admin":
			if m.Role != "admin" {
				continue
			}
		case "active":
			if m.MessagesInChat == 0 {
				continue
			}
		case "dm":
			if m.DMChatID == "" {
				continue
			}
		}
		if query != "" {
			haystack := strings.ToLower(strings.Join([]string{
				m.DisplayName,
				m.PushName,
				m.Phone,
				m.JID,
				m.About,
				m.Notes,
				m.Role,
			}, " "))
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		filtered = append(filtered, m)
	}

	return map[string]any{
		"chat":                  serializeChat(chatRec),
		"members":               filtered,
		"total_members":         totalCount,
		"filtered_members":      len(filtered),
		"admin_count":           adminCount,
		"active_speakers_count": activeCount,
		"dm_linked_count":       dmLinkedCount,
		"drawer_enriched_count": drawerEnrichedCount,
	}, nil
}
