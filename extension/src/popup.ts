import type { AutopilotConfig, AutopilotState, EnrichmentKind } from "./autopilot";
import { derivePopupControls, normalizeBackendUrl, openBackendTab, safeRuntimeMessage } from "./kit";
import type { ExtensionConfig, ExtensionStatus, PassiveDiagnostics } from "./types";

const enabledToggle = document.getElementById("enabledToggle") as HTMLInputElement;
const enabledLabel = document.getElementById("enabledLabel") as HTMLSpanElement;
const openEchoBtn = document.getElementById("openEchoBtn") as HTMLButtonElement;
const queueCount = document.getElementById("queueCount") as HTMLSpanElement;
const capturedCount = document.getElementById("capturedCount") as HTMLSpanElement;
const upsertedCount = document.getElementById("upsertedCount") as HTMLSpanElement;
const statusBox = document.getElementById("statusBox") as HTMLDivElement;
const diagSummary = document.getElementById("diagSummary") as HTMLSpanElement;
const copyDiagBtn = document.getElementById("copyDiagBtn") as HTMLButtonElement;
const serverUrl = document.getElementById("serverUrl") as HTMLInputElement;
const ingestToken = document.getElementById("ingestToken") as HTMLInputElement;
const lastSync = document.getElementById("lastSync") as HTMLSpanElement;
const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement;
const syncBtn = document.getElementById("syncBtn") as HTMLButtonElement;
const testBtn = document.getElementById("testBtn") as HTMLButtonElement;
const settingsToggleBtn = document.getElementById("settingsToggleBtn") as HTMLButtonElement;
const settingsBackBtn = document.getElementById("settingsBackBtn") as HTMLButtonElement;
const settingsTestBtn = document.getElementById("settingsTestBtn") as HTMLButtonElement;
const mainView = document.getElementById("mainView") as HTMLDivElement;
const settingsView = document.getElementById("settingsView") as HTMLDivElement;

// Autopilot UI controls
const apBadge = document.getElementById("apBadge") as HTMLSpanElement;
const apQuota = document.getElementById("apQuota") as HTMLSpanElement;
const apMessage = document.getElementById("apMessage") as HTMLDivElement;
const apStartBtn = document.getElementById("apStartBtn") as HTMLButtonElement;
const apStartArchivedBtn = document.getElementById("apStartArchivedBtn") as HTMLButtonElement;
const apStartCurrentBtn = document.getElementById("apStartCurrentBtn") as HTMLButtonElement;
const apStopBtn = document.getElementById("apStopBtn") as HTMLButtonElement;
const apRefreshBtn = document.getElementById("apRefreshBtn") as HTMLButtonElement;
const apSkipUnreadToggle = document.getElementById("apSkipUnreadToggle") as HTMLInputElement;
const apSkipUnchangedToggle = document.getElementById("apSkipUnchangedToggle") as HTMLInputElement;
const apDownloadMediaToggle = document.getElementById("apDownloadMediaToggle") as HTMLInputElement;

const kindInputs: Record<EnrichmentKind, HTMLInputElement> = {
  chats: document.getElementById("apKindChats") as HTMLInputElement,
  history: document.getElementById("apKindHistory") as HTMLInputElement,
  contacts: document.getElementById("apKindContacts") as HTMLInputElement,
  groups: document.getElementById("apKindGroups") as HTMLInputElement,
  archived: document.getElementById("apKindArchived") as HTMLInputElement,
};

const kindCounts: Record<EnrichmentKind, HTMLSpanElement> = {
  chats: document.getElementById("apCountChats") as HTMLSpanElement,
  history: document.getElementById("apCountHistory") as HTMLSpanElement,
  contacts: document.getElementById("apCountContacts") as HTMLSpanElement,
  groups: document.getElementById("apCountGroups") as HTMLSpanElement,
  archived: document.getElementById("apCountArchived") as HTMLSpanElement,
};

let latestApConfig: AutopilotConfig | null = null;
let latestApState: AutopilotState | null = null;
let latestStatus: ExtensionStatus | null = null;
let latestServerUrl = "";
let latestTrackedCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let settingsOpen = false;
let settingsAutoChecked = false;

function setSettingsOpen(open: boolean) {
  settingsOpen = open;
  mainView.hidden = open;
  settingsView.hidden = !open;
  settingsToggleBtn.classList.toggle("active", open);
  settingsToggleBtn.textContent = open ? "Back" : "Settings";
}

function setStatus(kind: "ok" | "err" | "info", msg: string) {
  statusBox.className = `status ${kind}`;
  statusBox.textContent = msg;
}

function sendRuntime<T>(payload: Record<string, unknown>): Promise<T | null> {
  return safeRuntimeMessage<T | null>(chrome.runtime, payload, null);
}

async function queryActiveWhatsAppDebug(): Promise<{
  activeTabIsWhatsApp: boolean;
  tabDiag: {
    ok?: boolean;
    diagnostics?: PassiveDiagnostics;
    dedupCacheSize?: number;
    circuitBreaker?: string | null;
    hasPaneSide?: boolean;
    note?: string;
  } | null;
}> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const isWA = Boolean(tab?.url?.startsWith("https://web.whatsapp.com"));
  if (!isWA || !tab?.id) {
    return { activeTabIsWhatsApp: false, tabDiag: null };
  }
  const tabDiag = await new Promise<{
    ok?: boolean;
    diagnostics?: PassiveDiagnostics;
    dedupCacheSize?: number;
    circuitBreaker?: string | null;
    hasPaneSide?: boolean;
    note?: string;
  }>((resolve) => {
    chrome.tabs.sendMessage(tab.id!, { type: "ECHO_GET_DEBUG" }, (resp) => {
      if (chrome.runtime.lastError) resolve({ note: "content script not attached (reload tab)" });
      else resolve(resp || { note: "empty response" });
    });
  });
  return { activeTabIsWhatsApp: true, tabDiag };
}

async function refreshDomFooter() {
  const { activeTabIsWhatsApp, tabDiag } = await queryActiveWhatsAppDebug();
  if (!activeTabIsWhatsApp) {
    diagSummary.textContent = "DOM: open web.whatsapp.com";
    return;
  }
  const d = tabDiag?.diagnostics;
  if (!d) {
    diagSummary.textContent = `DOM: ${tabDiag?.note || "waiting…"}`;
    return;
  }
  diagSummary.textContent = `DOM: side=${d.sidebarRowsFound} msgs=${d.messagesExtracted} chats=${d.chatsExtracted}`;
}

function renderAutopilot(cfg?: AutopilotConfig, state?: AutopilotState, configured?: boolean) {
  if (!cfg || !state) return;
  latestApConfig = cfg;
  latestApState = state;

  const statusLabels: Record<AutopilotState["status"], string> = {
    idle: "Idle",
    running:
      state.scope === "archived"
        ? "Archived"
        : state.scope === "current"
          ? "Deep History"
          : "Running",
    blocked: "Blocked",
  };
  apBadge.textContent = statusLabels[state.status] || "Idle";
  apBadge.className = `ap-badge ${state.status}`;
  apQuota.textContent =
    state.skippedUnchangedInRun > 0
      ? `${state.visitedToday} visited · ${state.skippedUnchangedInRun} skipped`
      : latestTrackedCount > 0
        ? `${state.visitedToday} visited · ${latestTrackedCount} tracked`
        : `${state.visitedToday} visited`;

  for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
    kindInputs[kind].checked = Boolean(cfg.kinds[kind]);
    kindInputs[kind].disabled = state.status === "running";
    kindCounts[kind].textContent = String(state.serverCounts?.[kind] ?? 0);
  }
  apSkipUnreadToggle.checked = Boolean(cfg.skipUnread);
  apSkipUnchangedToggle.checked = Boolean(cfg.skipUnchanged);
  apDownloadMediaToggle.checked = cfg.downloadMedia !== false;

  const msg = state.blockedReason || state.lastMessage || "Idle.";
  apMessage.textContent = msg;
  apMessage.className = state.status === "blocked" ? "ap-msg err" : "ap-msg";

  const isRunning = state.status === "running";
  apStartBtn.hidden = isRunning;
  apStartBtn.disabled = !configured;
  apStartArchivedBtn.hidden = isRunning;
  apStartArchivedBtn.disabled = !configured;
  apStartCurrentBtn.hidden = isRunning;
  apStartCurrentBtn.disabled = !configured;
  apStopBtn.hidden = !isRunning;
  apRefreshBtn.disabled = !configured || isRunning;

  if (isRunning && pollTimer === null) {
    pollTimer = setInterval(() => {
      void refresh();
    }, 2000);
  } else if (!isRunning && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

let syncingNow = false;

function updateSyncButton(configured: boolean, queuedItems: number, paused: boolean) {
  const controls = derivePopupControls({
    active: !paused,
    autopilotRunning: latestApState?.status === "running",
    skipUnchanged: Boolean(latestApConfig?.skipUnchanged),
    queuedCount: queuedItems,
    syncingNow,
    lastError: latestStatus?.lastError || "",
  });
  syncBtn.disabled = !configured || paused || controls.syncButtonDisabled;
  syncBtn.textContent =
    controls.syncButtonLabel === "Sync now" && queuedItems > 0
      ? `Sync now (${queuedItems})`
      : controls.syncButtonLabel;
}

function renderState(res: {
  config: ExtensionConfig;
  status: ExtensionStatus;
  autopilotConfig?: AutopilotConfig;
  autopilotState?: AutopilotState;
  trackedCount?: number;
}) {
  latestStatus = res.status;
  latestServerUrl = res.config.serverUrl || "";
  latestTrackedCount = typeof res.trackedCount === "number" ? res.trackedCount : 0;
  const active = !res.config.paused;
  enabledToggle.checked = active;
  enabledLabel.textContent = active ? "Active" : "Paused";
  const normalizedBackendUrl = normalizeBackendUrl(latestServerUrl);
  openEchoBtn.disabled = !normalizedBackendUrl;
  openEchoBtn.title = normalizedBackendUrl
    ? `Open ${normalizedBackendUrl}`
    : "Configure Echo Server URL in Settings first";
  if (document.activeElement !== serverUrl) {
    serverUrl.value = res.config.serverUrl || "";
  }
  if (document.activeElement !== ingestToken) {
    ingestToken.value = res.config.ingestToken || "";
  }
  const queued = res.status.queuedItems || 0;
  queueCount.textContent = String(queued);
  capturedCount.textContent = String(res.status.capturedToday || 0);
  upsertedCount.textContent = String(res.status.upsertedToday || 0);
  lastSync.textContent = res.status.lastFlushAt
    ? `Last sync: ${new Date(res.status.lastFlushAt).toLocaleTimeString()}`
    : "Last sync: —";

  const configured = Boolean(res.config.serverUrl && res.config.ingestToken);
  if (!settingsAutoChecked) {
    settingsAutoChecked = true;
    if (!configured) setSettingsOpen(true);
  }
  updateSyncButton(configured, queued, res.config.paused);
  renderAutopilot(res.autopilotConfig, res.autopilotState, configured);

  if (!configured) {
    setStatus("info", "Paste your Echo Server URL and Ingest Token below.");
  } else if (res.status.lastError) {
    setStatus("err", res.status.lastError);
  } else if (res.config.paused) {
    setStatus("info", "Capture paused. Toggle Active to resume.");
  } else {
    setStatus("ok", "Ready. Passive capture active on web.whatsapp.com.");
  }
}

async function refresh() {
  const res = await sendRuntime<{
    ok: boolean;
    config: ExtensionConfig;
    status: ExtensionStatus;
    autopilotConfig?: AutopilotConfig;
    autopilotState?: AutopilotState;
    trackedCount?: number;
  }>({ type: "ECHO_GET_STATE" });
  if (res?.ok && res.config && res.status) renderState(res);
  void refreshDomFooter();
}

enabledToggle.addEventListener("change", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: { paused: !enabledToggle.checked },
    });
    await refresh();
  })();
});

openEchoBtn.addEventListener("click", (e) => {
  void (async () => {
    const res = await openBackendTab(latestServerUrl, {
      forceNewTab: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (!res.ok) setSettingsOpen(true);
  })();
});

settingsToggleBtn.addEventListener("click", () => {
  setSettingsOpen(!settingsOpen);
});

settingsBackBtn.addEventListener("click", () => {
  setSettingsOpen(false);
});

saveBtn.addEventListener("click", () => {
  void (async () => {
    const url = serverUrl.value.trim().replace(/\/+$/, "");
    const token = ingestToken.value.trim();
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: { serverUrl: url, ingestToken: token },
    });
    setStatus("ok", "Settings saved.");
    if (url && token) setSettingsOpen(false);
    await refresh();
  })();
});

async function runConnectionTest() {
  if (settingsOpen) {
    await sendRuntime({
      type: "ECHO_SAVE_CONFIG",
      config: {
        serverUrl: serverUrl.value.trim().replace(/\/+$/, ""),
        ingestToken: ingestToken.value.trim(),
      },
    });
  }
  setStatus("info", "Testing connection (waking Drop if sleeping)…");
  const res = await sendRuntime<{ ok: boolean; message: string; label?: string }>({
    type: "ECHO_TEST_CONNECTION",
  });
  if (res?.ok) {
    setStatus("ok", `Connected to Echo (${res.label || "OK"}).`);
    await sendRuntime({ type: "ECHO_AUTOPILOT_REFRESH" });
    await refresh();
  } else {
    setStatus("err", res?.message || "Connection failed.");
  }
}

testBtn.addEventListener("click", () => void runConnectionTest());
settingsTestBtn.addEventListener("click", () => void runConnectionTest());

syncBtn.addEventListener("click", () => {
  void (async () => {
    if (syncingNow) return;
    syncingNow = true;
    syncBtn.disabled = true;
    syncBtn.textContent = "Syncing…";
    setStatus("info", "Flushing queued items to Echo…");
    const flush = await sendRuntime<{
      ok: boolean;
      sent: number;
      upserted: number;
      remaining: number;
      error?: string;
    }>({ type: "ECHO_FLUSH_NOW" });
    syncingNow = false;
    if (flush?.ok) {
      setStatus("ok", `Synced! Upserted ${flush.upserted} records (${flush.remaining} queued).`);
    } else {
      setStatus("err", flush?.error || "Sync failed.");
    }
    await refresh();
  })();
});

copyDiagBtn.addEventListener("click", () => {
  void (async () => {
    const { activeTabIsWhatsApp, tabDiag } = await queryActiveWhatsAppDebug();
    // Zero-PII diagnostic snapshot (counts and status only, never message text, names, or tokens).
    const snapshot = {
      app: "pocketcontext-echo-extension",
      status: latestStatus,
      autopilot: latestApState
        ? {
            status: latestApState.status,
            visitedToday: latestApState.visitedToday,
            skippedUnchangedInRun: latestApState.skippedUnchangedInRun,
            trackedChatsCount: latestTrackedCount,
            serverCounts: latestApState.serverCounts,
            blockedReason: latestApState.blockedReason,
            skipUnread: latestApConfig?.skipUnread,
            skipUnchanged: latestApConfig?.skipUnchanged,
            downloadMedia: latestApConfig?.downloadMedia,
          }
        : null,
      activeTabIsWhatsApp,
      tabDiagnostics: tabDiag,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      copyDiagBtn.textContent = "Copied!";
      setTimeout(() => {
        copyDiagBtn.textContent = "Copy debug";
      }, 1500);
    } catch {
      setStatus("err", "Clipboard write failed.");
    }
  })();
});

for (const kind of Object.keys(kindInputs) as EnrichmentKind[]) {
  kindInputs[kind].addEventListener("change", () => {
    void (async () => {
      const nextKinds = {
        ...(latestApConfig?.kinds || {
          chats: true,
          history: true,
          contacts: true,
          groups: true,
          archived: true,
        }),
        [kind]: kindInputs[kind].checked,
      };
      await sendRuntime({
        type: "ECHO_AUTOPILOT_SET_CONFIG",
        config: { kinds: nextKinds },
      });
      await refresh();
    })();
  });
}

apSkipUnreadToggle.addEventListener("change", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_AUTOPILOT_SET_CONFIG",
      config: { skipUnread: apSkipUnreadToggle.checked },
    });
    await refresh();
  })();
});

apSkipUnchangedToggle.addEventListener("change", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_AUTOPILOT_SET_CONFIG",
      config: { skipUnchanged: apSkipUnchangedToggle.checked },
    });
    await refresh();
  })();
});

apDownloadMediaToggle.addEventListener("change", () => {
  void (async () => {
    await sendRuntime({
      type: "ECHO_AUTOPILOT_SET_CONFIG",
      config: { downloadMedia: apDownloadMediaToggle.checked },
    });
    await refresh();
  })();
});

apRefreshBtn.addEventListener("click", () => {
  void (async () => {
    apMessage.textContent = "Checking missing items on Echo server…";
    const res = await sendRuntime<{ ok: boolean; error?: string }>({
      type: "ECHO_AUTOPILOT_REFRESH",
    });
    if (!res?.ok && res?.error) {
      apMessage.textContent = res.error;
      apMessage.className = "ap-msg err";
    }
    await refresh();
  })();
});

apStartBtn.addEventListener("click", () => {
  void (async () => {
    apMessage.textContent = "Starting Autopilot…";
    apMessage.className = "ap-msg";
    const res = await sendRuntime<{ ok: boolean; error?: string }>({
      type: "ECHO_AUTOPILOT_START",
      scope: "all",
    });
    if (!res?.ok && res?.error) {
      apMessage.textContent = res.error;
      apMessage.className = "ap-msg err";
    }
    await refresh();
  })();
});

apStartArchivedBtn.addEventListener("click", () => {
  void (async () => {
    apMessage.textContent = "Opening Archived folder…";
    apMessage.className = "ap-msg";
    const res = await sendRuntime<{ ok: boolean; error?: string }>({
      type: "ECHO_AUTOPILOT_START",
      scope: "archived",
    });
    if (!res?.ok && res?.error) {
      apMessage.textContent = res.error;
      apMessage.className = "ap-msg err";
    }
    await refresh();
  })();
});

apStartCurrentBtn.addEventListener("click", () => {
  void (async () => {
    apMessage.textContent = "Walking back in open chat & loading media…";
    apMessage.className = "ap-msg";
    const res = await sendRuntime<{ ok: boolean; error?: string }>({
      type: "ECHO_AUTOPILOT_START",
      scope: "current",
    });
    if (!res?.ok && res?.error) {
      apMessage.textContent = res.error;
      apMessage.className = "ap-msg err";
    }
    await refresh();
  })();
});

apStopBtn.addEventListener("click", () => {
  void (async () => {
    await sendRuntime({ type: "ECHO_AUTOPILOT_STOP" });
    await refresh();
  })();
});

window.addEventListener("unload", () => {
  if (pollTimer !== null) clearInterval(pollTimer);
});

void refresh().then(() => {
  if (serverUrl.value.trim() && ingestToken.value.trim()) {
    void sendRuntime({ type: "ECHO_AUTOPILOT_REFRESH" }).then(() => refresh());
  }
});
