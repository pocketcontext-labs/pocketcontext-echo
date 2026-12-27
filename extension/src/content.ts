import { extractWhatsAppFromDOM } from "./dom";
import type { IngestBatchPayload, PassiveDiagnostics } from "./types";

const MAX_SEEN_KEYS = 5000;
const DEBOUNCE_MS = 1200;
const PERIODIC_MS = 20_000;

const seenFingerprints = new Set<string>();
let lastDiagnostics: PassiveDiagnostics | null = null;
let debounceTimer: number | null = null;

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
    rememberKey(`c|${c.jid || ""}|${c.phone || ""}|${c.full_name || ""}|${c.about || ""}`),
  );
  const chats = batch.chats.filter((c) =>
    rememberKey(
      `ch|${c.jid || ""}|${c.title || ""}|${c.chat_type || ""}|${c.last_message_preview || ""}|${c.description || ""}|${c.participant_names || ""}`,
    ),
  );
  const messages = batch.messages.filter((m) =>
    rememberKey(
      `m|${m.message_uid || ""}|${m.chat_jid || m.chat_title || ""}|${m.sent_at || ""}|${m.body || ""}|${m.media_type || ""}`,
    ),
  );

  if (contacts.length === 0 && chats.length === 0 && messages.length === 0) {
    return null;
  }

  return {
    source: batch.source,
    surface: batch.surface,
    page_url: batch.page_url,
    contacts,
    chats,
    messages,
  };
}

function scanAndEnqueue(forceAll = false): PassiveDiagnostics {
  const { batch, diagnostics } = extractWhatsAppFromDOM(document, window.location.href);
  lastDiagnostics = diagnostics;

  const toSend = forceAll ? batch : filterNewItems(batch);
  if (
    toSend &&
    (toSend.contacts.length > 0 || toSend.chats.length > 0 || toSend.messages.length > 0)
  ) {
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

// 100% passive DOM observer: read-only, never clicks, never scrolls, never edits DOM.
const observer = new MutationObserver(() => {
  scheduleScan();
});

if (document.body) {
  observer.observe(document.body, { childList: true, subtree: true });
}
window.setInterval(() => scanAndEnqueue(false), PERIODIC_MS);
scheduleScan();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ECHO_SYNC_NOW") {
    const diag = scanAndEnqueue(true);
    sendResponse({ ok: true, diagnostics: diag });
    return true;
  }
  if (msg.type === "ECHO_GET_DEBUG") {
    const diag = lastDiagnostics ?? extractWhatsAppFromDOM(document, window.location.href).diagnostics;
    sendResponse({
      ok: true,
      diagnostics: diag,
      dedupCacheSize: seenFingerprints.size,
    });
    return true;
  }
});
