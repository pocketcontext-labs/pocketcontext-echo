import {
  detectWhatsAppCircuitBreaker,
  hashChatTitle,
  shouldSkipUnchangedChat,
} from "./autopilot";
import {
  cleanText,
  extractWhatsAppFromDOM,
  findArchivedDrawer,
  findArchivedEntryButton,
  findInlineMediaDownloadButtons,
  findOlderMessagesTrigger,
  inspectSidebarRows,
  type SidebarRowInfo,
} from "./dom";
import type {
  AutopilotStepRequest,
  AutopilotStepResult,
  IngestBatchPayload,
  PassiveDiagnostics,
  PendingRefreshHint,
} from "./types";

const MAX_SEEN_KEYS = 5000;
const DEBOUNCE_MS = 1200;
const PERIODIC_MS = 20_000;

const seenFingerprints = new Set<string>();
let lastDiagnostics: PassiveDiagnostics | null = null;
let debounceTimer: number | null = null;
let autopilotCancelEpoch = 0;
let autopilotStepActive = false;

function rememberKey(key: string): boolean {
  if (seenFingerprints.has(key)) return false;
  if (seenFingerprints.size >= MAX_SEEN_KEYS) {
    const first = seenFingerprints.values().next().value;
    if (first !== undefined) seenFingerprints.delete(first);
  }
  seenFingerprints.add(key);
  return true;
}

function filterNewItems(batch: IngestBatchPayload): IngestBatchPayload | null {
  const contacts = batch.contacts.filter((c) =>
    rememberKey(`c|${c.jid || ""}|${c.phone || ""}|${c.full_name || ""}|${c.about || ""}|${c.avatar_url || c.avatar_data || ""}`),
  );
  const chats = batch.chats.filter((c) => {
    // Bucket list_order to ~36px bands so minor 1-2px scroll/layout jitter never re-enqueues unchanged rows.
    const orderBand = typeof c.list_order === "number" && c.list_order > 0 ? Math.round(c.list_order / 36) : "";
    return rememberKey(
      `ch|${c.jid || ""}|${c.title || ""}|${c.chat_type || ""}|${c.is_archived ?? ""}|${orderBand}|${c.avatar_url || c.avatar_data || ""}|${c.last_message_at || ""}|${c.last_message_preview || ""}|${c.description || ""}|${c.participant_names || ""}`,
    );
  });
  const messages = batch.messages.filter((m) =>
    rememberKey(
      `m|${m.message_uid || ""}|${m.chat_jid || m.chat_title || ""}|${m.is_from_me ? 1 : 0}|${m.sent_at || ""}|${m.body || ""}|${m.media_type || ""}|${m.media_thumb_url || m.media_thumb_data ? 1 : 0}`,
    ),
  );
  const members = (batch.members || []).filter((mb) =>
    rememberKey(
      `mb|${mb.chat_jid || mb.chat_title || ""}|${mb.phone || ""}|${mb.display_name || ""}|${mb.push_name || ""}|${mb.role || ""}|${mb.about || ""}|${mb.avatar_url || mb.avatar_data || ""}`,
    ),
  );

  if (contacts.length === 0 && chats.length === 0 && messages.length === 0 && members.length === 0) {
    return null;
  }

  return {
    source: batch.source,
    surface: batch.surface,
    page_url: batch.page_url,
    contacts,
    chats,
    messages,
    members: members.length > 0 ? members : undefined,
  };
}

const blobAvatarCache = new Map<string, string>();

function shrinkLoadedImageToDataURI(img: HTMLImageElement, maxDim = 96, squareCrop = true, maxBytes = 44_000): string {
  try {
    if (!img.complete || img.naturalWidth < 8 || img.naturalHeight < 8) return "";
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    if (squareCrop) {
      canvas.width = maxDim;
      canvas.height = maxDim;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = Math.floor((img.naturalWidth - side) / 2);
      const sy = Math.floor((img.naturalHeight - side) / 2);
      ctx.drawImage(img, sx, sy, side, side, 0, 0, maxDim, maxDim);
    } else {
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(16, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(16, Math.round(img.naturalHeight * scale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    let dataUri = canvas.toDataURL("image/webp", 0.76);
    if (!dataUri.startsWith("data:image/webp;base64,")) {
      dataUri = canvas.toDataURL("image/jpeg", 0.78);
    }
    return dataUri.length <= maxBytes ? dataUri : "";
  } catch {
    // Cross-origin image tainted canvas; background worker will fetch it via host_permissions.
    return "";
  }
}

function hydrateSameOriginAvatarsInBatch(batch: IngestBatchPayload): void {
  const resolveInline = (rawUrl?: string, maxDim = 96, squareCrop = true, maxBytes = 44_000): string => {
    if (!rawUrl) return "";
    if (/^data:image\/(webp|jpeg|png);base64,/i.test(rawUrl)) {
      return rawUrl.length <= maxBytes ? rawUrl : "";
    }
    if (!rawUrl.startsWith("blob:")) return "";
    const cacheKey = `${maxDim}:${squareCrop ? 1 : 0}:${rawUrl}`;
    const cached = blobAvatarCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('img[src^="blob:"]'));
    const match = imgs.find((i) => i.src === rawUrl || i.getAttribute("src") === rawUrl);
    const dataUri = match ? shrinkLoadedImageToDataURI(match, maxDim, squareCrop, maxBytes) : "";
    if (dataUri) {
      if (blobAvatarCache.size >= 400) {
        const oldest = blobAvatarCache.keys().next().value;
        if (oldest) blobAvatarCache.delete(oldest);
      }
      blobAvatarCache.set(cacheKey, dataUri);
    }
    return dataUri;
  };

  for (const c of batch.chats) {
    if (!c.avatar_data && c.avatar_url) {
      const inline = resolveInline(c.avatar_url, 96, true, 44_000);
      if (inline) {
        c.avatar_data = inline;
        delete c.avatar_url;
      }
    }
  }
  for (const c of batch.contacts) {
    if (!c.avatar_data && c.avatar_url) {
      const inline = resolveInline(c.avatar_url, 96, true, 44_000);
      if (inline) {
        c.avatar_data = inline;
        delete c.avatar_url;
      }
    }
  }
  for (const m of batch.messages) {
    if (!m.media_thumb_data && m.media_thumb_url) {
      const inline = resolveInline(m.media_thumb_url, 320, false, 90_000);
      if (inline) {
        m.media_thumb_data = inline;
      }
      delete m.media_thumb_url;
    }
  }
  for (const mb of batch.members || []) {
    if (!mb.avatar_data && mb.avatar_url) {
      const inline = resolveInline(mb.avatar_url, 96, true, 44_000);
      if (inline) {
        mb.avatar_data = inline;
        delete mb.avatar_url;
      }
    }
  }
}

function scanAndEnqueue(forceAll = false): PassiveDiagnostics {
  const { batch, diagnostics } = extractWhatsAppFromDOM(document, window.location.href);
  lastDiagnostics = diagnostics;

  const toSend = forceAll ? batch : filterNewItems(batch);
  if (
    toSend &&
    (toSend.contacts.length > 0 ||
      toSend.chats.length > 0 ||
      toSend.messages.length > 0 ||
      (toSend.members?.length || 0) > 0)
  ) {
    hydrateSameOriginAvatarsInBatch(toSend);
    try {
      chrome.runtime.sendMessage({ type: "ECHO_ENQUEUE_BATCH", batch: toSend }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may reload while tab stays open.
    }
  }
  return diagnostics;
}

function scheduleScan(): void {
  if (debounceTimer !== null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    scanAndEnqueue(false);
  }, DEBOUNCE_MS);
}

// --- Opt-in strictly read-only WhatsApp Web Autopilot step runner (full speed) ---

async function sleepCancelable(ms: number, epoch: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return false;
    const chunk = Math.min(200, deadline - Date.now());
    await new Promise((r) => window.setTimeout(r, chunk));
  }
  return autopilotCancelEpoch === epoch;
}

function dispatchReadOnlyClick(target: HTMLElement): void {
  target.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "nearest" });
  const rect = target.getBoundingClientRect();
  const clientX = Math.round(rect.left + rect.width / 2);
  const clientY = Math.round(rect.top + rect.height / 2);
  const common: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  };
  if (typeof PointerEvent === "function") {
    target.dispatchEvent(new PointerEvent("pointerdown", { ...common, pointerId: 1, pointerType: "mouse", buttons: 1 }));
  }
  target.dispatchEvent(new MouseEvent("mousedown", { ...common, buttons: 1 }));
  if (typeof PointerEvent === "function") {
    target.dispatchEvent(new PointerEvent("pointerup", { ...common, pointerId: 1, pointerType: "mouse", buttons: 0 }));
  }
  target.dispatchEvent(new MouseEvent("mouseup", { ...common, buttons: 0 }));
  target.dispatchEvent(new MouseEvent("click", { ...common, buttons: 0 }));
  if (typeof target.click === "function") {
    target.click();
  }
}

function findScrollableWithin(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  if (root.scrollHeight > root.clientHeight + 8) return root;
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("div"));
  for (const el of candidates) {
    if (el.scrollHeight > el.clientHeight + 20) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        return el;
      }
    }
  }
  return root;
}

function findArchivedBackButton(archivedDrawer: HTMLElement | null): HTMLElement | null {
  if (!archivedDrawer) return null;
  return (
    archivedDrawer.querySelector<HTMLElement>('button[aria-label*="Back" i]') ||
    archivedDrawer.querySelector<HTMLElement>('button[aria-label*="Indietro" i]') ||
    archivedDrawer.querySelector<HTMLElement>('[data-testid="btn-closer-drawer"]') ||
    archivedDrawer.querySelector<HTMLElement>('[data-icon*="back"]')?.closest<HTMLElement>("button, [role='button']") ||
    archivedDrawer.querySelector<HTMLElement>('[data-icon*="back"]') ||
    null
  );
}

function findMessageScroller(): HTMLElement | null {
  const main = document.querySelector<HTMLElement>("#main");
  if (!main) return null;

  // Prefer the ancestor of an actual rendered message row with vertical overflow.
  const firstMsg = main.querySelector<HTMLElement>("[data-id]");
  let cur: HTMLElement | null = firstMsg?.parentElement || null;
  while (cur && cur !== main) {
    if (cur.scrollHeight > cur.clientHeight + 20) {
      const style = window.getComputedStyle(cur);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        return cur;
      }
    }
    cur = cur.parentElement;
  }

  const byTestId = main.querySelector<HTMLElement>(
    '[data-testid="conversation-panel-messages"], [role="application"]',
  );
  if (byTestId) return byTestId;
  return null;
}

function findHeaderInfoTrigger(): HTMLElement | null {
  const header = document.querySelector<HTMLElement>("#main header");
  if (!header) return null;
  const infoArea = header.querySelector<HTMLElement>('[data-testid="conversation-info-header"]');
  if (infoArea) return infoArea;

  // Click only the title span or its immediate clickable wrapper — NEVER call/search/menu buttons.
  const titleEl =
    header.querySelector<HTMLElement>('[data-testid="conversation-info-header-chat-title"]') ||
    header.querySelector<HTMLElement>('span[dir="auto"][title]') ||
    header.querySelector<HTMLElement>("span[title]");
  if (!titleEl) return null;
  const btnWrapper = titleEl.closest<HTMLElement>('[role="button"]');
  return btnWrapper || titleEl;
}

function findRightDrawerCloseButton(): HTMLElement | null {
  const drawer =
    document.querySelector<HTMLElement>('[data-testid="drawer-right"]') ||
    document.querySelector<HTMLElement>('[data-testid="contact-info-drawer"]') ||
    document.querySelector<HTMLElement>('[data-testid="group-info-drawer"]') ||
    document.querySelector<HTMLElement>("aside");
  if (!drawer) return null;

  const closeBtn =
    drawer.querySelector<HTMLElement>('[data-testid="btn-closer-drawer"]') ||
    drawer.querySelector<HTMLElement>('button[aria-label*="Close" i]') ||
    drawer.querySelector<HTMLElement>('button[aria-label*="Chiudi" i]') ||
    drawer.querySelector<HTMLElement>('[data-icon="x"]')?.closest<HTMLElement>("button, [role='button']") ||
    drawer.querySelector<HTMLElement>('[data-icon="x"]');
  return closeBtn || null;
}

function selectNextChronologicalRow(
  rows: SidebarRowInfo[],
  visited: Set<string>,
  skippedUnchanged: Set<string>,
  req: AutopilotStepRequest,
): { row: SidebarRowInfo; titleHash: string } | null {
  // Rows are already sorted strictly top-to-bottom (most recent -> oldest).
  // Pick the very first unvisited, changed/new eligible chat in reverse chronological order.
  const wantsHistory = Boolean(req.kinds.history && req.scrollSteps > 0);
  const wantsContacts = Boolean(req.kinds.contacts);
  const wantsGroups = Boolean(req.kinds.groups);

  for (const row of rows) {
    const hash = hashChatTitle(row.title);
    if (!hash || visited.has(hash) || skippedUnchanged.has(hash)) continue;
    if (req.skipUnread && row.isUnread) continue;
    if (
      req.skipUnchanged &&
      shouldSkipUnchangedChat(
        {
          dayKey: row.timeDayKey,
          clock: row.timeClock,
          preview: row.preview,
          isArchived: row.isArchived,
        },
        req.trackedChats?.[hash],
        { wantsHistory, wantsContacts, wantsGroups },
      )
    ) {
      skippedUnchanged.add(hash);
      continue;
    }
    return { row, titleHash: hash };
  }
  return null;
}

async function scanListForCandidate(
  scroller: HTMLElement | null,
  visited: Set<string>,
  skippedUnchanged: Set<string>,
  req: AutopilotStepRequest,
  epoch: number,
  expectArchivedView: boolean,
): Promise<{
  chosen: { row: SidebarRowInfo; titleHash: string } | null;
  skippedUnread: number;
  blockedReason?: string;
  canceled?: boolean;
}> {
  let skippedUnread = 0;
  for (let scrollTry = 0; scrollTry < 60; scrollTry++) {
    if (autopilotCancelEpoch !== epoch) return { chosen: null, skippedUnread, canceled: true };
    const midBlocked = detectWhatsAppCircuitBreaker(document);
    if (midBlocked) return { chosen: null, skippedUnread, blockedReason: midBlocked };

    const { rows, inArchivedView } = inspectSidebarRows(document);
    if (inArchivedView !== expectArchivedView) {
      break;
    }
    skippedUnread = rows.filter((r) => req.skipUnread && r.isUnread).length;
    const chosen = selectNextChronologicalRow(rows, visited, skippedUnchanged, req);
    if (chosen) {
      return { chosen, skippedUnread };
    }

    if (!scroller) break;
    const beforeTop = scroller.scrollTop;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (beforeTop >= maxTop - 8) {
      scanAndEnqueue(false);
      break;
    }

    const stepPx = Math.max(300, Math.floor(scroller.clientHeight * 0.65));
    scroller.scrollTop = Math.min(maxTop, beforeTop + stepPx);
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(500, epoch))) {
      return { chosen: null, skippedUnread, canceled: true };
    }
    scanAndEnqueue(false);
    if (scroller.scrollTop <= beforeTop + 2) {
      break;
    }
  }
  return { chosen: null, skippedUnread };
}

async function enterArchivedDrawer(epoch: number): Promise<HTMLElement | null> {
  const paneScroller = findScrollableWithin(document.querySelector<HTMLElement>("#pane-side"));
  if (paneScroller && paneScroller.scrollTop > 0) {
    paneScroller.scrollTop = 0;
    paneScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(350, epoch))) return null;
  }

  const archivedBtn = findArchivedEntryButton(document) as unknown as HTMLElement | null;
  if (!archivedBtn) return null;

  dispatchReadOnlyClick(archivedBtn);
  if (!(await sleepCancelable(900, epoch))) return null;

  // Immediately capture visible archived chats with is_archived: true.
  scanAndEnqueue(true);
  return findArchivedDrawer(document) as unknown as HTMLElement | null;
}

function getActiveMainTitleNorm(): string {
  const header = document.querySelector<HTMLElement>("#main header");
  if (!header) return "";
  const titleEl =
    header.querySelector<HTMLElement>('[data-testid="conversation-info-header-chat-title"]') ||
    header.querySelector<HTMLElement>('span[dir="auto"][title]') ||
    header.querySelector<HTMLElement>("span[title]") ||
    header.querySelector<HTMLElement>('h1, h2, [role="button"] span[dir="auto"], span[dir="auto"]');
  return cleanText(titleEl?.getAttribute("title") || titleEl?.textContent).toLowerCase();
}

const clickedMediaDownloadButtons = new WeakSet<HTMLElement>();

async function triggerVisibleMediaDownloads(epoch: number): Promise<number> {
  const rawBtns = findInlineMediaDownloadButtons(document) as unknown as HTMLElement[];
  const toClick = rawBtns.filter((el) => !clickedMediaDownloadButtons.has(el)).slice(0, 8);
  if (toClick.length === 0) return 0;

  const beforeBlobCount = document.querySelectorAll('#main img[src^="blob:"]').length;
  for (const btn of toClick) {
    if (autopilotCancelEpoch !== epoch) return 0;
    clickedMediaDownloadButtons.add(btn);
    dispatchReadOnlyClick(btn);
    if (!(await sleepCancelable(140, epoch))) return 0;
  }

  // Wait up to ~2.4s for newly decrypted blob: preview images to finish decoding.
  const deadline = Date.now() + 2400;
  while (Date.now() < deadline) {
    if (autopilotCancelEpoch !== epoch) return toClick.length;
    const blobImgs = Array.from(document.querySelectorAll<HTMLImageElement>('#main img[src^="blob:"]'));
    const loadedCount = blobImgs.filter((i) => i.complete && i.naturalWidth > 16).length;
    const remainingPills = (findInlineMediaDownloadButtons(document) as unknown as HTMLElement[]).filter(
      (el) => toClick.includes(el),
    );
    if (remainingPills.length === 0 && loadedCount >= beforeBlobCount + toClick.length) {
      break;
    }
    if (!(await sleepCancelable(250, epoch))) return toClick.length;
  }
  scanAndEnqueue(false);
  return toClick.length;
}

async function scrollUpAndCaptureHistory(
  req: AutopilotStepRequest,
  epoch: number,
  maxScrollSteps: number,
  maxOlderClicks: number,
): Promise<{
  scrollRounds: number;
  mediaDownloaded: number;
  olderHistoryClicks: number;
  maxMessagesSeen: number;
  reachedChatStart: boolean;
  blockedReason?: string;
  canceled?: boolean;
}> {
  let scrollRounds = 0;
  let mediaDownloaded = 0;
  let olderHistoryClicks = 0;
  let maxMessagesSeen = 0;
  let reachedChatStart = false;

  // Download any undownloaded inline photo/video previews already visible in the current viewport first.
  if (req.downloadMedia) {
    mediaDownloaded += await triggerVisibleMediaDownloads(epoch);
    if (autopilotCancelEpoch !== epoch) {
      return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, canceled: true };
    }
  }

  const msgScroller = findMessageScroller();
  if (!msgScroller || maxScrollSteps <= 0) {
    const diag = scanAndEnqueue(false);
    maxMessagesSeen = Math.max(maxMessagesSeen, diag.messagesExtracted);
    return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart: !msgScroller };
  }

  let stalledAtTop = 0;
  for (let i = 0; i < maxScrollSteps; i++) {
    if (autopilotCancelEpoch !== epoch) {
      return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, canceled: true };
    }
    const loopBlocked = detectWhatsAppCircuitBreaker(document);
    if (loopBlocked) {
      return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, blockedReason: loopBlocked };
    }

    const prevFirstId =
      document.querySelector("#main [data-id]")?.getAttribute("data-id") || "";
    const prevHeight = msgScroller.scrollHeight;
    const delta = Math.max(420, Math.floor(msgScroller.clientHeight * 0.6));
    msgScroller.scrollTop = Math.max(0, msgScroller.scrollTop - delta);
    msgScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    scrollRounds += 1;

    if (!(await sleepCancelable(700, epoch))) {
      return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, canceled: true };
    }

    if (req.downloadMedia) {
      mediaDownloaded += await triggerVisibleMediaDownloads(epoch);
      if (autopilotCancelEpoch !== epoch) {
        return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, canceled: true };
      }
    }

    const stepDiag = scanAndEnqueue(false);
    if (stepDiag.messagesExtracted > maxMessagesSeen) {
      maxMessagesSeen = stepDiag.messagesExtracted;
    }

    const nextFirstId =
      document.querySelector("#main [data-id]")?.getAttribute("data-id") || "";
    const nextHeight = msgScroller.scrollHeight;

    // When reaching the top of loaded history, check for "Click here to get older messages from your phone."
    if (msgScroller.scrollTop <= 4) {
      const olderBtn = findOlderMessagesTrigger(document) as unknown as HTMLElement | null;
      if (olderBtn && olderHistoryClicks < maxOlderClicks) {
        olderHistoryClicks += 1;
        dispatchReadOnlyClick(olderBtn);
        // Wait up to 4.0s for older messages to sync from the phone and expand scrollHeight.
        const syncDeadline = Date.now() + 4000;
        while (Date.now() < syncDeadline) {
          if (!(await sleepCancelable(350, epoch))) {
            return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart, canceled: true };
          }
          const curFirst = document.querySelector("#main [data-id]")?.getAttribute("data-id") || "";
          if (msgScroller.scrollHeight > nextHeight + 40 || (curFirst && curFirst !== nextFirstId)) {
            break;
          }
        }
        if (req.downloadMedia) {
          mediaDownloaded += await triggerVisibleMediaDownloads(epoch);
        }
        const afterSyncDiag = scanAndEnqueue(false);
        if (afterSyncDiag.messagesExtracted > maxMessagesSeen) {
          maxMessagesSeen = afterSyncDiag.messagesExtracted;
        }
        stalledAtTop = 0;
        continue;
      }
    }

    if (msgScroller.scrollTop <= 2 && nextFirstId === prevFirstId && nextHeight === prevHeight) {
      stalledAtTop += 1;
      if (stalledAtTop >= 2) {
        reachedChatStart = true;
        break;
      }
    } else {
      stalledAtTop = 0;
    }
  }

  return { scrollRounds, mediaDownloaded, olderHistoryClicks, maxMessagesSeen, reachedChatStart };
}

async function runWhatsAppAutopilotStep(
  req: AutopilotStepRequest,
  epoch: number,
): Promise<AutopilotStepResult> {
  const blocked = detectWhatsAppCircuitBreaker(document);
  if (blocked) {
    return { ok: false, blockedReason: blocked };
  }

  // Dedicated "This chat" deep history & media download mode: walks backward through
  // the currently open #main chat chunk-by-chunk, clicking "get older messages from your phone"
  // and downloading inline photo/video previews until the start of the chat or user Stop.
  if (req.scope === "current") {
    const mainEl = document.querySelector<HTMLElement>("#main");
    if (!mainEl) {
      return {
        ok: false,
        error: "Open a chat on WhatsApp Web first, then click This chat.",
      };
    }
    if (!req.continueCurrentScroll) {
      seenFingerprints.clear();
    }
    const headerTitle = cleanText(
      mainEl.querySelector<HTMLElement>('[data-testid="conversation-info-header-chat-title"]')?.getAttribute("title") ||
        mainEl.querySelector<HTMLElement>('header span[dir="auto"][title]')?.getAttribute("title") ||
        mainEl.querySelector<HTMLElement>('header span[title]')?.getAttribute("title") ||
        mainEl.querySelector<HTMLElement>('header span[dir="auto"]')?.textContent ||
        "Current chat",
    );
    const initialDiag = scanAndEnqueue(!req.continueCurrentScroll);
    const hist = await scrollUpAndCaptureHistory(req, epoch, Math.max(8, Math.min(12, req.scrollSteps || 10)), 3);
    if (hist.canceled) return { ok: false, canceled: true };
    if (hist.blockedReason) return { ok: false, blockedReason: hist.blockedReason };
    const finalDiag = scanAndEnqueue(false);
    return {
      ok: true,
      chatOpened: true,
      visitedTitleHash: hashChatTitle(headerTitle),
      visitedLabel: headerTitle.slice(0, 48),
      chatType: finalDiag.activeChatIsGroup ? "group" : "dm",
      messagesExtracted: Math.max(initialDiag.messagesExtracted, hist.maxMessagesSeen, finalDiag.messagesExtracted),
      mediaDownloaded: hist.mediaDownloaded,
      olderHistoryClicks: hist.olderHistoryClicks,
      scrollRounds: hist.scrollRounds,
      reachedChatStart: hist.reachedChatStart,
    };
  }

  const archivedOnly = req.scope === "archived" || (!req.kinds.chats && req.kinds.archived);
  const wantsNormal = !archivedOnly;
  const wantsArchived = req.scope === "archived" || req.kinds.archived;

  // At the start of a new Autopilot run, clear local dedup and jump to the very top
  // (most recent chat) of the chosen folder so downloads always proceed newest -> oldest!
  if (req.resetToTop) {
    seenFingerprints.clear();
    const openArch = findArchivedDrawer(document) as unknown as HTMLElement | null;
    if (archivedOnly) {
      if (openArch) {
        const archScroller = findScrollableWithin(openArch);
        if (archScroller && archScroller.scrollTop > 0) {
          archScroller.scrollTop = 0;
          archScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
          if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
        }
      }
    } else {
      if (openArch) {
        const backBtn = findArchivedBackButton(openArch);
        if (backBtn) {
          dispatchReadOnlyClick(backBtn);
          if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
        }
      }
      const paneScroller = findScrollableWithin(document.querySelector<HTMLElement>("#pane-side"));
      if (paneScroller && paneScroller.scrollTop > 0) {
        paneScroller.scrollTop = 0;
        paneScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
      }
    }
  }

  let archivedDrawer = findArchivedDrawer(document) as unknown as HTMLElement | null;
  const paneSide = document.querySelector<HTMLElement>("#pane-side");
  if (!paneSide && !archivedDrawer) {
    return {
      ok: false,
      error: "WhatsApp chat list (#pane-side) not visible yet. Wait for WhatsApp Web to finish loading.",
    };
  }

  const visited = new Set<string>(req.visitedHashes || []);
  const skippedUnchanged = new Set<string>();
  let skippedUnread = 0;
  let chosen: { row: SidebarRowInfo; titleHash: string } | null = null;
  let inArchivedView = Boolean(archivedDrawer);

  // If starting Archived mode and we're in the main inbox, jump straight into Archived.
  if (!archivedDrawer && archivedOnly) {
    archivedDrawer = await enterArchivedDrawer(epoch);
    if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    if (!archivedDrawer) {
      return {
        ok: false,
        error: "Could not find or open the Archived folder on WhatsApp Web.",
      };
    }
    inArchivedView = true;
  }

  // 1. Scan current view (main inbox or already-open Archived drawer) strictly newest -> oldest.
  if (archivedDrawer) {
    const res = await scanListForCandidate(
      findScrollableWithin(archivedDrawer),
      visited,
      skippedUnchanged,
      req,
      epoch,
      true,
    );
    if (res.canceled) return { ok: false, canceled: true };
    if (res.blockedReason) return { ok: false, blockedReason: res.blockedReason };
    chosen = res.chosen;
    skippedUnread = res.skippedUnread;
    inArchivedView = true;
  } else if (wantsNormal) {
    const res = await scanListForCandidate(
      findScrollableWithin(paneSide),
      visited,
      skippedUnchanged,
      req,
      epoch,
      false,
    );
    if (res.canceled) return { ok: false, canceled: true };
    if (res.blockedReason) return { ok: false, blockedReason: res.blockedReason };
    chosen = res.chosen;
    skippedUnread = res.skippedUnread;
    inArchivedView = false;
  }

  // 2. When main inbox reaches the oldest chat, enter Archived drawer if enabled!
  if (!chosen && !archivedDrawer && wantsArchived) {
    archivedDrawer = await enterArchivedDrawer(epoch);
    if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    if (archivedDrawer) {
      inArchivedView = true;
      const res = await scanListForCandidate(
        findScrollableWithin(archivedDrawer),
        visited,
        skippedUnchanged,
        req,
        epoch,
        true,
      );
      if (res.canceled) return { ok: false, canceled: true };
      if (res.blockedReason) return { ok: false, blockedReason: res.blockedReason };
      chosen = res.chosen;
      skippedUnread += res.skippedUnread;
    }
  }

  const skippedUnchangedHashes = Array.from(skippedUnchanged);

  if (!chosen) {
    // Exit Archived drawer cleanly back to main inbox when finished.
    if (archivedDrawer) {
      const backBtn = findArchivedBackButton(archivedDrawer);
      if (backBtn) {
        dispatchReadOnlyClick(backBtn);
        await sleepCancelable(350, epoch);
      }
    }
    return {
      ok: true,
      exhausted: true,
      skippedUnread,
      skippedUnchangedCount: skippedUnchangedHashes.length,
      skippedUnchangedHashes,
      inArchivedView: false,
    };
  }

  // 3. Click the chosen chat row and verify #main actually switches to this chat!
  const rowEl = chosen.row.element as unknown as HTMLElement;
  const clickCandidates = [
    rowEl.querySelector<HTMLElement>('[data-testid="cell-frame-container"]'),
    rowEl.querySelector<HTMLElement>('[role="gridcell"]'),
    rowEl.querySelector<HTMLElement>('span[title]'),
    rowEl.querySelector<HTMLElement>('[tabindex="-1"]'),
    rowEl,
  ].filter((el): el is HTMLElement => Boolean(el));

  const targetTitleNorm = cleanText(chosen.row.title).toLowerCase();
  const mainMatchesTarget = (): boolean => {
    const activeTitle = getActiveMainTitleNorm();
    return Boolean(document.querySelector("#main")) && Boolean(activeTitle) && activeTitle === targetTitleNorm;
  };

  let chatOpened = mainMatchesTarget();
  for (let attempt = 0; attempt < clickCandidates.length && !chatOpened; attempt++) {
    dispatchReadOnlyClick(clickCandidates[attempt]);
    // Poll up to 1200ms (6 x 200ms) for #main header to switch to target chat.
    for (let waitIdx = 0; waitIdx < 6; waitIdx++) {
      if (!(await sleepCancelable(200, epoch))) {
        return { ok: false, canceled: true };
      }
      if (mainMatchesTarget()) {
        chatOpened = true;
        break;
      }
    }
  }

  if (!chatOpened) {
    // Row did not open in #main (e.g. non-chat element); still mark visited so we don't loop forever.
    return {
      ok: true,
      visitedTitleHash: chosen.titleHash,
      visitedLabel: cleanText(chosen.row.title).slice(0, 48),
      chatOpened: false,
      messagesExtracted: 0,
      scrollRounds: 0,
      drawerCaptured: false,
      inArchivedView,
      skippedUnread,
      skippedUnchangedCount: skippedUnchangedHashes.length,
      skippedUnchangedHashes,
    };
  }

  // Wait for #main to actually render messages (up to 3.2s) instead of scrolling away
  // before the newest bottom messages have hydrated from WhatsApp Web's IndexedDB.
  const msgWaitDeadline = Date.now() + Math.max(2400, req.settleMs * 2);
  while (Date.now() < msgWaitDeadline) {
    if (
      document.querySelector(
        '#main [data-id], #main .message-in, #main .message-out, #main [data-testid="msg-container"]',
      )
    ) {
      break;
    }
    if (!(await sleepCancelable(200, epoch))) {
      return { ok: false, canceled: true };
    }
  }
  // Brief settle for images/blob thumbnails inside the newest viewport.
  if (!(await sleepCancelable(Math.min(700, Math.max(450, Math.floor(req.settleMs / 2))), epoch))) {
    return { ok: false, canceled: true };
  }

  const afterOpenBlocked = detectWhatsAppCircuitBreaker(document);
  if (afterOpenBlocked) {
    return { ok: false, blockedReason: afterOpenBlocked };
  }

  // Always jump to the VERY BOTTOM first if the chat remembered an older scroll position,
  // so the newest messages (Dec 11 / Dec 15 / Dec 17, etc.) are guaranteed to be captured!
  const initialScroller = findMessageScroller();
  if (
    initialScroller &&
    initialScroller.scrollHeight - initialScroller.clientHeight - initialScroller.scrollTop > 40
  ) {
    initialScroller.scrollTop = initialScroller.scrollHeight;
    initialScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(550, epoch))) {
      return { ok: false, canceled: true };
    }
  }

  // Capture initial newest viewport messages & chat metadata.
  let diag = scanAndEnqueue(true);
  let maxMessagesSeen = diag.messagesExtracted;

  // 3. Optional scroll-up history backfill + inline media preview download + "get older messages" loader.
  let scrollRounds = 0;
  let mediaDownloaded = 0;
  let olderHistoryClicks = 0;
  if ((req.kinds.history && req.scrollSteps > 0) || req.downloadMedia) {
    const hist = await scrollUpAndCaptureHistory(
      req,
      epoch,
      req.kinds.history ? req.scrollSteps : 0,
      3,
    );
    if (hist.canceled) return { ok: false, canceled: true };
    if (hist.blockedReason) return { ok: false, blockedReason: hist.blockedReason };
    scrollRounds = hist.scrollRounds;
    mediaDownloaded = hist.mediaDownloaded;
    olderHistoryClicks = hist.olderHistoryClicks;
    if (hist.maxMessagesSeen > maxMessagesSeen) {
      maxMessagesSeen = hist.maxMessagesSeen;
    }
  }

  // 4. Optional Contact / Group Info drawer inspection (strictly read-only open + close).
  let drawerCaptured = false;
  const isGroup = diag.activeChatIsGroup;
  const shouldInspectDrawer = (isGroup && req.kinds.groups) || (!isGroup && req.kinds.contacts);
  if (shouldInspectDrawer) {
    const trigger = findHeaderInfoTrigger();
    if (trigger) {
      const hadDrawerBefore = Boolean(
        document.querySelector('[data-testid="drawer-right"], aside'),
      );
      if (!hadDrawerBefore) {
        dispatchReadOnlyClick(trigger);
        if (!(await sleepCancelable(950, epoch))) {
          return { ok: false, canceled: true };
        }
      }
      const drawerDiag = scanAndEnqueue(true);
      drawerCaptured = drawerDiag.hasRightDrawer;

      // For groups, scroll down through the Group Info drawer (and optional "View all" members modal)
      // to capture member avatars, phone numbers, ~push names, bios, and admin badges.
      if (isGroup && req.kinds.groups) {
        const rightDrawerEl =
          document.querySelector<HTMLElement>('[data-testid="drawer-right"]') ||
          document.querySelector<HTMLElement>('[data-testid="group-info-drawer"]') ||
          document.querySelector<HTMLElement>("aside");
        const drawerScroller = findScrollableWithin(rightDrawerEl);
        if (drawerScroller) {
          for (let s = 0; s < 5; s++) {
            if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
            const before = drawerScroller.scrollTop;
            const maxTop = Math.max(0, drawerScroller.scrollHeight - drawerScroller.clientHeight);
            if (before >= maxTop - 8) break;
            drawerScroller.scrollTop = Math.min(maxTop, before + Math.max(320, Math.floor(drawerScroller.clientHeight * 0.7)));
            drawerScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
            if (!(await sleepCancelable(420, epoch))) return { ok: false, canceled: true };
            scanAndEnqueue(false);
            if (drawerScroller.scrollTop <= before + 2) break;
          }
        }
        // If WhatsApp hides extra members behind "View all (N more)", open that read-only modal, scan, and close it.
        if (rightDrawerEl) {
          const viewAllBtn = Array.from(
            rightDrawerEl.querySelectorAll<HTMLElement>('button, [role="button"]'),
          ).find((el) => /^(?:view all|mostra tutti|vedi tutti|see all)/i.test(cleanText(el.textContent)));
          if (viewAllBtn) {
            dispatchReadOnlyClick(viewAllBtn);
            if (!(await sleepCancelable(650, epoch))) return { ok: false, canceled: true };
            scanAndEnqueue(false);
            const dlg = document.querySelector<HTMLElement>('[role="dialog"]');
            const dlgScroller = findScrollableWithin(dlg);
            if (dlgScroller) {
              for (let s = 0; s < 8; s++) {
                if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
                const before = dlgScroller.scrollTop;
                const maxTop = Math.max(0, dlgScroller.scrollHeight - dlgScroller.clientHeight);
                if (before >= maxTop - 8) break;
                dlgScroller.scrollTop = Math.min(maxTop, before + Math.max(320, Math.floor(dlgScroller.clientHeight * 0.7)));
                dlgScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
                if (!(await sleepCancelable(380, epoch))) return { ok: false, canceled: true };
                scanAndEnqueue(false);
                if (dlgScroller.scrollTop <= before + 2) break;
              }
            }
            const dlgClose =
              dlg?.querySelector<HTMLElement>('button[aria-label*="Close" i], button[aria-label*="Chiudi" i], [data-icon="x"]') ||
              null;
            if (dlgClose) {
              dispatchReadOnlyClick(dlgClose);
              await sleepCancelable(300, epoch);
            }
          }
        }
      }

      // Close drawer if we opened it so WhatsApp stays tidy.
      if (!hadDrawerBefore) {
        const closeBtn = findRightDrawerCloseButton();
        if (closeBtn) {
          dispatchReadOnlyClick(closeBtn);
          await sleepCancelable(300, epoch);
        }
      }
    }
  }

  // Final pass to capture anything that settled last.
  diag = scanAndEnqueue(false);
  const visitedLabel = cleanText(chosen.row.title).slice(0, 48);

  return {
    ok: true,
    visitedTitleHash: chosen.titleHash,
    visitedLabel,
    trackedSnapshot: {
      dayKey: chosen.row.timeDayKey,
      clock: chosen.row.timeClock,
      preview: chosen.row.preview,
      isArchived: chosen.row.isArchived,
      isGroup,
      hadHistory: Boolean(req.kinds.history && req.scrollSteps > 0),
      hadInfo: Boolean((isGroup && req.kinds.groups) || (!isGroup && req.kinds.contacts)),
    },
    chatOpened: true,
    chatType: isGroup ? "group" : "dm",
    messagesExtracted: Math.max(maxMessagesSeen, diag.messagesExtracted),
    mediaDownloaded,
    olderHistoryClicks,
    scrollRounds,
    drawerCaptured,
    inArchivedView,
    skippedUnread,
    skippedUnchangedCount: skippedUnchangedHashes.length,
    skippedUnchangedHashes,
  };
}

function rowMatchesRefreshJob(title: string, job: PendingRefreshHint): boolean {
  const th = hashChatTitle(title);
  if (job.title_hash && th === job.title_hash) return true;
  if (job.phone_hash) {
    const digits = title.replace(/\D/g, "");
    if (digits.length >= 7 && hashChatTitle(digits) === job.phone_hash) {
      return true;
    }
  }
  return false;
}

async function findSidebarRowMatchingJob(
  scroller: HTMLElement | null,
  job: PendingRefreshHint,
  epoch: number,
  expectArchivedView: boolean,
): Promise<SidebarRowInfo | null> {
  if (scroller && scroller.scrollTop > 0) {
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(350, epoch))) return null;
  }
  for (let scrollTry = 0; scrollTry < 35; scrollTry++) {
    if (autopilotCancelEpoch !== epoch) return null;
    if (detectWhatsAppCircuitBreaker(document)) return null;
    const { rows, inArchivedView } = inspectSidebarRows(document);
    if (inArchivedView !== expectArchivedView) break;
    const match = rows.find((r) => rowMatchesRefreshJob(r.title, job));
    if (match) return match;

    if (!scroller) break;
    const beforeTop = scroller.scrollTop;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (beforeTop >= maxTop - 8) break;
    scroller.scrollTop = Math.min(maxTop, beforeTop + Math.max(300, Math.floor(scroller.clientHeight * 0.65)));
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(420, epoch))) return null;
    if (scroller.scrollTop <= beforeTop + 2) break;
  }
  return null;
}

async function runPriorityRefreshJob(
  job: PendingRefreshHint,
  epoch: number,
): Promise<AutopilotStepResult> {
  // Wait up to 18s for WhatsApp Web to finish cold page boot (#pane-side or #main).
  const bootDeadline = Date.now() + 18_000;
  while (Date.now() < bootDeadline) {
    if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    const blocked = detectWhatsAppCircuitBreaker(document);
    if (blocked) return { ok: false, blockedReason: blocked };
    if (document.querySelector("#pane-side") || document.querySelector("#main")) {
      break;
    }
    if (!(await sleepCancelable(350, epoch))) return { ok: false, canceled: true };
  }

  // If WhatsApp Web was opened via /send?phone=..., give it a moment to auto-open that DM in #main.
  if (window.location.pathname.includes("/send")) {
    const sendDeadline = Date.now() + 4_000;
    while (Date.now() < sendDeadline) {
      if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
      const curTitle = getActiveMainTitleNorm();
      if (curTitle && rowMatchesRefreshJob(curTitle, job)) break;
      if (!(await sleepCancelable(300, epoch))) return { ok: false, canceled: true };
    }
  }

  const blocked = detectWhatsAppCircuitBreaker(document);
  if (blocked) return { ok: false, blockedReason: blocked };

  let activeTitle = getActiveMainTitleNorm();
  let matchedAlreadyOpen = Boolean(document.querySelector("#main") && activeTitle && rowMatchesRefreshJob(activeTitle, job));

  // If not already open on the target chat, locate it in the sidebar (or Archived drawer) and open it.
  if (!matchedAlreadyOpen) {
    let archivedDrawer = findArchivedDrawer(document) as unknown as HTMLElement | null;
    let targetRow: SidebarRowInfo | null = null;

    if (job.is_archived) {
      if (!archivedDrawer) {
        archivedDrawer = await enterArchivedDrawer(epoch);
      }
      if (archivedDrawer) {
        targetRow = await findSidebarRowMatchingJob(findScrollableWithin(archivedDrawer), job, epoch, true);
      }
    } else {
      if (archivedDrawer) {
        const backBtn = findArchivedBackButton(archivedDrawer);
        if (backBtn) {
          dispatchReadOnlyClick(backBtn);
          await sleepCancelable(400, epoch);
        }
      }
      const paneSide = document.querySelector<HTMLElement>("#pane-side");
      targetRow = await findSidebarRowMatchingJob(findScrollableWithin(paneSide), job, epoch, false);
      if (!targetRow) {
        archivedDrawer = await enterArchivedDrawer(epoch);
        if (archivedDrawer) {
          targetRow = await findSidebarRowMatchingJob(findScrollableWithin(archivedDrawer), job, epoch, true);
        }
      }
    }

    if (autopilotCancelEpoch !== epoch) return { ok: false, canceled: true };
    if (!targetRow) {
      // Fallback: if /send?phone=... opened a chat whose sidebar title differs (e.g. phone vs saved name),
      // still refresh the currently open #main chat!
      if (!document.querySelector("#main")) {
        return { ok: false, error: "Could not locate target chat on WhatsApp Web." };
      }
    } else {
      const rowEl = targetRow.element as unknown as HTMLElement;
      const clickTargets = [
        rowEl.querySelector<HTMLElement>('[data-testid="cell-frame-container"]'),
        rowEl.querySelector<HTMLElement>('[role="gridcell"]'),
        rowEl.querySelector<HTMLElement>("span[title]"),
        rowEl,
      ].filter((el): el is HTMLElement => Boolean(el));
      const targetNorm = cleanText(targetRow.title).toLowerCase();
      let opened = getActiveMainTitleNorm() === targetNorm;
      for (let i = 0; i < clickTargets.length && !opened; i++) {
        dispatchReadOnlyClick(clickTargets[i]);
        for (let w = 0; w < 6; w++) {
          if (!(await sleepCancelable(200, epoch))) return { ok: false, canceled: true };
          if (getActiveMainTitleNorm() === targetNorm) {
            opened = true;
            break;
          }
        }
      }
    }
  }

  // Clear local dedup so fresh messages, avatars, call bubbles, and metadata always sync!
  seenFingerprints.clear();

  // Wait for messages to render inside #main.
  const msgDeadline = Date.now() + 3500;
  while (Date.now() < msgDeadline) {
    if (document.querySelector('#main [data-id], #main .message-in, #main .message-out, #main [data-testid="msg-container"]')) {
      break;
    }
    if (!(await sleepCancelable(200, epoch))) return { ok: false, canceled: true };
  }
  if (!(await sleepCancelable(500, epoch))) return { ok: false, canceled: true };

  // Ensure we capture the newest bottom messages first.
  const scroller = findMessageScroller();
  if (scroller && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 40) {
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    if (!(await sleepCancelable(450, epoch))) return { ok: false, canceled: true };
  }

  let diag = scanAndEnqueue(true);
  let maxMsgs = diag.messagesExtracted;
  let mediaDownloaded = 0;
  let olderHistoryClicks = 0;
  let scrollRounds = 0;

  // Pull fresh history + inline photo previews.
  const synthReq: AutopilotStepRequest = {
    visitedHashes: [],
    trackedChats: {},
    skipUnchanged: false,
    downloadMedia: job.wants_media !== false,
    resetToTop: false,
    scope: "current",
    kinds: {
      chats: true,
      history: job.wants_history !== false,
      contacts: job.wants_info !== false,
      groups: job.wants_members || job.wants_info !== false,
      archived: job.is_archived,
    },
    skipUnread: false,
    settleMs: 1000,
    scrollSteps: job.wants_history !== false ? 5 : 0,
  };
  const hist = await scrollUpAndCaptureHistory(synthReq, epoch, synthReq.scrollSteps, 2);
  if (hist.canceled) return { ok: false, canceled: true };
  if (hist.blockedReason) return { ok: false, blockedReason: hist.blockedReason };
  scrollRounds = hist.scrollRounds;
  mediaDownloaded = hist.mediaDownloaded;
  olderHistoryClicks = hist.olderHistoryClicks;
  maxMsgs = Math.max(maxMsgs, hist.maxMessagesSeen);

  // Pull fresh Contact / Group Info & Members if requested.
  let drawerCaptured = false;
  const isGroup = diag.activeChatIsGroup || job.chat_type === "group";
  if (job.wants_info || (isGroup && job.wants_members)) {
    const trigger = findHeaderInfoTrigger();
    if (trigger) {
      const hadDrawer = Boolean(document.querySelector('[data-testid="drawer-right"], aside'));
      if (!hadDrawer) {
        dispatchReadOnlyClick(trigger);
        if (!(await sleepCancelable(900, epoch))) return { ok: false, canceled: true };
      }
      const dDiag = scanAndEnqueue(true);
      drawerCaptured = dDiag.hasRightDrawer;
      if (isGroup && job.wants_members) {
        const rightDrawerEl =
          document.querySelector<HTMLElement>('[data-testid="drawer-right"]') ||
          document.querySelector<HTMLElement>('[data-testid="group-info-drawer"]') ||
          document.querySelector<HTMLElement>("aside");
        const drawerScroller = findScrollableWithin(rightDrawerEl);
        if (drawerScroller) {
          for (let s = 0; s < 5; s++) {
            const before = drawerScroller.scrollTop;
            const maxTop = Math.max(0, drawerScroller.scrollHeight - drawerScroller.clientHeight);
            if (before >= maxTop - 8) break;
            drawerScroller.scrollTop = Math.min(maxTop, before + Math.max(320, Math.floor(drawerScroller.clientHeight * 0.7)));
            drawerScroller.dispatchEvent(new Event("scroll", { bubbles: true }));
            if (!(await sleepCancelable(380, epoch))) return { ok: false, canceled: true };
            scanAndEnqueue(false);
            if (drawerScroller.scrollTop <= before + 2) break;
          }
        }
      }
      if (!hadDrawer) {
        const closeBtn = findRightDrawerCloseButton();
        if (closeBtn) {
          dispatchReadOnlyClick(closeBtn);
          await sleepCancelable(250, epoch);
        }
      }
    }
  }

  // Return message scroller to bottom so WhatsApp looks clean for the user.
  const endScroller = findMessageScroller();
  if (endScroller) {
    endScroller.scrollTop = endScroller.scrollHeight;
  }
  diag = scanAndEnqueue(false);
  activeTitle = cleanText(
    document.querySelector<HTMLElement>('#main header [data-testid="conversation-info-header-chat-title"]')?.getAttribute("title") ||
      document.querySelector<HTMLElement>('#main header span[title]')?.getAttribute("title") ||
      document.querySelector<HTMLElement>('#main header span[dir="auto"]')?.textContent ||
      "Chat",
  );

  return {
    ok: true,
    chatOpened: true,
    visitedLabel: activeTitle.slice(0, 48),
    messagesExtracted: Math.max(maxMsgs, diag.messagesExtracted),
    mediaDownloaded,
    olderHistoryClicks,
    scrollRounds,
    drawerCaptured,
  };
}

// 100% passive DOM observer by default: read-only, never clicks, never scrolls, never edits DOM.
const observer = new MutationObserver(() => {
  scheduleScan();
});

if (document.body) {
  observer.observe(document.body, { childList: true, subtree: true });
}
window.setInterval(() => scanAndEnqueue(false), PERIODIC_MS);
scheduleScan();

// Ask background worker to check Echo's priority refresh backlog whenever WhatsApp Web loads or becomes visible.
let lastRefreshCheckMs = 0;
function notifyCheckPendingRefresh(): void {
  const now = Date.now();
  if (now - lastRefreshCheckMs < 2500) return;
  lastRefreshCheckMs = now;
  try {
    chrome.runtime.sendMessage({ type: "ECHO_CHECK_PENDING_REFRESH" }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore
  }
}

window.setTimeout(() => notifyCheckPendingRefresh(), 1200);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    notifyCheckPendingRefresh();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "ECHO_SYNC_NOW") {
    const diag = scanAndEnqueue(false);
    sendResponse({ ok: true, diagnostics: diag });
    return true;
  }
  if (msg.type === "ECHO_GET_DEBUG") {
    const diag = lastDiagnostics ?? extractWhatsAppFromDOM(document, window.location.href).diagnostics;
    sendResponse({
      ok: true,
      diagnostics: diag,
      dedupCacheSize: seenFingerprints.size,
      circuitBreaker: detectWhatsAppCircuitBreaker(document),
    });
    return true;
  }
  if (msg.type === "ECHO_AUTOPILOT_ABORT") {
    autopilotCancelEpoch += 1;
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === "ECHO_RUN_PRIORITY_REFRESH" && msg.job) {
    if (autopilotStepActive) {
      sendResponse({ ok: false, error: "Autopilot or refresh already active in tab." } satisfies AutopilotStepResult);
      return true;
    }
    const myEpoch = ++autopilotCancelEpoch;
    autopilotStepActive = true;
    void runPriorityRefreshJob(msg.job as PendingRefreshHint, myEpoch)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Priority refresh failed.",
        } satisfies AutopilotStepResult),
      )
      .finally(() => {
        autopilotStepActive = false;
      });
    return true;
  }
  if (msg.type === "ECHO_AUTOPILOT_STEP" && msg.request) {
    if (autopilotStepActive) {
      sendResponse({ ok: false, error: "Autopilot step already running in tab." } satisfies AutopilotStepResult);
      return true;
    }
    const myEpoch = ++autopilotCancelEpoch;
    autopilotStepActive = true;
    void runWhatsAppAutopilotStep(msg.request as AutopilotStepRequest, myEpoch)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Autopilot DOM step failed.",
        } satisfies AutopilotStepResult),
      )
      .finally(() => {
        autopilotStepActive = false;
      });
    return true;
  }
  return false;
});
