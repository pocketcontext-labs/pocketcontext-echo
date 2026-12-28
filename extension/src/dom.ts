import {
  extractCleanTextWithEmoji,
  parseLocaleNumericDate,
  stripLeakedIconTokens,
} from "./kit";
import type {
  IngestBatchPayload,
  IngestChat,
  IngestChatMember,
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
 * Produces a zero-PII structural shape of a data-id attribute for diagnostics
 * (preserves true/false prefix and @domain suffix, masks all ID characters).
 */
export function redactDataIdShape(raw: string | null | undefined): string {
  const s = cleanText(raw);
  if (!s) return "";
  return s
    .split("_")
    .map((part, idx) => {
      const low = part.toLowerCase();
      if (idx === 0 && (low === "true" || low === "false")) return low;
      if (part.includes("@")) {
        const [, domain] = part.split("@");
        return `<id>@${(domain || "").toLowerCase()}`;
      }
      if (/^(in|out)$/i.test(part)) return low;
      return `<seg:${part.length}>`;
    })
    .join("_");
}

/**
 * Parses WhatsApp Web [data-id] attributes across @c.us, @g.us, @lid, @s.whatsapp.net,
 * and multi-segment IDs such as:
 *   "true_393401234567@c.us_3EB0ABC123"
 *   "true_123456789012345@lid_3EB0ABC123_out"
 *   "false_120363012345678@g.us_3EB0XYZ_393401234567@c.us"
 *   "false_120363012345678@g.us_3EB0_EXTRA_123456789@lid"
 */
export function parseDataId(raw: string | null | undefined): ParsedDataID | null {
  const s = cleanText(raw);
  if (!s || /\s/.test(s)) return null;
  const parts = s.split("_").filter(Boolean);
  if (parts.length < 3) return null;

  const dir = parts[0].toLowerCase();
  if (dir !== "true" && dir !== "false") return null;
  const isFromMe = dir === "true";

  const chatJid = parts[1].toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(chatJid)) return null;

  let senderJid: string | undefined;
  let idEnd = parts.length;
  if (parts.length >= 4 && /^[^@\s]+@[^@\s]+$/.test(parts[parts.length - 1])) {
    senderJid = parts[parts.length - 1].toLowerCase();
    idEnd = parts.length - 1;
  }
  const msgPart = parts.slice(2, idEnd).join("_");
  if (!msgPart) return null;

  return {
    isFromMe,
    chatJid,
    messageUid: s,
    senderJid,
  };
}

export type DateOrder = "DMY" | "MDY";

export function detectLocaleDateOrder(): DateOrder {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(new Date(2026, 11, 25));
    const mIdx = parts.findIndex((p) => p.type === "month");
    const dIdx = parts.findIndex((p) => p.type === "day");
    if (mIdx >= 0 && dIdx >= 0) {
      return mIdx < dIdx ? "MDY" : "DMY";
    }
  } catch {
    // ignore
  }
  return "DMY";
}

let cachedBrowserDateOrder: DateOrder | null = null;

/**
 * Inspects unambiguous numeric dates already visible on the WhatsApp Web page
 * (e.g. "12/17/2026" => MDY, "17/12/2026" => DMY) so ambiguous dates like "12/07/2026"
 * are parsed accurately even when 24-hour clock is paired with US MDY format.
 * Remembers the detected order for the live web.whatsapp.com session so entering
 * Archived or scrolling to days <= 12 never flips back to the wrong order.
 */
export function detectPageDateOrder(doc: DocumentLike): DateOrder {
  let mdyVotes = 0;
  let dmyVotes = 0;
  const checkText = (raw: string | null | undefined) => {
    if (!raw) return;
    const re = /\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw))) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 12 && b >= 1 && b <= 12) dmyVotes += 1;
      else if (b > 12 && a >= 1 && a <= 12) mdyVotes += 1;
    }
  };

  for (const el of toArray(doc.querySelectorAll("[data-pre-plain-text]"))) {
    checkText(el.getAttribute("data-pre-plain-text"));
  }
  const scanContainers = [
    doc.querySelector("#pane-side"),
    findArchivedDrawer(doc),
    doc.querySelector("#main"),
  ];
  for (const container of scanContainers) {
    if (!container) continue;
    for (const el of toArray(container.querySelectorAll('[data-testid="cell-frame-secondary"], span, div'))) {
      const txt = cleanText(el.textContent);
      if (txt.length >= 6 && txt.length <= 16) checkText(txt);
    }
  }
  const isLiveWhatsApp =
    typeof globalThis !== "undefined" &&
    typeof (globalThis as unknown as { location?: { hostname?: string } }).location?.hostname === "string" &&
    (globalThis as unknown as { location: { hostname: string } }).location.hostname === "web.whatsapp.com";

  if (mdyVotes > dmyVotes) {
    if (isLiveWhatsApp) cachedBrowserDateOrder = "MDY";
    return "MDY";
  }
  if (dmyVotes > mdyVotes) {
    if (isLiveWhatsApp) cachedBrowserDateOrder = "DMY";
    return "DMY";
  }
  if (isLiveWhatsApp && cachedBrowserDateOrder) {
    return cachedBrowserDateOrder;
  }
  return detectLocaleDateOrder();
}

/**
 * Parses WhatsApp Web [data-pre-plain-text] attributes across EU/US/IT/12h/24h formats:
 *   "[14:22, 27/12/2026] Ada Lovelace: "
 *   "[2:22 PM, 12/27/2026] Ada Lovelace: "
 *   "[2:22 p.m., 12/27/2026] Ada Lovelace: "
 *   "[14:22, 27.12.2026] Ada Lovelace: "
 *   "[2026-12-27, 14:22] Ada Lovelace: "
 * Even if the date format is locale-specific and unparseable, still returns senderName.
 */
export function parsePrePlainText(
  raw: string | null | undefined,
  dateOrder?: DateOrder,
): ParsedPrePlainText | null {
  const s = cleanText(raw);
  if (!s) return null;

  const normalized = s.replace(/\b([ap])\.m\.?/gi, "$1M");

  // Format A: [HH:MM (AM/PM)?, D/M/Y] Sender:
  let m =
    /^\[(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?,?\s+(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})\]\s*(.*?):\s*$/.exec(
      normalized,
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
    const iso = buildDateISO(a, b, c, hourRaw, min, sec, ampm, dateOrder);
    if (iso) {
      return { sentAt: iso, sentPrecision: hasSec ? "second" : "minute", senderName };
    }
  }

  // Format B: [D/M/Y, HH:MM (AM/PM)?] Sender:
  m =
    /^\[(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?\]\s*(.*?):\s*$/.exec(
      normalized,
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
    const iso = buildDateISO(a, b, c, hourRaw, min, sec, ampm, dateOrder);
    if (iso) {
      return { sentAt: iso, sentPrecision: hasSec ? "second" : "minute", senderName };
    }
  }

  // Fallback: extract sender name even if bracketed date format is unfamiliar.
  const generic = /^\[[^\]]+\]\s*(.*?):\s*$/.exec(normalized);
  if (generic) {
    return { sentAt: "", sentPrecision: "", senderName: cleanText(generic[1]) };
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
  dateOrder?: DateOrder,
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
  } else if (dateOrder === "MDY") {
    month = a;
    day = b;
    year = c;
  } else if (dateOrder === "DMY") {
    day = a;
    month = b;
    year = c;
  } else if (ampm) {
    // 12-hour AM/PM defaults to US MM/DD/YYYY when ambiguous.
    month = a;
    day = b;
    year = c;
  } else {
    // 24-hour defaults to EU/IT DD/MM/YYYY when ambiguous and no page hint is supplied.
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
  // WhatsApp Web renders message timestamps in the browser's local timezone;
  // construct a local Date so .toISOString() converts accurately to UTC.
  let dt = new Date(year, month - 1, day, hour, min, sec, 0);
  if (Number.isNaN(dt.getTime())) return null;
  // Sanity guard for ambiguous dates (both <= 12): if the chosen order lands in the future
  // (> 24h ahead of now) while swapping month/day lands in the past, use the valid past date.
  if (a < 1000 && a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b) {
    const futureCutoff = Date.now() + 24 * 60 * 60 * 1000;
    if (dt.getTime() > futureCutoff) {
      const alt = new Date(year, day - 1, month, hour, min, sec, 0);
      if (!Number.isNaN(alt.getTime()) && alt.getTime() <= futureCutoff) {
        dt = alt;
      }
    }
  }
  return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
}

interface LocalCalendarDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

const MONTH_NAME_MAP: Record<string, number> = {
  january: 1, jan: 1, gennaio: 1, gen: 1, januar: 1, janvier: 1, enero: 1,
  february: 2, feb: 2, febbraio: 2, februar: 2, "février": 2, fevrier: 2, febrero: 2,
  march: 3, mar: 3, marzo: 3, "märz": 3, marz: 3, mars: 3,
  april: 4, apr: 4, aprile: 4, avril: 4, abril: 4,
  may: 5, maggio: 5, mag: 5, mai: 5, mayo: 5,
  june: 6, jun: 6, giugno: 6, giu: 6, juni: 6, juin: 6, junio: 6,
  july: 7, jul: 7, luglio: 7, lug: 7, juli: 7, juillet: 7, julio: 7,
  august: 8, aug: 8, agosto: 8, ago: 8, "août": 8, aout: 8,
  september: 9, sep: 9, sept: 9, settembre: 9, set: 9, septembre: 9, septiembre: 9,
  october: 10, oct: 10, ottobre: 10, ott: 10, oktober: 10, okt: 10, octobre: 10, octubre: 10,
  november: 11, nov: 11, novembre: 11, noviembre: 11,
  december: 12, dec: 12, dicembre: 12, dic: 12, dezember: 12, dez: 12, "décembre": 12, decembre: 12, diciembre: 12,
};

function isoToLocalCalendarDate(iso: string): LocalCalendarDate | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

/**
 * Parses a WhatsApp Web centered date divider pill ("Today", "Yesterday", "Friday",
 * "12/25/2026", "25/12/2026", "December 10, 2026", "10 dicembre 2026") into a local calendar date.
 */
const FULL_WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, domenica: 0, sonntag: 0, dimanche: 0, domingo: 0,
  monday: 1, "lunedì": 1, lunedi: 1, montag: 1, lundi: 1, lunes: 1,
  tuesday: 2, "martedì": 2, martedi: 2, dienstag: 2, mardi: 2, martes: 2,
  wednesday: 3, "mercoledì": 3, mercoledi: 3, mittwoch: 3, mercredi: 3, "miércoles": 3, miercoles: 3,
  thursday: 4, "giovedì": 4, giovedi: 4, donnerstag: 4, jeudi: 4, jueves: 4,
  friday: 5, "venerdì": 5, venerdi: 5, freitag: 5, vendredi: 5, viernes: 5,
  saturday: 6, sabato: 6, samstag: 6, samedi: 6, "sábado": 6, sabado: 6,
};

export function parseDateDivider(
  raw: string | null | undefined,
  now: Date = new Date(),
  dateOrder?: DateOrder,
): LocalCalendarDate | null {
  const s = cleanText(raw);
  if (!s || s.length > 32) return null;
  const low = s.toLowerCase();
  if (low === "today" || low === "oggi" || low === "hoy" || low === "heute" || low === "aujourd'hui") {
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }
  if (low === "yesterday" || low === "ieri" || low === "ayer" || low === "gestern" || low === "hier") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  }
  if (Object.prototype.hasOwnProperty.call(FULL_WEEKDAY_MAP, low)) {
    const targetDow = FULL_WEEKDAY_MAP[low];
    let diff = (now.getDay() - targetDow + 7) % 7;
    if (diff === 0) diff = 7;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  }
  const dateMatch = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})$/.exec(s);
  if (dateMatch) {
    const iso = buildDateISO(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]), 12, 0, 0, "", dateOrder);
    if (iso) {
      return isoToLocalCalendarDate(iso);
    }
  }
  // Named month: "December 10, 2026" / "Dec 10 2026"
  const mdyNamed = /^([a-zà-ÿ]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(low);
  if (mdyNamed) {
    const month = MONTH_NAME_MAP[mdyNamed[1]];
    const day = Number(mdyNamed[2]);
    const year = Number(mdyNamed[3]);
    if (month && day >= 1 && day <= 31) return { year, month, day };
  }
  // Named month: "10 December 2026" / "10. Dezember 2026" / "10 dicembre 2026"
  const dmyNamed = /^(\d{1,2})\.?\s+(?:de\s+)?([a-zà-ÿ]+)\.?\s+(?:de\s+)?(\d{4})$/i.exec(low);
  if (dmyNamed) {
    const day = Number(dmyNamed[1]);
    const month = MONTH_NAME_MAP[dmyNamed[2]];
    const year = Number(dmyNamed[3]);
    if (month && day >= 1 && day <= 31) return { year, month, day };
  }
  return null;
}

function shiftCalendarDate(d: LocalCalendarDate, deltaDays: number): LocalCalendarDate {
  const dt = new Date(d.year, d.month - 1, d.day + deltaDays);
  return { year: dt.getFullYear(), month: dt.getMonth() + 1, day: dt.getDate() };
}

function parseClockTime(raw: string | null | undefined): { hour: number; min: number } | null {
  const s = cleanText(raw).replace(/\b([ap])\.m\.?/gi, "$1M");
  const m = /^(\d{1,2}):(\d{2})(?:\s*([AaPp][Mm]))?$/.exec(s);
  if (!m) return null;
  let hour = Number(m[1]);
  const min = Number(m[2]);
  const ampm = (m[3] || "").toUpperCase();
  if (ampm === "PM" && hour < 12) hour += 12;
  else if (ampm === "AM" && hour === 12) hour = 0;
  if (hour > 23 || min > 59) return null;
  return { hour, min };
}

function extractBubbleClockTime(row: ElementLike): { hour: number; min: number } | null {
  const meta = row.querySelector('[data-testid="msg-meta"]');
  if (meta) {
    const spans = toArray(meta.querySelectorAll("span"));
    for (let i = spans.length - 1; i >= 0; i--) {
      const parsed = parseClockTime(spans[i].textContent);
      if (parsed) return parsed;
    }
    const direct = parseClockTime(meta.textContent);
    if (direct) return direct;
  }
  // Fallback: scan short leaf spans from end of row (bubble timestamp sits at bottom-right).
  const spans = toArray(row.querySelectorAll("span, div"));
  for (let i = spans.length - 1; i >= 0; i--) {
    const txt = cleanText(spans[i].textContent);
    if (!txt || txt.length > 12) continue;
    const parsed = parseClockTime(txt);
    if (parsed) return parsed;
  }
  return null;
}

function detectOutgoingMessage(row: ElementLike, mainEl: ElementLike, parsedId: ParsedDataID | null): boolean {
  if (parsedId !== null) return parsedId.isFromMe;
  if (
    hasClassToken(row, "message-out") ||
    Boolean(row.closest && row.closest(".message-out")) ||
    Boolean(row.querySelector(".message-out"))
  ) {
    return true;
  }
  if (
    hasClassToken(row, "message-in") ||
    Boolean(row.closest && row.closest(".message-in")) ||
    Boolean(row.querySelector(".message-in"))
  ) {
    return false;
  }
  // Delivery/read checkmarks (✓ / ✓✓ / clock) ONLY appear on outgoing messages.
  if (
    row.querySelector(
      '[data-icon="msg-dblcheck"], [data-icon="msg-check"], [data-icon="msg-time"], [data-icon="status-dblcheck"], [data-icon="status-check"], [data-icon="msg-dblcheck-ack"], [aria-label="Read"], [aria-label="Delivered"], [aria-label="Sent"], [aria-label="Pending"], [aria-label="Letto"], [aria-label="Consegnato"], [aria-label="Inviato"]',
    )
  ) {
    return true;
  }
  // Geometry fallback in real DOM: outgoing bubbles sit on the right half of #main.
  const rowRectFn = (row as unknown as { getBoundingClientRect?: () => { left: number; right: number; width: number } })
    .getBoundingClientRect;
  const mainRectFn = (mainEl as unknown as { getBoundingClientRect?: () => { left: number; right: number; width: number } })
    .getBoundingClientRect;
  if (typeof rowRectFn === "function" && typeof mainRectFn === "function") {
    const mr = mainRectFn.call(mainEl);
    // Measure inner bubble if available (role="row" spans full width).
    const bubble =
      row.querySelector('[data-testid="msg-container"], img[src^="blob:"], .copyable-text') || row;
    const brFn = (bubble as unknown as { getBoundingClientRect?: () => { left: number; right: number; width: number } })
      .getBoundingClientRect;
    if (typeof brFn === "function" && mr.width > 200) {
      const br = brFn.call(bubble);
      if (br.width > 20 && br.width < mr.width * 0.78) {
        const leftGap = br.left - mr.left;
        const rightGap = mr.right - br.right;
        if (leftGap > rightGap + 80) return true;
      }
    }
  }
  return false;
}

function extractMessageMediaThumbUrl(row: ElementLike): string {
  const imgs = toArray(row.querySelectorAll("img[src]"));
  for (const img of imgs) {
    const cls = (img.getAttribute("class") || "").toLowerCase();
    if (cls.includes("emoji") || img.getAttribute("data-plain-text") !== null) {
      continue;
    }
    const src = (img.getAttribute("src") || "").trim();
    if (!src) continue;
    // Skip profile avatars (pps.whatsapp.net) when looking for message media thumbnails.
    if (/^https:\/\/pps\.whatsapp\.net\//i.test(src)) continue;
    if (src.startsWith("blob:") || /^data:image\/(webp|jpeg|png);base64,/i.test(src)) {
      return src;
    }
  }
  return "";
}

const CALL_TEXT_RE = /^(?:video call|voice call|missed video call|missed voice call|group video call|group voice call|videochiamata(?:\s+persa)?|chiamata\s+(?:vocale|persa)|anruf|videoanruf|verpasster\s+(?:video)?anruf|llamada|videollamada|appel(?:\s+vid[eé]o)?)$/i;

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
      icon.includes("video-call") ||
      icon.includes("voice-call") ||
      icon.includes("call-video") ||
      icon.includes("call-voice") ||
      icon.includes("ic-call") ||
      icon.includes("call-log") ||
      icon.includes("missed-call") ||
      icon === "call" ||
      tid.includes("call-log") ||
      tid.includes("call-msg") ||
      aria.includes("video call") ||
      aria.includes("voice call") ||
      aria.includes("missed call") ||
      aria.includes("videochiamata") ||
      aria.includes("chiamata vocale")
    ) {
      return "call";
    }
    if (
      icon.includes("audio") ||
      icon.includes("ptt") ||
      tid.includes("audio") ||
      aria.includes("voice message") ||
      aria.includes("messaggio vocale") ||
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
      aria.includes("open picture") ||
      aria.includes("apri immagine")
    ) {
      return "photo";
    }
  }
  // Text fallback for WhatsApp Web call bubbles rendered without a recognized data-icon.
  for (const el of toArray(row.querySelectorAll("span, div"))) {
    const txt = cleanText(el.textContent);
    if (txt && txt.length <= 32 && CALL_TEXT_RE.test(txt)) {
      return "call";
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
    !low.includes("ultimo accesso") &&
    !low.includes("typing") &&
    !low.includes("sta scrivendo") &&
    !low.includes("click here") &&
    !low.includes("clicca qui")
  ) {
    return true;
  }
  return false;
}

function looksLikeHeaderStatusOrControl(text: string): boolean {
  const low = cleanText(text).toLowerCase();
  if (!low) return true;
  return (
    low === "online" ||
    low === "search" ||
    low === "cerca" ||
    low === "menu" ||
    low.startsWith("last seen") ||
    low.startsWith("ultimo accesso") ||
    low.startsWith("click here") ||
    low.startsWith("clicca qui") ||
    low.includes("typing") ||
    low.includes("sta scrivendo") ||
    low.includes("voice call") ||
    low.includes("video call")
  );
}

function looksLikePureClockTime(text: string): boolean {
  const s = cleanText(text);
  return /^\d{1,2}:\d{2}(?:\s*[AaPp]\.?[Mm]\.?)?$/.test(s);
}

export interface SidebarRowInfo {
  element: ElementLike;
  title: string;
  preview: string;
  lastMessageAt: string;
  timeDayKey: string;
  timeClock: string;
  avatarUrl: string;
  listOrder: number;
  isUnread: boolean;
  isArchived: boolean;
}

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, sun: 0, domenica: 0, dom: 0, sonntag: 0, dimanche: 0, domingo: 0,
  monday: 1, mon: 1, "lunedì": 1, lunedi: 1, lun: 1, montag: 1, lundi: 1, lunes: 1,
  tuesday: 2, tue: 2, "martedì": 2, martedi: 2, mar: 2, dienstag: 2, mardi: 2, martes: 2,
  wednesday: 3, wed: 3, "mercoledì": 3, mercoledi: 3, mer: 3, mittwoch: 3, mercredi: 3, "miércoles": 3, miercoles: 3,
  thursday: 4, thu: 4, "giovedì": 4, giovedi: 4, gio: 4, donnerstag: 4, jeudi: 4, jueves: 4,
  friday: 5, fri: 5, "venerdì": 5, venerdi: 5, ven: 5, freitag: 5, vendredi: 5, viernes: 5,
  saturday: 6, sat: 6, sabato: 6, sab: 6, samstag: 6, samedi: 6, "sábado": 6, sabado: 6,
};

/**
 * Parses WhatsApp Web sidebar timestamp labels ("15:02", "5:51 PM", "Yesterday",
 * "Friday", "12/17/2026", "17/12/2026") into UTC RFC3339 timestamps.
 */
export function parseSidebarTimestamp(
  raw: string | null | undefined,
  now: Date = new Date(),
  dateOrder?: DateOrder,
): string {
  const s = cleanText(raw);
  if (!s || s.length > 24) return "";
  const norm = s.replace(/\b([ap])\.m\.?/gi, "$1M");

  // 1. Clock time today: "15:02" or "3:02 PM"
  const timeMatch = /^(\d{1,2}):(\d{2})(?:\s*([AaPp][Mm]))?$/.exec(norm);
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const min = Number(timeMatch[2]);
    const ampm = (timeMatch[3] || "").toUpperCase();
    if (ampm === "PM" && hour < 12) hour += 12;
    else if (ampm === "AM" && hour === 12) hour = 0;
    if (hour > 23 || min > 59) return "";
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, min, 0, 0);
    if (dt.getTime() > now.getTime() + 5 * 60_000) {
      dt.setDate(dt.getDate() - 1);
    }
    return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  // 2. Yesterday (multi-locale)
  const low = norm.toLowerCase();
  if (low === "yesterday" || low === "ieri" || low === "ayer" || low === "gestern" || low === "hier") {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
    return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  // 3. Weekday name (most recent past weekday within last 7 days)
  if (Object.prototype.hasOwnProperty.call(WEEKDAY_MAP, low)) {
    const targetDow = WEEKDAY_MAP[low];
    let diff = (now.getDay() - targetDow + 7) % 7;
    if (diff === 0) diff = 7;
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff, 12, 0, 0, 0);
    return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  // 4. Calendar date: "12/17/2026", "17/12/2026", "17.12.2026", "2026-12-17"
  const parsedLocale = parseLocaleNumericDate(norm, dateOrder ?? "AUTO", now);
  if (parsedLocale) {
    const dt = new Date(
      parsedLocale.getFullYear(),
      parsedLocale.getMonth(),
      parsedLocale.getDate(),
      12,
      0,
      0,
      0,
    );
    return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const dateMatch = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})$/.exec(norm);
  if (dateMatch) {
    const a = Number(dateMatch[1]);
    const b = Number(dateMatch[2]);
    const c = Number(dateMatch[3]);
    const iso = buildDateISO(a, b, c, 12, 0, 0, "", dateOrder);
    if (iso) return iso;
  }

  return "";
}

/**
 * Extracts a chat/contact avatar URL from an element (prefers pps.whatsapp.net,
 * blob:, or data:image/ while skipping inline emoji <img> tags).
 */
export function extractAvatarUrl(container: ElementLike | null | undefined): string {
  if (!container) return "";
  const imgs = toArray(container.querySelectorAll("img[src]"));
  for (const img of imgs) {
    const cls = (img.getAttribute("class") || "").toLowerCase();
    if (cls.includes("emoji") || img.getAttribute("data-plain-text") !== null) {
      continue;
    }
    const src = (img.getAttribute("src") || "").trim();
    if (!src) continue;
    if (
      /^https:\/\/[^/]*whatsapp\.net\//i.test(src) ||
      src.startsWith("blob:") ||
      /^data:image\/(webp|jpeg|png);base64,/i.test(src)
    ) {
      return src;
    }
  }
  return "";
}

/**
 * Extracts the vertical visual offset (in pixels) of a virtualized WhatsApp Web
 * sidebar row from CSS `transform: translateY(NNNpx)` (or bounding rect fallback).
 */
export function extractRowVisualY(row: ElementLike): number | null {
  let cur: ElementLike | null | undefined = row;
  for (let depth = 0; depth < 6 && cur; depth++) {
    const style = cur.getAttribute("style") || "";
    const m = /translate(?:Y|3d)\(\s*(?:[^,]+,\s*)?(-?\d+(?:\.\d+)?)px/i.exec(style);
    if (m) {
      const y = Number(m[1]);
      if (Number.isFinite(y) && y >= 0) return y;
    }
    cur = (cur as unknown as { parentElement?: ElementLike | null }).parentElement;
  }
  const maybeRect = (row as unknown as { getBoundingClientRect?: () => { top: number } }).getBoundingClientRect;
  if (typeof maybeRect === "function") {
    const top = maybeRect.call(row).top;
    if (Number.isFinite(top)) return Math.max(0, Math.round(top));
  }
  return null;
}

function isoToLocalDayKey(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function extractSidebarRowTimestampParts(
  row: ElementLike,
  title: string,
  preview: string,
  dateOrder: DateOrder,
): { iso: string; dayKey: string; clock: string } {
  const tryRaw = (raw: string | null | undefined) => {
    const iso = parseSidebarTimestamp(raw, new Date(), dateOrder);
    if (!iso) return null;
    const clk = parseClockTime(raw);
    const clock = clk ? `${String(clk.hour).padStart(2, "0")}:${String(clk.min).padStart(2, "0")}` : "";
    return { iso, dayKey: isoToLocalDayKey(iso), clock };
  };
  const secEl = row.querySelector('[data-testid="cell-frame-secondary"]');
  if (secEl) {
    const res = tryRaw(secEl.textContent);
    if (res) return res;
  }
  const candidates = toArray(row.querySelectorAll("span, div"));
  for (const el of candidates) {
    const txt = cleanText(el.textContent);
    if (!txt || txt === title || txt === preview || txt.length > 24) continue;
    const res = tryRaw(txt);
    if (res) return res;
  }
  return { iso: "", dayKey: "", clock: "" };
}

const ARCHIVED_WORD_RE = /^(?:archived|archiviate|archiviati|archivados|archiviert|archiv[eé]s)(?:\s+\d+)?$/i;

export function isArchivedLabel(text: string | null | undefined): boolean {
  const s = cleanText(text);
  if (!s || s.length > 32) return false;
  return ARCHIVED_WORD_RE.test(s);
}

/**
 * Finds the open WhatsApp Web "Archived" left-hand drawer when the user
 * (or Autopilot) has clicked into the Archived folder.
 */
export function findArchivedDrawer(doc: DocumentLike): ElementLike | null {
  const explicit = doc.querySelector('[data-testid="drawer-left"]');
  if (explicit) {
    const header = explicit.querySelector("header, h1, h2");
    if (isArchivedLabel(header?.textContent)) {
      return explicit;
    }
  }

  // Fallback for newer WhatsApp Web builds without data-testid="drawer-left":
  // look for a header containing "Archived" paired with a Back button.
  const headers = toArray(doc.querySelectorAll("header"));
  for (const header of headers) {
    const hasBack = Boolean(
      header.querySelector('[data-icon*="back"]') ||
        header.querySelector('button[aria-label*="Back"]') ||
        header.querySelector('button[aria-label*="Indietro"]') ||
        header.querySelector('[data-testid="btn-closer-drawer"]'),
    );
    if (!hasBack) continue;
    const hText = cleanText(header.textContent);
    if (!isArchivedLabel(hText)) {
      const headingEl = header.querySelector("h1, h2, span[dir='auto'], div[role='heading']");
      if (!isArchivedLabel(headingEl?.textContent)) continue;
    }
    const container =
      (header.closest ? header.closest('[data-testid="drawer-left"]') : null) ||
      (header.closest ? header.closest("div") : null);
    if (container) {
      // Walk up via closest isn't needed if parent container holds list rows; try common ancestors.
      const parentList = container.querySelector('[role="listitem"], [role="row"]');
      if (parentList) return container;
    }
    // Check parent elements via DOM if available (real browser HTMLElement).
    const maybeParent = (header as unknown as { parentElement?: ElementLike | null }).parentElement;
    if (maybeParent) return maybeParent;
    return header;
  }
  return null;
}

/**
 * Finds the "Archived" folder entry button at the top of the main chat list.
 */
export function findArchivedEntryButton(doc: DocumentLike): ElementLike | null {
  const direct =
    doc.querySelector('[data-testid="archived-chatlist-entry"]') ||
    doc.querySelector('[data-testid="archive-chat-list-entry"]');
  if (direct) return direct;

  const side = doc.querySelector("#side") || doc.querySelector("#pane-side") || doc;
  const buttons = toArray(side.querySelectorAll('button, [role="button"]'));
  for (const btn of buttons) {
    const aria = cleanText(btn.getAttribute("aria-label"));
    const txt = cleanText(btn.textContent);
    if (isArchivedLabel(txt) || isArchivedLabel(aria)) {
      return btn;
    }
    if (
      btn.querySelector('[data-icon*="archive"]') &&
      /archived|archiviat|archivad|archiviert|archiv[eé]/i.test(`${txt} ${aria}`)
    ) {
      return btn;
    }
  }
  return null;
}

export function isSidebarRowUnread(row: ElementLike): boolean {
  if (row.querySelector('[data-testid="icon-unread-count"]')) return true;
  const labeled = toArray(row.querySelectorAll("[aria-label]"));
  for (const el of labeled) {
    const aria = (el.getAttribute("aria-label") || "").toLowerCase();
    if (
      aria.includes("unread") ||
      aria.includes("non lett") ||
      aria.includes("no leíd") ||
      aria.includes("no leid") ||
      aria.includes("ungelesen") ||
      aria.includes("non lu")
    ) {
      return true;
    }
  }
  return false;
}

export function inspectSidebarRows(
  doc: DocumentLike,
  dateOrder: DateOrder = detectPageDateOrder(doc),
): {
  rows: SidebarRowInfo[];
  rawRowsFound: number;
  inArchivedView: boolean;
} {
  const archivedDrawer = findArchivedDrawer(doc);
  const inArchivedView = Boolean(archivedDrawer);
  const container = archivedDrawer || doc.querySelector("#pane-side");
  if (!container) return { rows: [], rawRowsFound: 0, inArchivedView };

  const domRows = toArray(container.querySelectorAll('[role="listitem"], [role="row"]'));
  const keyedRows: Array<{ info: SidebarRowInfo; visualY: number | null; domIdx: number }> = [];
  const seen = new Set<string>();

  for (let domIdx = 0; domIdx < domRows.length; domIdx++) {
    const row = domRows[domIdx];
    const titleEl =
      row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
      row.querySelector('[data-testid="cell-frame-title"]') ||
      row.querySelector("span[title]");
    const title = cleanText(titleEl?.getAttribute("title") || titleEl?.textContent);
    if (!title || isArchivedLabel(title) || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());

    // Find preview span distinct from title (including emoji-only previews like ❤️).
    let preview = "";
    const previewEl = row.querySelector('[data-testid="last-msg-status"] + span, [data-testid="last-msg-text"]');
    if (previewEl) {
      preview = cleanText(previewEl.getAttribute("title") || extractTextWithEmojiFallback(previewEl));
    }
    if (!preview) {
      const titled = toArray(row.querySelectorAll("span[title]"));
      for (const el of titled) {
        const val = cleanText(el.getAttribute("title") || extractTextWithEmojiFallback(el));
        if (val && val !== title) {
          preview = val;
          break;
        }
      }
    }

    const visualY = extractRowVisualY(row);
    const listOrder = visualY !== null ? Math.max(1, Math.round(visualY) + 1) : domIdx + 1;
    const tsParts = extractSidebarRowTimestampParts(row, title, preview, dateOrder);
    const avatarUrl = extractAvatarUrl(row);

    keyedRows.push({
      domIdx,
      visualY,
      info: {
        element: row,
        title,
        preview,
        lastMessageAt: tsParts.iso,
        timeDayKey: tsParts.dayKey,
        timeClock: tsParts.clock,
        avatarUrl,
        listOrder,
        isUnread: isSidebarRowUnread(row),
        isArchived: inArchivedView,
      },
    });
  }

  // Sort strictly by visual top-to-bottom order (WhatsApp Web's virtualized list recycles DOM order!).
  keyedRows.sort((a, b) => {
    if (a.visualY !== null && b.visualY !== null && a.visualY !== b.visualY) {
      return a.visualY - b.visualY;
    }
    return a.domIdx - b.domIdx;
  });

  return {
    rows: keyedRows.map((k) => k.info),
    rawRowsFound: domRows.length,
    inArchivedView,
  };
}

function extractSidebarChats(
  doc: DocumentLike,
  dateOrder: DateOrder,
): {
  chats: IngestChat[];
  rowsFound: number;
  inArchivedView: boolean;
} {
  const { rows, rawRowsFound, inArchivedView } = inspectSidebarRows(doc, dateOrder);
  const chats: IngestChat[] = rows.map((r) => ({
    title: r.title,
    is_archived: r.isArchived,
    list_order: r.listOrder,
    avatar_url: r.avatarUrl || undefined,
    last_message_at: r.lastMessageAt || undefined,
    last_message_preview: r.preview || undefined,
  }));
  return { chats, rowsFound: rawRowsFound, inArchivedView };
}

function hasClassToken(el: ElementLike | null | undefined, token: string): boolean {
  if (!el) return false;
  const cls = el.getAttribute("class") || "";
  return cls.split(/\s+/).includes(token);
}

function elementContains(parent: ElementLike, child: ElementLike): boolean {
  if (parent === child) return true;
  if (parent.contains) return parent.contains(child);
  return false;
}

function extractTextWithEmojiFallback(el: ElementLike): string {
  // Real DOM Node: use shared kit extractor to preserve inline emoji <img> alt
  // text alongside prose and strip <svg><title> icon labels automatically.
  const maybeNode = el as unknown as Node;
  if (typeof maybeNode.nodeType === "number" && maybeNode.childNodes) {
    const cleaned = cleanText(extractCleanTextWithEmoji(maybeNode));
    if (cleaned) return cleaned;
  }
  const txt = stripLeakedIconTokens(cleanText(el.textContent));
  if (txt) return txt;
  // Emoji-only messages in WhatsApp Web often render as <img alt="👍" class="emoji">.
  const imgs = toArray(el.querySelectorAll("img[alt]"));
  const alts = imgs.map((i) => cleanText(i.getAttribute("alt"))).filter(Boolean);
  return alts.join("");
}

function extractRowBody(row: ElementLike, quotedEl: ElementLike | null): string {
  const isInsideQuoted = (el: ElementLike): boolean => {
    if (quotedEl && elementContains(quotedEl, el)) return true;
    if (el.closest && el.closest('[data-testid="quoted-message"]')) return true;
    return false;
  };

  // Strategy 1: explicit selectable-text / msg-text elements (skipping nested duplicates).
  const primaryEls = toArray(
    row.querySelectorAll('.selectable-text, [data-testid="selectable-text"], [data-testid="msg-text"]'),
  ).filter((el) => !isInsideQuoted(el));

  const topPrimary = primaryEls.filter(
    (el) => !primaryEls.some((other) => other !== el && elementContains(other, el)),
  );

  const bodyParts: string[] = [];
  for (const el of topPrimary) {
    const chunk = extractTextWithEmojiFallback(el);
    if (chunk && !bodyParts.includes(chunk)) {
      bodyParts.push(chunk);
    }
  }
  if (bodyParts.length > 0) {
    return bodyParts.join("\n").trim();
  }

  // Strategy 2: fallback to directional spans inside [data-pre-plain-text] or .copyable-text.
  const copyRoot =
    row.querySelector("[data-pre-plain-text]") ||
    (row.getAttribute("data-pre-plain-text") ? row : null) ||
    row.querySelector(".copyable-text") ||
    row;

  const fallbackSpans = toArray(copyRoot.querySelectorAll('span[dir="ltr"], span[dir="auto"]')).filter(
    (el) => !isInsideQuoted(el),
  );
  const topFallback = fallbackSpans.filter(
    (el) => !fallbackSpans.some((other) => other !== el && elementContains(other, el)),
  );
  for (const el of topFallback) {
    const chunk = extractTextWithEmojiFallback(el);
    if (!chunk || looksLikePureClockTime(chunk)) continue;
    if (!bodyParts.includes(chunk)) {
      bodyParts.push(chunk);
    }
  }
  if (bodyParts.length > 0) {
    return bodyParts.join("\n").trim();
  }

  // Strategy 3: call bubble cards (e.g. "Video call" / "19 minutes" / "No answer").
  // Exclude SVG <title> icon names such as "tail-out" or "wds-ic-call-video-made-filled".
  const ICON_TOKEN_RE = /^(?:tail-in|tail-out|wds-ic-|ic-|msg-|status-|ptt-|audio-|video-|call-)/i;
  const callLeaves = toArray(row.querySelectorAll("span, div")).filter((el) => {
    if (isInsideQuoted(el)) return false;
    if (el.getAttribute("data-icon") !== null) return false;
    if (el.closest && el.closest("[data-icon], svg")) return false;
    if (el.querySelector("svg")) return false;
    const nested = toArray(el.querySelectorAll("span, div"));
    return nested.length === 0;
  });
  const callParts: string[] = [];
  let sawCallLabel = false;
  for (const el of callLeaves) {
    const chunk = cleanText(el.textContent);
    if (!chunk || looksLikePureClockTime(chunk) || chunk.length > 64) continue;
    if (ICON_TOKEN_RE.test(chunk)) continue;
    if (CALL_TEXT_RE.test(chunk)) sawCallLabel = true;
    if (!callParts.includes(chunk)) callParts.push(chunk);
  }
  if (sawCallLabel && callParts.length > 0) {
    return stripLeakedIconTokens(callParts.join(" · "));
  }
  return "";
}

interface ActiveChatProbe {
  mainHeaderHasTitle: boolean;
  mainDataIdCount: number;
  mainDataIdParsedCount: number;
  mainDataIdSampleShape: string;
  mainPrePlainTextCount: number;
  mainMessageInOutCount: number;
  mainSelectableTextCount: number;
  mainCopyableTextCount: number;
}

function extractActiveChat(
  doc: DocumentLike,
  dateOrder: DateOrder,
  sidebarChats: IngestChat[] = [],
): {
  chat: IngestChat | null;
  messages: IngestMessage[];
  rowsFound: number;
  isGroup: boolean;
  probe: ActiveChatProbe;
} {
  const emptyProbe: ActiveChatProbe = {
    mainHeaderHasTitle: false,
    mainDataIdCount: 0,
    mainDataIdParsedCount: 0,
    mainDataIdSampleShape: "",
    mainPrePlainTextCount: 0,
    mainMessageInOutCount: 0,
    mainSelectableTextCount: 0,
    mainCopyableTextCount: 0,
  };
  const main = doc.querySelector("#main");
  if (!main) return { chat: null, messages: [], rowsFound: 0, isGroup: false, probe: emptyProbe };

  const header = main.querySelector("header");
  let title = "";
  let subtitle = "";
  if (header) {
    const titleEl =
      header.querySelector('[data-testid="conversation-info-header-chat-title"]') ||
      header.querySelector('span[dir="auto"][title]') ||
      header.querySelector("span[title]");
    title = cleanText(titleEl?.getAttribute("title") || titleEl?.textContent);

    // Fallback when WhatsApp Web omits the title attribute on #main header spans.
    if (!title) {
      const headerCandidates = toArray(
        header.querySelectorAll('h1, h2, [role="button"] span[dir="auto"], span[dir="auto"]'),
      );
      for (const cand of headerCandidates) {
        const val = cleanText(cand.getAttribute("title") || cand.textContent);
        if (val && !looksLikeHeaderStatusOrControl(val)) {
          title = val;
          break;
        }
      }
    }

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
    if (!subtitle && title) {
      const autoSpans = toArray(header.querySelectorAll('span[dir="auto"]'));
      for (const sp of autoSpans) {
        const val = cleanText(sp.textContent);
        if (val && val !== title && !looksLikeHeaderStatusOrControl(val)) {
          subtitle = val;
          break;
        }
      }
    }
  }

  const rawDataIdEls = toArray(main.querySelectorAll("[data-id]"));
  const rawPreEls = toArray(main.querySelectorAll("[data-pre-plain-text]"));
  const rawInOutEls = toArray(main.querySelectorAll('.message-in, .message-out, [data-testid="msg-container"]'));
  const rawSelectableEls = toArray(main.querySelectorAll('.selectable-text, [data-testid="selectable-text"]'));
  const rawCopyableEls = toArray(main.querySelectorAll(".copyable-text"));

  let parsedDataIdCount = 0;
  let sampleShape = "";
  const candidateRows: Array<{ el: ElementLike; parsedId: ParsedDataID | null }> = [];

  // Strategy 1: [data-id] message wrappers.
  for (const el of rawDataIdEls) {
    const rawId = el.getAttribute("data-id");
    if (!sampleShape && rawId) {
      sampleShape = redactDataIdShape(rawId);
    }
    const parsedId = parseDataId(rawId);
    if (!parsedId) continue;
    parsedDataIdCount += 1;
    // Skip if nested inside an already collected [data-id] wrapper.
    if (candidateRows.some((c) => elementContains(c.el, el))) continue;
    candidateRows.push({ el, parsedId });
  }

  // Strategy 2: .message-in / .message-out / [data-testid="msg-container"] fallback
  // (covers messages whose [data-id] is missing, moved to a different ancestor, or uses a new format).
  for (const el of rawInOutEls) {
    if (candidateRows.some((c) => elementContains(c.el, el) || elementContains(el, c.el))) {
      continue;
    }
    const nearIdEl =
      (el.getAttribute("data-id") ? el : null) ||
      (el.closest ? el.closest("[data-id]") : null) ||
      el.querySelector("[data-id]");
    const parsedId = parseDataId(nearIdEl?.getAttribute("data-id"));
    candidateRows.push({ el, parsedId });
  }

  // Strategy 2b: call log cards rendered inside [role="row"] without [data-id] or .message-in/out.
  for (const el of toArray(main.querySelectorAll('[role="row"]'))) {
    if (candidateRows.some((c) => elementContains(c.el, el) || elementContains(el, c.el))) {
      continue;
    }
    if (detectMediaType(el) === "call") {
      candidateRows.push({ el, parsedId: null });
    }
  }

  // Strategy 3: bare [data-pre-plain-text] containers if neither [data-id] nor .message-in/out matched.
  if (candidateRows.length === 0) {
    for (const el of rawPreEls) {
      if (candidateRows.some((c) => elementContains(c.el, el) || elementContains(el, c.el))) {
        continue;
      }
      const nearIdEl = el.closest ? el.closest("[data-id]") : null;
      const parsedId = parseDataId(nearIdEl?.getAttribute("data-id"));
      candidateRows.push({ el, parsedId });
    }
  }

  // Pre-parse [data-pre-plain-text] and bubble clock times for every candidate row
  // so both date divider pills AND neighboring text messages anchor media/audio/emoji dates!
  const parsedPreList: Array<ParsedPrePlainText | null> = candidateRows.map(({ el: row }) => {
    const preEl = row.getAttribute("data-pre-plain-text")
      ? row
      : row.querySelector("[data-pre-plain-text]") ||
        (row.closest ? row.closest("[data-pre-plain-text]") : null);
    return parsePrePlainText(preEl?.getAttribute("data-pre-plain-text"), dateOrder);
  });
  const bubbleClockList: Array<{ hour: number; min: number } | null> = candidateRows.map(
    ({ el: row }, idx) => (parsedPreList[idx]?.sentAt ? null : extractBubbleClockTime(row)),
  );

  // Walk ALL non-header, non-footer nodes in #main in strict DOM order so date divider pills
  // (whether [role="row"], [tabindex="-1"], sticky header, or plain <span>) and message rows
  // are interleaved accurately — never falling back to Today's date for old media/audio!
  const footer = main.querySelector("footer");
  const candidateIndexByEl = new Map<ElementLike, number>();
  candidateRows.forEach((c, idx) => candidateIndexByEl.set(c.el, idx));

  const timelineNodes = toArray(
    main.querySelectorAll(
      '[role="row"], [data-id], .message-in, .message-out, [data-testid="msg-container"], [tabindex="-1"], span, div',
    ),
  );
  const rowDate: Array<LocalCalendarDate | null> = candidateRows.map(() => null);
  const hadDividerBefore: boolean[] = candidateRows.map(() => false);
  const seenRowIdx = new Set<number>();
  let runningDate: LocalCalendarDate | null = null;
  let firstDividerDate: LocalCalendarDate | null = null;
  let sawDividerSinceLastRow = false;
  const now = new Date();

  for (const node of timelineNodes) {
    if ((header && elementContains(header, node)) || (footer && elementContains(footer, node))) {
      continue;
    }
    const directRowIdx = candidateIndexByEl.get(node);
    if (directRowIdx !== undefined) {
      if (!seenRowIdx.has(directRowIdx)) {
        seenRowIdx.add(directRowIdx);
        hadDividerBefore[directRowIdx] = sawDividerSinceLastRow;
        sawDividerSinceLastRow = false;
        const preCal = isoToLocalCalendarDate(parsedPreList[directRowIdx]?.sentAt || "");
        if (preCal) {
          runningDate = preCal;
          rowDate[directRowIdx] = preCal;
        } else if (runningDate) {
          rowDate[directRowIdx] = runningDate;
        }
      }
      continue;
    }

    // Skip anything inside a message row or wrapping a message row when looking for pure date divider pills.
    if (candidateRows.some((c) => elementContains(c.el, node) || elementContains(node, c.el))) {
      continue;
    }
    const txt = cleanText(node.textContent);
    if (txt.length < 3 || txt.length > 32) continue;
    const divDate = parseDateDivider(txt, now, dateOrder);
    if (divDate) {
      runningDate = divDate;
      if (!firstDividerDate) firstDividerDate = divDate;
      sawDividerSinceLastRow = true;
    }
  }

  // Backward propagation for leading media/emoji messages at the top of the viewport
  // that share the exact same date section (no divider between them) with a following dated message.
  for (let i = candidateRows.length - 2; i >= 0; i--) {
    if (rowDate[i] || hadDividerBefore[i + 1] || !rowDate[i + 1]) continue;
    const curClk = bubbleClockList[i];
    const nextPre = parsedPreList[i + 1]?.sentAt ? new Date(parsedPreList[i + 1]!.sentAt) : null;
    const nextClk =
      bubbleClockList[i + 1] ||
      (nextPre && !Number.isNaN(nextPre.getTime())
        ? { hour: nextPre.getHours(), min: nextPre.getMinutes() }
        : null);
    if (!curClk || !nextClk || curClk.hour * 60 + curClk.min <= nextClk.hour * 60 + nextClk.min) {
      rowDate[i] = rowDate[i + 1];
    }
  }

  // Look up matching sidebar chat's lastMessageAt only as a last-resort anchor when
  // #main has ZERO date dividers and ZERO [data-pre-plain-text] timestamps (e.g. single-audio chat).
  const hasAnyMainDateAnchor = Boolean(firstDividerDate || rowDate.some((d) => d !== null));
  let sidebarFallbackDate: LocalCalendarDate | null = null;
  if (!hasAnyMainDateAnchor && title) {
    const titleLow = cleanText(title).toLowerCase();
    const matchedSidebar = sidebarChats.find(
      (c) => cleanText(c.title).toLowerCase() === titleLow && Boolean(c.last_message_at),
    );
    if (matchedSidebar?.last_message_at) {
      sidebarFallbackDate = isoToLocalCalendarDate(matchedSidebar.last_message_at);
    }
  }

  let detectedJid = "";
  for (const c of candidateRows) {
    if (c.parsedId?.chatJid) {
      detectedJid = c.parsedId.chatJid;
      break;
    }
  }

  const isGroupFromHeader = looksLikeGroupSubtitle(subtitle);
  const messages: IngestMessage[] = [];

  for (let rowIdx = 0; rowIdx < candidateRows.length; rowIdx++) {
    const { el: row, parsedId } = candidateRows[rowIdx];
    const parsedPre = parsedPreList[rowIdx];

    // Extract quoted reply if present.
    let quotedSender = "";
    let quotedBody = "";
    const quotedEl =
      row.querySelector('[data-testid="quoted-message"]') ||
      row.querySelector('[aria-label*="Quoted"]') ||
      row.querySelector('[aria-label*="Citato"]');
    if (quotedEl) {
      const qSpans = toArray(quotedEl.querySelectorAll('span[dir="auto"], span.quoted-mention'));
      if (qSpans.length >= 2) {
        quotedSender = cleanText(qSpans[0].textContent);
        quotedBody = cleanText(qSpans.slice(1).map((s) => cleanText(s.textContent)).join(" "));
      } else {
        quotedBody = cleanText(quotedEl.textContent);
      }
    }

    const body = extractRowBody(row, quotedEl);
    const mediaType = detectMediaType(row);
    const mediaThumbUrl = mediaType === "photo" || mediaType === "video" || mediaType === "sticker"
      ? extractMessageMediaThumbUrl(row)
      : "";
    if (!body && !mediaType) continue;

    const chatJid = parsedId?.chatJid || detectedJid;
    if (!chatJid && !title) continue;

    const isFromMe = detectOutgoingMessage(row, main, parsedId);
    const isGroup = chatJid.endsWith("@g.us") || isGroupFromHeader;
    const senderName =
      parsedPre?.senderName ||
      (isFromMe ? "You" : !isGroup ? title : "");

    let sentAt = parsedPre?.sentAt || "";
    let sentPrecision = parsedPre?.sentPrecision || "";
    if (!sentAt) {
      const clock = bubbleClockList[rowIdx];
      if (clock) {
        let calDate = rowDate[rowIdx];
        if (!calDate && firstDividerDate) {
          // Message sits above the first visible date divider (e.g. above "Yesterday" -> 1 day earlier).
          calDate = shiftCalendarDate(firstDividerDate, -1);
        }
        if (!calDate && sidebarFallbackDate) {
          calDate = sidebarFallbackDate;
        }
        // NEVER fabricate Today's date when no calendar anchor is visible — skip unanchored
        // bubbles completely so the backend never falls back to sent_at = now() (Today/Yesterday).
        if (!calDate) {
          continue;
        } else {
          const dt = new Date(calDate.year, calDate.month - 1, calDate.day, clock.hour, clock.min, 0, 0);
          if (!Number.isNaN(dt.getTime())) {
            sentAt = dt.toISOString().replace(/\.\d{3}Z$/, "Z");
            sentPrecision = "minute";
          }
        }
      }
    }

    messages.push({
      chat_jid: chatJid || undefined,
      chat_title: title || undefined,
      chat_type: isGroup ? "group" : "dm",
      message_uid: parsedId?.messageUid || undefined,
      sender_jid: parsedId?.senderJid,
      sender_name: senderName || undefined,
      body: body || undefined,
      quoted_sender: quotedSender || undefined,
      quoted_body: quotedBody || undefined,
      media_type: mediaType || undefined,
      media_thumb_url: mediaThumbUrl || undefined,
      sent_at: sentAt || undefined,
      sent_precision: sentPrecision || undefined,
      is_from_me: isFromMe,
      source: "extension",
    });
  }

  const isGroup = detectedJid.endsWith("@g.us") || isGroupFromHeader;
  const headerAvatarUrl = extractAvatarUrl(header);
  const chat: IngestChat | null =
    title || detectedJid
      ? {
          jid: detectedJid || undefined,
          title: title || undefined,
          chat_type: isGroup ? "group" : "dm",
          avatar_url: headerAvatarUrl || undefined,
          participant_names: isGroup && subtitle ? subtitle : undefined,
        }
      : null;

  return {
    chat,
    messages,
    rowsFound: candidateRows.length,
    isGroup,
    probe: {
      mainHeaderHasTitle: Boolean(title),
      mainDataIdCount: rawDataIdEls.length,
      mainDataIdParsedCount: parsedDataIdCount,
      mainDataIdSampleShape: sampleShape,
      mainPrePlainTextCount: rawPreEls.length,
      mainMessageInOutCount: rawInOutEls.length,
      mainSelectableTextCount: rawSelectableEls.length,
      mainCopyableTextCount: rawCopyableEls.length,
    },
  };
}

const NON_MEMBER_ROW_RE =
  /^(?:add member|aggiungi membr|invite to group|invita nel gruppo|view all|mostra tutti|vedi tutti|see all|exit group|esci dal gruppo|report group|segnala gruppo|media,?\s*links|file multimediali|starred messages|messaggi importanti|mute notifications|disattiva notifiche|disappearing messages|messaggi effimeri|chat lock|lucchetto|encryption|crittografia|group permissions|autorizzazioni|group settings|impostazioni|search|cerca|past members|ex membri|community|comunità|add group description|aggiungi descrizione|clear chat|svuota chat|delete chat|elimina chat|export chat|esporta chat|block|blocca)/i;

const ADMIN_BADGE_RE = /^(?:group admin|admin(?:istrator)?(?:\s+del\s+gruppo)?|gruppenadmin|admin du groupe|admin\.?\s+del\s+grupo)$/i;
const SELF_NAME_RE = /^(?:you|tu|du|vous|tú)$/i;
const PHONE_RE = /\+\d[\d\s\-()]{6,20}\d/;

function extractGroupMembersFromContainer(
  container: ElementLike | null,
  activeChat: IngestChat | null,
): IngestChatMember[] {
  if (!container || !activeChat || activeChat.chat_type !== "group") return [];
  const rawRows = toArray(
    container.querySelectorAll('[role="listitem"], [data-testid="cell-frame-container"]'),
  );
  // Deduplicate nested containers (keep outer listitem when it contains cell-frame-container).
  const rows = rawRows.filter(
    (el) => !rawRows.some((other) => other !== el && elementContains(other, el)),
  );
  const out: IngestChatMember[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const fullText = cleanText(row.textContent);
    if (!fullText || fullText.length > 260) continue;
    if (NON_MEMBER_ROW_RE.test(fullText)) continue;

    // Collect distinct text pieces from spans/titles inside the row.
    const pieces: string[] = [];
    const seenPieces = new Set<string>();
    const addPiece = (raw: string | null | undefined) => {
      const s = cleanText(raw);
      if (!s || s.length > 180) return;
      const key = s.toLowerCase();
      if (seenPieces.has(key)) return;
      seenPieces.add(key);
      pieces.push(s);
    };

    const primaryTitleEl =
      row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
      row.querySelector('[data-testid="cell-frame-title"]') ||
      row.querySelector('span[dir="auto"][title]') ||
      row.querySelector("span[title]");
    if (primaryTitleEl) {
      addPiece(primaryTitleEl.getAttribute("title") || primaryTitleEl.textContent);
    }
    for (const el of toArray(row.querySelectorAll("span[title], span[dir='auto'], div[dir='auto']"))) {
      // Skip wrapper nodes that just concatenate multiple child spans.
      const subSpans = toArray(el.querySelectorAll("span"));
      if (subSpans.length > 2) continue;
      addPiece(el.getAttribute("title") || el.textContent);
    }
    if (pieces.length === 0) continue;
    if (NON_MEMBER_ROW_RE.test(pieces[0])) continue;

    let displayName = "";
    let pushName = "";
    let phone = "";
    let role = "member";
    let about = "";
    let isSelf = false;

    for (const p of pieces) {
      if (ADMIN_BADGE_RE.test(p)) {
        role = "admin";
        continue;
      }
      if (NON_MEMBER_ROW_RE.test(p)) continue;
      if (p.startsWith("~")) {
        const cleaned = cleanText(p.replace(/^~+\s*/, ""));
        if (cleaned && !pushName) pushName = cleaned;
        continue;
      }
      const pm = PHONE_RE.exec(p);
      if (pm && !phone) {
        phone = cleanText(pm[0]);
      }
      if (!displayName) {
        displayName = p;
        if (SELF_NAME_RE.test(p)) isSelf = true;
        continue;
      }
      if (!about && p !== displayName && p !== phone && p !== pushName && !ADMIN_BADGE_RE.test(p)) {
        about = p;
      }
    }

    if (!displayName && pushName) displayName = pushName;
    if (!displayName && phone) displayName = phone;
    if (!displayName || NON_MEMBER_ROW_RE.test(displayName)) continue;

    const avatarUrl = extractAvatarUrl(row);
    // Require at least one member signal (avatar, ~pushName, phone, admin badge, You, or bio)
    // so settings buttons in Group Info are never mistaken for group members.
    if (!avatarUrl && !pushName && !phone && role !== "admin" && !isSelf && !about) {
      continue;
    }

    const dedupKey = `${(phone || displayName).toLowerCase()}|${pushName.toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      chat_jid: activeChat.jid || undefined,
      chat_title: activeChat.title || undefined,
      display_name: displayName,
      push_name: pushName || undefined,
      phone: phone || undefined,
      role,
      about: about || undefined,
      avatar_url: avatarUrl || undefined,
      is_self: isSelf || undefined,
    });
  }
  return out;
}

function extractRightDrawer(
  doc: DocumentLike,
  activeChat: IngestChat | null,
): {
  contact: IngestContact | null;
  chatPatch: IngestChat | null;
  members: IngestChatMember[];
  hasDrawer: boolean;
} {
  const drawer =
    doc.querySelector('[data-testid="drawer-right"]') ||
    doc.querySelector('[data-testid="contact-info-drawer"]') ||
    doc.querySelector('[data-testid="group-info-drawer"]') ||
    doc.querySelector("aside");

  // Also capture group members from an open "View all / Search members" dialog if present.
  const memberList: IngestChatMember[] = [];
  const memberDedup = new Set<string>();
  const addMembers = (list: IngestChatMember[]) => {
    for (const m of list) {
      const k = `${(m.phone || m.display_name || "").toLowerCase()}|${(m.push_name || "").toLowerCase()}`;
      if (!k || memberDedup.has(k)) continue;
      memberDedup.add(k);
      memberList.push(m);
    }
  };
  if (activeChat?.chat_type === "group") {
    if (drawer) addMembers(extractGroupMembersFromContainer(drawer, activeChat));
    for (const dlg of toArray(doc.querySelectorAll('[role="dialog"]'))) {
      addMembers(extractGroupMembersFromContainer(dlg, activeChat));
    }
  }

  if (!drawer) {
    return { contact: null, chatPatch: null, members: memberList, hasDrawer: false };
  }

  const text = cleanText(drawer.textContent);
  if (!text) return { contact: null, chatPatch: null, members: memberList, hasDrawer: true };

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
    const chatPatch: IngestChat | null = description
      ? {
          jid: activeChat.jid,
          title: activeChat.title || drawerName || undefined,
          chat_type: "group",
          description,
        }
      : null;
    return {
      contact: null,
      chatPatch,
      members: memberList,
      hasDrawer: true,
    };
  }

  if (!phone && !about && !drawerName) {
    return { contact: null, chatPatch: null, members: memberList, hasDrawer: true };
  }

  const drawerAvatarUrl = extractAvatarUrl(drawer);
  return {
    contact: {
      jid: activeChat?.jid && !activeChat.jid.endsWith("@g.us") ? activeChat.jid : undefined,
      phone: phone || undefined,
      full_name: activeChat?.title || drawerName || undefined,
      about: about || undefined,
      avatar_url: drawerAvatarUrl || undefined,
    },
    chatPatch: null,
    members: memberList,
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
  const dateOrder = detectPageDateOrder(doc);
  const sidebar = extractSidebarChats(doc, dateOrder);
  const active = extractActiveChat(doc, dateOrder, sidebar.chats);
  const drawer = extractRightDrawer(doc, active.chat);

  const chats: IngestChat[] = [...sidebar.chats];
  if (active.chat) {
    // If the user/Autopilot is inside the Archived drawer and this active chat appears there, tag it archived.
    if (sidebar.inArchivedView) {
      const activeNorm = cleanText(active.chat.title).toLowerCase();
      const matchesArchivedList =
        !activeNorm ||
        sidebar.chats.some((c) => cleanText(c.title).toLowerCase() === activeNorm);
      if (matchesArchivedList) {
        active.chat.is_archived = true;
        for (const msg of active.messages) {
          msg.chat_is_archived = true;
        }
      }
    }
    chats.push(active.chat);
  }
  if (drawer.chatPatch) {
    chats.push(drawer.chatPatch);
  }

  const contacts: IngestContact[] = [];
  if (drawer.contact) {
    contacts.push(drawer.contact);
  }

  const surface =
    active.messages.length > 0
      ? sidebar.inArchivedView
        ? "archived_chat"
        : "active_chat"
      : sidebar.inArchivedView
        ? "archived_list"
        : "chat_list";
  const batch: IngestBatchPayload = {
    source: "extension",
    surface,
    page_url: pageUrl,
    contacts,
    chats,
    messages: active.messages,
    members: drawer.members.length > 0 ? drawer.members : undefined,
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
    mainHeaderHasTitle: active.probe.mainHeaderHasTitle,
    mainDataIdCount: active.probe.mainDataIdCount,
    mainDataIdParsedCount: active.probe.mainDataIdParsedCount,
    mainDataIdSampleShape: active.probe.mainDataIdSampleShape,
    mainPrePlainTextCount: active.probe.mainPrePlainTextCount,
    mainMessageInOutCount: active.probe.mainMessageInOutCount,
    mainSelectableTextCount: active.probe.mainSelectableTextCount,
    mainCopyableTextCount: active.probe.mainCopyableTextCount,
    inArchivedView: sidebar.inArchivedView,
    hasArchivedButton: Boolean(findArchivedEntryButton(doc)),
    scannedAt: new Date().toISOString(),
  };

  return { batch, diagnostics };
}

const OLDER_MESSAGES_TRIGGER_RE =
  /(?:click here to get older messages|get older messages from your phone|load earlier messages|load older messages|clicca qui per (?:ottenere|vedere|scaricare) i messaggi precedenti|carica messaggi precedenti|klicke hier,?\s*um ältere nachrichten|haz clic aqu[ií] para obtener mensajes anteriores|cliquez ici pour obtenir les messages)/i;

const MEDIA_SIZE_PILL_RE = /^\s*(?:hd\s*\(?\s*)?\d+(?:[.,]\d+)?\s*(?:b|kb|mb|gb)\s*\)?\s*$/i;

/**
 * Finds the WhatsApp Web pill at the top of an active chat that requests older
 * synced messages from the linked phone ("Click here to get older messages from your phone.").
 */
export function findOlderMessagesTrigger(doc: DocumentLike): ElementLike | null {
  const main = doc.querySelector("#main");
  if (!main) return null;
  const header = main.querySelector("header");
  const footer = main.querySelector("footer");

  const candidates = toArray(
    main.querySelectorAll('button, [role="button"], [tabindex="0"], span[dir="auto"], div'),
  );
  for (const el of candidates) {
    if ((header && elementContains(header, el)) || (footer && elementContains(footer, el))) {
      continue;
    }
    if (el.closest && el.closest("[data-id], .message-in, .message-out")) {
      continue;
    }
    const txt = cleanText(el.textContent);
    if (!txt || txt.length > 110) continue;
    if (!OLDER_MESSAGES_TRIGGER_RE.test(txt)) continue;
    // Prefer the clickable button wrapper if we matched an inner span.
    const clickable =
      (el.closest && (el.closest("button") || el.closest('[role="button"]'))) || el;
    return clickable;
  }
  return null;
}

/**
 * Finds inline undownloaded photo/video/sticker download overlay pills inside
 * visible #main message bubbles (e.g. "↓ 177 kB", "↓ 570 kB", media-download icon).
 * Strictly skips document/PDF bubbles so Chrome never triggers file downloads to disk.
 */
export function findInlineMediaDownloadButtons(doc: DocumentLike): ElementLike[] {
  const main = doc.querySelector("#main");
  if (!main) return [];
  const header = main.querySelector("header");
  const footer = main.querySelector("footer");

  const msgRows = toArray(
    main.querySelectorAll('[data-id], .message-in, .message-out, [data-testid="msg-container"]'),
  );
  const topRows = msgRows.filter(
    (el) => !msgRows.some((other) => other !== el && elementContains(other, el)),
  );

  const buttons: ElementLike[] = [];
  const seen = new Set<ElementLike>();

  for (const row of topRows) {
    if ((header && elementContains(header, row)) || (footer && elementContains(footer, row))) {
      continue;
    }
    // NEVER click download on document/PDF/file messages (would save files to ~/Downloads).
    const mType = detectMediaType(row);
    if (mType === "document" || mType === "audio" || mType === "call") continue;
    if (row.querySelector('[data-icon*="document"], [data-testid*="document"]')) continue;
    const rowText = cleanText(row.textContent);
    if (/\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|csv|txt)\b/i.test(rowText)) continue;

    // Look for explicit media download icon or size-pill button inside this bubble.
    const clickables = toArray(
      row.querySelectorAll(
        'button, [role="button"], [data-testid*="media-download"], [data-testid*="download"], [data-icon*="download"]',
      ),
    );
    for (const el of clickables) {
      const target =
        (el.closest && (el.closest("button") || el.closest('[role="button"]'))) || el;
      if (seen.has(target)) continue;

      const aria = cleanText(target.getAttribute("aria-label")).toLowerCase();
      const icon = cleanText(
        target.getAttribute("data-icon") ||
          target.querySelector("[data-icon]")?.getAttribute("data-icon"),
      ).toLowerCase();
      const tid = cleanText(
        target.getAttribute("data-testid") ||
          target.querySelector("[data-testid]")?.getAttribute("data-testid"),
      ).toLowerCase();
      const txt = cleanText(target.textContent);

      // Never click forward, react, menu, or play buttons.
      if (
        aria.includes("forward") ||
        aria.includes("inoltra") ||
        aria.includes("react") ||
        aria.includes("reagisci") ||
        aria.includes("menu") ||
        aria.includes("context") ||
        icon.includes("forward") ||
        icon.includes("react") ||
        icon.includes("down-context")
      ) {
        continue;
      }

      const isDownloadIcon =
        icon.includes("media-download") ||
        icon === "download" ||
        icon.includes("ic-download") ||
        icon.includes("arrow-down") ||
        tid.includes("media-download");
      const isDownloadAria =
        aria.includes("download") ||
        aria.includes("scarica") ||
        aria.includes("herunterladen") ||
        aria.includes("télécharger") ||
        aria.includes("descargar");
      const isSizePill = MEDIA_SIZE_PILL_RE.test(txt);

      if (isDownloadIcon || isDownloadAria || isSizePill) {
        seen.add(target);
        buttons.push(target);
        break; // At most 1 download pill per message bubble
      }
    }
  }
  return buttons;
}
