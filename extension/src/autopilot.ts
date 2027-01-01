// Pure state definitions, SHA-256 title hashing, and WhatsApp Web circuit breakers
// for the opt-in PocketContext Echo Autopilot (full-speed ON/OFF).

import type { DocumentLike } from "./dom";
import { shouldSkipUnchangedThread } from "./kit";

export type EnrichmentKind = "chats" | "history" | "contacts" | "groups" | "archived";

export const ALL_ENRICHMENT_KINDS: EnrichmentKind[] = [
  "chats",
  "history",
  "contacts",
  "groups",
  "archived",
];

export type AutopilotStatus = "idle" | "running" | "blocked";
export type AutopilotScope = "all" | "archived" | "current";

export interface EnrichmentItem {
  key: string;
  kind: EnrichmentKind;
  title_hash: string;
  chat_type: string;
  priority: number;
}

export interface TrackedChatEntry {
  dayKey: string;       // local YYYY-MM-DD parsed from sidebar timestamp (stable across "15:02" -> "Yesterday" -> "12/27/2026")
  clock: string;        // HH:MM when sidebar displays a clock time, else ""
  preview: string;      // normalized last message preview visible in sidebar
  isArchived: boolean;
  isGroup?: boolean;
  hadHistory: boolean;
  hadInfo: boolean;
  syncedAt: number;
}

export type TrackedChatsMap = Record<string, TrackedChatEntry>;

export interface AutopilotConfig {
  settleMs: number;
  scrollSteps: number;
  kinds: Record<EnrichmentKind, boolean>;
  skipUnread: boolean;
  skipUnchanged: boolean;
  downloadMedia: boolean;
}

export interface AutopilotState {
  status: AutopilotStatus;
  scope: AutopilotScope;
  dayKey: string;
  visitedToday: number;
  skippedUnchangedInRun: number;
  visitedHashes: string[];
  skippedHashes: string[];
  tabId: number | null;
  currentChatLabel: string;
  serverCounts: Record<EnrichmentKind, number>;
  lastVisitedLabel: string;
  lastActionAt: string;
  lastMessage: string;
  blockedReason: string;
}

export type AttemptedMap = Record<string, number>;

export const DEFAULT_ATTEMPTED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function defaultAutopilotConfig(): AutopilotConfig {
  return {
    settleMs: 1_200,
    scrollSteps: 15,
    kinds: {
      chats: true,
      history: true,
      contacts: true,
      groups: true,
      archived: true,
    },
    skipUnread: true,
    skipUnchanged: true,
    downloadMedia: true,
  };
}

export function defaultAutopilotState(dayKey: string): AutopilotState {
  return {
    status: "idle",
    scope: "all",
    dayKey,
    visitedToday: 0,
    skippedUnchangedInRun: 0,
    visitedHashes: [],
    skippedHashes: [],
    tabId: null,
    currentChatLabel: "",
    serverCounts: {
      chats: 0,
      history: 0,
      contacts: 0,
      groups: 0,
      archived: 0,
    },
    lastVisitedLabel: "",
    lastActionAt: "",
    lastMessage: "Idle. Downloads changed/new chats newest → oldest until you Stop.",
    blockedReason: "",
  };
}

export interface SidebarChatSnapshot {
  dayKey: string;
  clock: string;
  preview: string;
  isArchived: boolean;
}

/**
 * Decides whether a visible WhatsApp sidebar chat can be safely skipped by Autopilot
 * because its tracked state matches the last completed sync and all requested facets
 * (history / contact+group info) were already captured.
 *
 * Midnight-safe: if a chat was tracked today with clock "15:02" (dayKey "2026-12-27")
 * and tomorrow WhatsApp displays "Yesterday" (same dayKey "2026-12-27", clock "") with
 * the same preview, it stays recognized as unchanged!
 */
export function shouldSkipUnchangedChat(
  current: SidebarChatSnapshot,
  tracked: TrackedChatEntry | undefined,
  opts: { wantsHistory: boolean; wantsContacts: boolean; wantsGroups: boolean },
): boolean {
  if (!tracked) return false;
  if (tracked.isArchived !== current.isArchived) return false;
  const normPreview = normalizeTitleForHash(current.preview);
  const trackedPreview = normalizeTitleForHash(tracked.preview);
  if (trackedPreview !== normPreview) {
    return false;
  }
  // If we have no timestamp signal at all AND no preview, never falsely skip.
  if (!current.dayKey && !current.clock && !normPreview) {
    return false;
  }
  if (tracked.dayKey !== current.dayKey) return false;
  if (current.clock && tracked.clock && current.clock !== tracked.clock) {
    return false;
  }
  // If previously tracked without clock (e.g. older day) and now has a clock (new message today) -> changed.
  if (current.clock && !tracked.clock) return false;
  if (opts.wantsHistory && !tracked.hadHistory) return false;
  const wantsInfoForChat =
    tracked.isGroup === true
      ? opts.wantsGroups
      : tracked.isGroup === false
        ? opts.wantsContacts
        : opts.wantsContacts || opts.wantsGroups;
  if (wantsInfoForChat && !tracked.hadInfo) return false;

  const liveLabel = current.clock || (current.dayKey ? "Yesterday" : "");
  const trackedLabel = tracked.clock || (tracked.dayKey ? "Yesterday" : "");
  const decision = shouldSkipUnchangedThread(
    {
      key: current.dayKey,
      previewHash: normPreview || "__empty__",
      timeLabel: liveLabel,
    },
    {
      fingerprint: `${tracked.dayKey}|${trackedPreview}`,
      previewHash: trackedPreview || "__empty__",
      timeLabel: trackedLabel,
      messageCount: 1,
      syncedAtMs: tracked.syncedAt,
    },
    {
      skipUnchanged: true,
      nowMs: tracked.syncedAt + 3_600_000,
    },
  );
  return decision.skip;
}

export function selectedKindsList(cfg: AutopilotConfig): EnrichmentKind[] {
  return ALL_ENRICHMENT_KINDS.filter((k) => Boolean(cfg.kinds[k]));
}

/**
 * Normalizes a WhatsApp chat title identically to Go's echoruntime.TitleHash
 * (strips invisible bidi marks, collapses whitespace, lowercases).
 */
export function normalizeTitleForHash(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u202f\u00a0]/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure synchronous SHA-256 hex digest (UTF-8) matching Go's crypto/sha256.
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

export function hashChatTitle(title: string | null | undefined): string {
  const norm = normalizeTitleForHash(title);
  if (!norm) return "";
  return sha256Hex(norm);
}

/**
 * Inspects WhatsApp Web DOM for login/QR screens, session conflicts, or
 * account warnings that must immediately halt Autopilot.
 */
export function detectWhatsAppCircuitBreaker(doc: DocumentLike): string | null {
  const hasPaneSide = Boolean(doc.querySelector("#pane-side"));

  if (!hasPaneSide) {
    const hasQR = Boolean(
      doc.querySelector('[data-testid="qrcode"]') ||
        doc.querySelector('canvas[aria-label*="Scan"]') ||
        doc.querySelector('canvas[aria-label*="QR"]') ||
        doc.querySelector("[data-ref]"),
    );
    if (hasQR) {
      return "Circuit breaker: WhatsApp Web signed out (QR login screen detected).";
    }
  }

  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], [data-testid="confirm-popup"]'));
  for (const dlg of dialogs) {
    const text = (dlg.textContent || "").toLowerCase();
    if (
      text.includes("open in another window") ||
      text.includes("aperto in un'altra finestra") ||
      text.includes("use here") ||
      text.includes("usa qui")
    ) {
      return "Circuit breaker: WhatsApp Web is active in another window.";
    }
    if (
      text.includes("banned") ||
      text.includes("account is restricted") ||
      text.includes("suspicious activity") ||
      text.includes("temporarily banned")
    ) {
      return "Circuit breaker: WhatsApp account restriction/warning dialog detected.";
    }
  }

  if (!hasPaneSide) {
    const bodyText = (doc.querySelector("body")?.textContent || "").toLowerCase();
    if (
      bodyText.includes("log into whatsapp web") ||
      bodyText.includes("steps to log in") ||
      bodyText.includes("link with phone number") ||
      bodyText.includes("collega con il numero di telefono")
    ) {
      return "Circuit breaker: WhatsApp Web login screen detected.";
    }
  }

  return null;
}

export interface LiveWhatsAppHealth {
  ok?: boolean;
  hasPaneSide?: boolean;
  circuitBreaker?: string | null;
}

/**
 * Clears a stale `blocked` Autopilot state back to `idle` once the live
 * WhatsApp Web tab confirms it is signed in (`#pane-side` present) and no
 * circuit breaker is active. Returns `null` when no state change is needed.
 */
export function reconcileBlockedAutopilotState(
  state: AutopilotState,
  live: LiveWhatsAppHealth | null | undefined,
  nowIso: string = new Date().toISOString(),
): AutopilotState | null {
  if (state.status !== "blocked") return null;
  if (!live || live.ok !== true || !live.hasPaneSide) return null;
  if (live.circuitBreaker) return null;
  return {
    ...state,
    status: "idle",
    blockedReason: "",
    lastMessage: "Ready. Click Start to run Autopilot.",
    lastActionAt: nowIso,
  };
}

export function pruneAttempted(
  attempted: AttemptedMap,
  nowMs: number,
  ttlMs: number = DEFAULT_ATTEMPTED_TTL_MS,
): AttemptedMap {
  const out: AttemptedMap = {};
  for (const [k, ts] of Object.entries(attempted || {})) {
    if (typeof ts === "number" && nowMs - ts < ttlMs) {
      out[k] = ts;
    }
  }
  return out;
}

export function sanitizeAutopilotConfig(
  partial: Partial<AutopilotConfig>,
  base: AutopilotConfig,
): AutopilotConfig {
  return {
    settleMs:
      typeof partial.settleMs === "number" && Number.isFinite(partial.settleMs)
        ? Math.min(10_000, Math.max(800, Math.floor(partial.settleMs)))
        : base.settleMs,
    scrollSteps:
      typeof partial.scrollSteps === "number" && Number.isFinite(partial.scrollSteps)
        ? Math.min(30, Math.max(0, Math.floor(partial.scrollSteps)))
        : base.scrollSteps,
    kinds: {
      ...base.kinds,
      ...(partial.kinds || {}),
    },
    skipUnread:
      typeof partial.skipUnread === "boolean"
        ? partial.skipUnread
        : base.skipUnread,
    skipUnchanged:
      typeof partial.skipUnchanged === "boolean"
        ? partial.skipUnchanged
        : base.skipUnchanged,
    downloadMedia:
      typeof partial.downloadMedia === "boolean"
        ? partial.downloadMedia
        : base.downloadMedia,
  };
}

/**
 * Returns true if any open browser tab matches the origin of serverUrl.
 * Used to avoid waking a sleeping Drop VM for pending-refresh checks when
 * the user is browsing WhatsApp Web without an open Echo UI tab.
 */
export function tabsMatchOrigin(
  tabs: ReadonlyArray<{ url?: string; pendingUrl?: string }>,
  serverUrl: string,
): boolean {
  const trimmed = (serverUrl || "").trim();
  if (!trimmed) return false;
  let targetOrigin = "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    targetOrigin = parsed.origin;
  } catch {
    return false;
  }
  for (const tab of tabs) {
    const rawUrl = tab.url || tab.pendingUrl || "";
    if (!rawUrl) continue;
    try {
      if (new URL(rawUrl).origin === targetOrigin) {
        return true;
      }
    } catch {
      // Ignore chrome://, about:, or malformed URLs.
    }
  }
  return false;
}
