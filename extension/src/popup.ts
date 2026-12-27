import type { ExtensionConfig, ExtensionStatus } from "./types";

const serverUrlEl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestTokenEl = document.getElementById("ingestToken") as HTMLInputElement;
const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement;
const testBtn = document.getElementById("testBtn") as HTMLButtonElement;
const syncBtn = document.getElementById("syncBtn") as HTMLButtonElement;
const pauseBtn = document.getElementById("pauseBtn") as HTMLButtonElement;
const debugBtn = document.getElementById("debugBtn") as HTMLButtonElement;
const sentCountEl = document.getElementById("sentCount") as HTMLElement;
const queuedCountEl = document.getElementById("queuedCount") as HTMLElement;
const modeBadgeEl = document.getElementById("modeBadge") as HTMLElement;
const feedbackEl = document.getElementById("feedback") as HTMLElement;

let currentPaused = false;

function showFeedback(text: string, isError: boolean): void {
  feedbackEl.textContent = text;
  feedbackEl.className = `msg show ${isError ? "err" : "ok"}`;
}

function sendRuntime<T>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(resp as T);
    });
  });
}

async function refreshUI(): Promise<void> {
  const [cfgResp, statusResp] = await Promise.all([
    sendRuntime<{ ok: boolean; config: ExtensionConfig }>({ type: "ECHO_GET_CONFIG" }),
    sendRuntime<{ ok: boolean; status: ExtensionStatus }>({ type: "ECHO_GET_STATUS" }),
  ]);
  if (cfgResp?.config) {
    serverUrlEl.value = cfgResp.config.serverUrl || "";
    ingestTokenEl.value = cfgResp.config.ingestToken || "";
    currentPaused = Boolean(cfgResp.config.paused);
  }
  if (statusResp?.status) {
    const s = statusResp.status;
    sentCountEl.textContent = String(s.totalSentItems || 0);
    queuedCountEl.textContent = String(s.queuedItems || 0);
    currentPaused = s.paused;
    pauseBtn.textContent = s.paused ? "Resume" : "Pause";
    modeBadgeEl.textContent = s.paused ? "Paused" : s.configured ? "Passive" : "Setup";
    if (s.lastError) {
      showFeedback(s.lastError, true);
    }
  }
}

saveBtn.addEventListener("click", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: {
        serverUrl: serverUrlEl.value,
        ingestToken: ingestTokenEl.value,
      },
    });
    showFeedback("Configuration saved.", false);
    await refreshUI();
  })();
});

testBtn.addEventListener("click", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: {
        serverUrl: serverUrlEl.value,
        ingestToken: ingestTokenEl.value,
      },
    });
    showFeedback("Testing connection…", false);
    const res = await sendRuntime<{ ok: boolean; message: string }>({
      type: "ECHO_TEST_CONNECTION",
    });
    showFeedback(res.message, !res.ok);
    await refreshUI();
  })();
});

syncBtn.addEventListener("click", () => {
  void (async () => {
    showFeedback("Scanning active WhatsApp Web tab…", false);
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab?.id && tab.url?.startsWith("https://web.whatsapp.com")) {
      await new Promise<void>((resolve) => {
        chrome.tabs.sendMessage(tab.id!, { type: "ECHO_SYNC_NOW" }, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      });
    }
    const flush = await sendRuntime<{ ok: boolean; sent: number; remaining: number; error?: string }>({
      type: "ECHO_FLUSH_NOW",
    });
    if (flush.ok) {
      showFeedback(`Synced ${flush.sent} item(s). ${flush.remaining} queued.`, false);
    } else {
      showFeedback(flush.error || "Sync failed.", true);
    }
    await refreshUI();
  })();
});

pauseBtn.addEventListener("click", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: { paused: !currentPaused },
    });
    await refreshUI();
    showFeedback(currentPaused ? "Passive capture paused." : "Passive capture resumed.", false);
  })();
});

debugBtn.addEventListener("click", () => {
  void (async () => {
    const statusResp = await sendRuntime<{ ok: boolean; status: ExtensionStatus }>({
      type: "ECHO_GET_STATUS",
    });
    let tabDiag: unknown = null;
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab?.id && tab.url?.startsWith("https://web.whatsapp.com")) {
      tabDiag = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id!, { type: "ECHO_GET_DEBUG" }, (resp) => {
          if (chrome.runtime.lastError) resolve({ note: "content script not attached yet" });
          else resolve(resp);
        });
      });
    }
    // Zero-PII diagnostic snapshot (counts and status only, never message text or tokens).
    const snapshot = {
      app: "pocketcontext-echo-extension",
      status: statusResp.status,
      activeTabIsWhatsApp: Boolean(tab?.url?.startsWith("https://web.whatsapp.com")),
      tabDiagnostics: tabDiag,
    };
    await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
    showFeedback("Copied zero-PII debug snapshot to clipboard.", false);
  })();
});

void refreshUI();
