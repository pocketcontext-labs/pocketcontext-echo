import type {
  IngestBatchPayload,
  IngestChat,
  IngestContact,
  IngestMessage,
  PassiveDiagnostics,
} from "./types";

/**
 * Minimal read-only DOM interface so extractWhatsAppFromDOM stays 100% passive
 * and testable in Vitest without mutating or automating WhatsApp Web.
 */
export interface ElementLike {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): Iterable<ElementLike> | ArrayLike<ElementLike>;
  closest?(selector: string): ElementLike | null;
  contains?(other: ElementLike | null): boolean;
}

export interface DocumentLike {
  querySelector(selector: string): ElementLike | null;
  querySelectorAll(selector: string): Iterable<ElementLike> | ArrayLike<ElementLike>;
}

export interface ParsedDataID {
  isFromMe: boolean;
  chatJid: string;
  messageUid: string;
  senderJid?: string;
}

export interface ParsedPrePlainText {
  sentAt: string;
  sentPrecision: string;
  senderName: string;
}

function toArray(list: Iterable<ElementLike> | ArrayLike<ElementLike>): ElementLike[] {
  return Array.from(list);
}

export function cleanText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u202f\u00a0]/g, " ")
    .trim();
}

/**
 * Parses WhatsApp Web [data-id] attributes such as:
 *   "true_393401234567@c.us_3EB0ABC123"
 *   "false_120363012345678@g.us_3EB0XYZ_393401234567@c.us"
 */
export function parseDataId(raw: string | null | undefined): ParsedDataID | null {
  const s = cleanText(raw);
  if (!s) return null;
  const m = /^(true|false)_([^_\s]+@[^_\s]+)_([^\s_]+)(?:_([^_\s]+@[^_\s]+))?$/i.exec(s);
  if (!m) return null;
  const isFromMe = m[1].toLowerCase() === "true";
  const chatJid = m[2].toLowerCase();
  const senderJid = m[4] ? m[4].toLowerCase() : undefined;
  return {
    isFromMe,
    chatJid,
    messageUid: s,
    senderJid,
  };
}

/**
 * Parses WhatsApp Web [data-pre-plain-text] attributes across EU/US/IT/12h/24h formats:
 *   "[14:22, 27/12/2026] Ada Lovelace: "
 *   "[2:22 PM, 12/27/2026] Ada Lovelace: "
 *   "[14:22, 27.12.2026] Ada Lovelace: "
 *   "[2026-12-27, 14:22] Ada Lovelace: "
 */
export function parsePrePlainText(raw: string | null | undefined): ParsedPrePlainText | null {
  const s = cleanText(raw);
  if (!s) return null;

  // Format A: [HH:MM (AM/PM)?, D/M/Y] Sender:
  let m =
    /^\[(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?,\s*(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})\]\s*(.*?):\s*$/.exec(
      s,
    );
  if (m) {
    const hourRaw = Number(m[1]);
    const min = Number(m[2]);
    const sec = m[3] ? Number(m[3]) : 0;
    const hasSec = Boolean(m[3]);
    const ampm = (m[4] || "").toUpperCase();
    const a = Number(m[5]);
    const b = Number(m[6]);
    const c = Number(m[7]);
    const senderName = cleanText(m[8]);
    const iso = buildDateISO(a, b, c, hourRaw, min, sec, ampm);
    if (!iso) return null;
    return { sentAt: iso, sentPrecision: hasSec ? "second" : "minute", senderName };
  }

  // Format B: [D/M/Y, HH:MM (AM/PM)?] Sender:
  m =
    /^\[(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?\]\s*(.*?):\s*$/.exec(
      s,
    );
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    const hourRaw = Number(m[4]);
    const min = Number(m[5]);
    const sec = m[6] ? Number(m[6]) : 0;
    const hasSec = Boolean(m[6]);
    const ampm = (m[7] || "").toUpperCase();
    const senderName = cleanText(m[8]);
    const iso = buildDateISO(a, b, c, hourRaw, min, sec, ampm);
    if (!iso) return null;
    return { sentAt: iso, sentPrecision: hasSec ? "second" : "minute", senderName };
  }

  return null;
}

function buildDateISO(
  a: number,
  b: number,
  c: number,
  hourRaw: number,
  min: number,
  sec: number,
  ampm: string,
): string | null {
  let year: number;
  let month: number;
  let day: number;
  if (a >= 1000) {
    year = a;
    month = b;
    day = c;
  } else if (a > 12) {
    day = a;
    month = b;
    year = c;
  } else if (b > 12) {
    month = a;
    day = b;
    year = c;
  } else if (ampm) {
    // 12-hour AM/PM defaults to US MM/DD/YYYY when ambiguous.
    month = a;
    day = b;
    year = c;
  } else {
    // 24-hour defaults to EU/IT DD/MM/YYYY when ambiguous.
    day = a;
    month = b;
    year = c;
  }
  if (year < 100) year += 2000;
  let hour = hourRaw;
  if (ampm === "PM" && hour < 12) hour += 12;
  else if (ampm === "AM" && hour === 12) hour = 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day, hour, min, sec));
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function detectMediaType(row: ElementLike): string {
  const markers = toArray(
    row.querySelectorAll("[data-icon], [data-testid], [aria-label], img, video, audio"),
  );
  for (const el of markers) {
    const icon = (el.getAttribute("data-icon") || "").toLowerCase();
    const tid = (el.getAttribute("data-testid") || "").toLowerCase();
    const aria = (el.getAttribute("aria-label") || "").toLowerCase();
    if (tid.includes("sticker") || aria.includes("sticker")) return "sticker";
    if (
      icon.includes("audio") ||
      icon.includes("ptt") ||
      tid.includes("audio") ||
      aria.includes("voice message") ||
      aria.includes("audio")
    ) {
      return "audio";
    }
    if (icon.includes("video") || tid.includes("video") || aria.includes("video")) return "video";
    if (
      icon.includes("document") ||
      tid.includes("document") ||
      aria.includes("document") ||
      aria.includes("pdf")
    ) {
      return "document";
    }
    if (
      tid.includes("image") ||
      tid.includes("media-url") ||
      aria.includes("photo") ||
      aria.includes("image") ||
      aria.includes("open picture")
    ) {
      return "photo";
    }
  }
  return "";
}

function looksLikeGroupSubtitle(subtitle: string): boolean {
  const s = cleanText(subtitle);
  if (!s) return false;
  if (s.includes(",")) return true;
  const low = s.toLowerCase();
  if (
    /\b(you|tu|vous|tú|du)\b/.test(low) &&
    !low.includes("online") &&
    !low.includes("last seen") &&
    !low.includes("typing") &&
    !low.includes("click here")
  ) {
    return true;
  }
  return false;
}

function extractSidebarChats(doc: DocumentLike): { chats: IngestChat[]; rowsFound: number } {
  const pane = doc.querySelector("#pane-side");
  if (!pane) return { chats: [], rowsFound: 0 };
  const rows = toArray(pane.querySelectorAll('[role="listitem"], [role="row"]'));
  const chats: IngestChat[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const titleEl =
      row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
      row.querySelector('[data-testid="cell-frame-title"]') ||
      row.querySelector("span[title]");
    const title = cleanText(titleEl?.getAttribute("title") || titleEl?.textContent);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());

    // Find preview span distinct from title.
    let preview = "";
    const previewEl = row.querySelector('[data-testid="last-msg-status"] + span, [data-testid="last-msg-text"]');
    if (previewEl) {
      preview = cleanText(previewEl.getAttribute("title") || previewEl.textContent);
    }
    if (!preview) {
      const titled = toArray(row.querySelectorAll("span[title]"));
      for (const el of titled) {
        const val = cleanText(el.getAttribute("title") || el.textContent);
        if (val && val !== title) {
          preview = val;
          break;
        }
      }
    }

    chats.push({
      title,
      last_message_preview: preview || undefined,
    });
  }
  return { chats, rowsFound: rows.length };
}

function extractActiveChat(doc: DocumentLike): {
  chat: IngestChat | null;
  messages: IngestMessage[];
  rowsFound: number;
  isGroup: boolean;
} {
  const main = doc.querySelector("#main");
  if (!main) return { chat: null, messages: [], rowsFound: 0, isGroup: false };

  const header = main.querySelector("header");
  let title = "";
  let subtitle = "";
  if (header) {
    const titleEl =
      header.querySelector('[data-testid="conversation-info-header-chat-title"]') ||
      header.querySelector('span[dir="auto"][title]') ||
      header.querySelector("span[title]");
    title = cleanText(titleEl?.getAttribute("title") || titleEl?.textContent);

    const titledSpans = toArray(header.querySelectorAll("span[title]"));
    for (const sp of titledSpans) {
      const val = cleanText(sp.getAttribute("title") || sp.textContent);
      if (val && val !== title) {
        subtitle = val;
        break;
      }
    }
    if (!subtitle) {
      const subEl = header.querySelector('[data-testid="conversation-info-header-subtitle"]');
      subtitle = cleanText(subEl?.textContent);
    }
  }

  let detectedJid = "";
  const isGroupFromHeader = looksLikeGroupSubtitle(subtitle);
  const messageRows = toArray(main.querySelectorAll("[data-id]"));
  const messages: IngestMessage[] = [];

  for (const row of messageRows) {
    const parsedId = parseDataId(row.getAttribute("data-id"));
    if (!parsedId) continue;

    if (!detectedJid && parsedId.chatJid) {
      detectedJid = parsedId.chatJid;
    }

    const preEl = row.querySelector("[data-pre-plain-text]");
    const parsedPre = parsePrePlainText(preEl?.getAttribute("data-pre-plain-text"));

    // Extract quoted reply if present.
    let quotedSender = "";
    let quotedBody = "";
    const quotedEl =
      row.querySelector('[data-testid="quoted-message"]') ||
      row.querySelector('[aria-label*="Quoted"]');
    if (quotedEl) {
      const qSpans = toArray(quotedEl.querySelectorAll('span[dir="auto"], span.quoted-mention'));
      if (qSpans.length >= 2) {
        quotedSender = cleanText(qSpans[0].textContent);
        quotedBody = cleanText(qSpans.slice(1).map((s) => cleanText(s.textContent)).join(" "));
      } else {
        quotedBody = cleanText(quotedEl.textContent);
      }
    }

    // Extract selectable message body excluding anything inside quotedEl.
    const textEls = toArray(row.querySelectorAll(".selectable-text"));
    const bodyParts: string[] = [];
    for (const el of textEls) {
      if (quotedEl && quotedEl.contains && quotedEl.contains(el)) continue;
      if (el.closest && el.closest('[data-testid="quoted-message"]')) continue;
      const chunk = cleanText(el.textContent);
      if (chunk && !bodyParts.includes(chunk)) {
        bodyParts.push(chunk);
      }
    }
    const body = bodyParts.join("\n").trim();
    const mediaType = detectMediaType(row);
    if (!body && !mediaType) continue;

    const isGroup = detectedJid.endsWith("@g.us") || isGroupFromHeader;
    const senderName =
      parsedPre?.senderName ||
      (parsedId.isFromMe ? "You" : !isGroup ? title : "");

    messages.push({
      chat_jid: parsedId.chatJid,
      chat_title: title || undefined,
      chat_type: isGroup ? "group" : "dm",
      message_uid: parsedId.messageUid,
      sender_jid: parsedId.senderJid,
      sender_name: senderName || undefined,
      body: body || undefined,
      quoted_sender: quotedSender || undefined,
      quoted_body: quotedBody || undefined,
      media_type: mediaType || undefined,
      sent_at: parsedPre?.sentAt || undefined,
      sent_precision: parsedPre?.sentPrecision || undefined,
      is_from_me: parsedId.isFromMe,
      source: "whatsapp_dom",
    });
  }

  const isGroup = detectedJid.endsWith("@g.us") || isGroupFromHeader;
  const chat: IngestChat | null =
    title || detectedJid
      ? {
          jid: detectedJid || undefined,
          title: title || undefined,
          chat_type: isGroup ? "group" : "dm",
          participant_names: isGroup && subtitle ? subtitle : undefined,
        }
      : null;

  return { chat, messages, rowsFound: messageRows.length, isGroup };
}

function extractRightDrawer(
  doc: DocumentLike,
  activeChat: IngestChat | null,
): { contact: IngestContact | null; chatPatch: IngestChat | null; hasDrawer: boolean } {
  const drawer =
    doc.querySelector('[data-testid="drawer-right"]') ||
    doc.querySelector('[data-testid="contact-info-drawer"]') ||
    doc.querySelector('[data-testid="group-info-drawer"]') ||
    doc.querySelector("aside");
  if (!drawer) return { contact: null, chatPatch: null, hasDrawer: false };

  const text = cleanText(drawer.textContent);
  if (!text) return { contact: null, chatPatch: null, hasDrawer: true };

  // Extract phone number (+XX ...)
  const phoneMatch = /\+\d[\d\s\-()]{6,20}\d/.exec(text);
  const phone = phoneMatch ? cleanText(phoneMatch[0]) : "";

  // Extract About / bio or Group description from explicit testids or labeled sections.
  let about = "";
  const aboutEl =
    drawer.querySelector('[data-testid="contact-info-about"]') ||
    drawer.querySelector('[data-testid="about-text"]');
  if (aboutEl) {
    about = cleanText(aboutEl.textContent);
  }

  let description = "";
  const descEl = drawer.querySelector('[data-testid="group-info-description"]');
  if (descEl) {
    const val = cleanText(descEl.textContent);
    if (val && !val.toLowerCase().includes("add group description")) {
      description = val;
    }
  }

  // Fallback label-value scan inside drawer sections (e.g. "About" followed by value span).
  if (!about || !description) {
    const sections = toArray(drawer.querySelectorAll("section, [data-testid='section']"));
    for (const sec of sections) {
      const spans = toArray(sec.querySelectorAll("span"));
      if (spans.length >= 2) {
        const label = cleanText(spans[0].textContent).toLowerCase();
        const val = cleanText(spans[spans.length - 1].textContent);
        if (!about && (label === "about" || label === "info") && val && val.toLowerCase() !== label) {
          about = val;
        }
        if (
          !description &&
          (label === "description" || label === "group description") &&
          val &&
          !val.toLowerCase().includes("add group description")
        ) {
          description = val;
        }
      }
    }
  }

  const nameEl =
    drawer.querySelector('[data-testid="contact-info-subtitle"]') ||
    drawer.querySelector("h2") ||
    drawer.querySelector("span[dir='auto'][title]");
  const drawerName = cleanText(nameEl?.getAttribute("title") || nameEl?.textContent);

  if (activeChat?.chat_type === "group") {
    if (!description) return { contact: null, chatPatch: null, hasDrawer: true };
    return {
      contact: null,
      chatPatch: {
        jid: activeChat.jid,
        title: activeChat.title || drawerName || undefined,
        chat_type: "group",
        description,
      },
      hasDrawer: true,
    };
  }

  if (!phone && !about && !drawerName) {
    return { contact: null, chatPatch: null, hasDrawer: true };
  }

  return {
    contact: {
      jid: activeChat?.jid && !activeChat.jid.endsWith("@g.us") ? activeChat.jid : undefined,
      phone: phone || undefined,
      full_name: activeChat?.title || drawerName || undefined,
      about: about || undefined,
    },
    chatPatch: null,
    hasDrawer: true,
  };
}

/**
 * Passively extracts visible WhatsApp Web chats, active chat messages, and
 * open Contact/Group Info drawer details without modifying or clicking the DOM.
 */
export function extractWhatsAppFromDOM(
  doc: DocumentLike,
  pageUrl: string,
): { batch: IngestBatchPayload; diagnostics: PassiveDiagnostics } {
  const sidebar = extractSidebarChats(doc);
  const active = extractActiveChat(doc);
  const drawer = extractRightDrawer(doc, active.chat);

  const chats: IngestChat[] = [...sidebar.chats];
  if (active.chat) {
    chats.push(active.chat);
  }
  if (drawer.chatPatch) {
    chats.push(drawer.chatPatch);
  }

  const contacts: IngestContact[] = [];
  if (drawer.contact) {
    contacts.push(drawer.contact);
  }

  const surface = active.messages.length > 0 ? "active_chat" : "chat_list";
  const batch: IngestBatchPayload = {
    source: "whatsapp_dom",
    surface,
    page_url: pageUrl,
    contacts,
    chats,
    messages: active.messages,
  };

  const diagnostics: PassiveDiagnostics = {
    hasPaneSide: Boolean(doc.querySelector("#pane-side")),
    hasMain: Boolean(doc.querySelector("#main")),
    hasRightDrawer: drawer.hasDrawer,
    sidebarRowsFound: sidebar.rowsFound,
    activeMessagesFound: active.rowsFound,
    contactsExtracted: contacts.length,
    chatsExtracted: chats.length,
    messagesExtracted: active.messages.length,
    activeChatIsGroup: active.isGroup,
    scannedAt: new Date().toISOString(),
  };

  return { batch, diagnostics };
}
