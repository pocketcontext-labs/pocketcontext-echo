import {
  defaultAutopilotConfig,
  defaultAutopilotState,
  reconcileBlockedAutopilotState,
  sanitizeAutopilotConfig,
  selectedKindsList,
  tabsMatchOrigin,
  type AutopilotConfig,
  type AutopilotScope,
  type AutopilotState,
  type EnrichmentItem,
  type EnrichmentKind,
  type LiveWhatsAppHealth,
  type TrackedChatEntry,
  type TrackedChatsMap,
} from "./autopilot";
import { buildIngestHeaders, startDevHotReloadPolling } from "./kit";
import type {
  AutopilotStepRequest,
  AutopilotStepResult,
  ExtensionConfig,
  ExtensionStatus,
  IngestBatchPayload,
  PendingRefreshHint,
} from "./types";

const CONFIG_KEY = "echo_config";
const QUEUE_KEY = "echo_queue";
const STATS_KEY = "echo_stats";
const AUTOPILOT_CFG_KEY = "echo_autopilot_config";
const AUTOPILOT_STATE_KEY = "echo_autopilot_state";
const AUTOPILOT_TRACKED_KEY = "echo_autopilot_tracked";
const MAX_TRACKED_CHATS = 2500;

const MAX_QUEUED_BATCHES = 80;
const FLUSH_ALARM = "echo_flush_alarm";
const AUTOPILOT_STEP_ALARM = "echo_autopilot_step";

interface StoredStats {
  dayKey: string;
  capturedToday: number;
  upsertedToday: number;
  totalSentItems: number;
  lastFlushAt: string;
  lastError: string;
  lastStatusCode: number;
}

const DEFAULT_CONFIG: ExtensionConfig = {
  serverUrl: "",
  ingestToken: "",
  paused: false,
};

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultStats(): StoredStats {
  return {
    dayKey: todayKey(),
    capturedToday: 0,
    upsertedToday: 0,
    totalSentItems: 0,
    lastFlushAt: "",
    lastError: "",
    lastStatusCode: 0,
  };
}

let flushPromise: Promise<{ ok: boolean; sent: number; upserted: number; remaining: number; error?: string }> | null = null;
let queueChain: Promise<void> = Promise.resolve();
let autopilotStateChain: Promise<unknown> = Promise.resolve();
let autopilotStepPromise: Promise<void> | null = null;
let pendingRefreshPromise: Promise<void> | null = null;
let autopilotCancelEpoch = 0;
const avatarDataCache = new Map<string, string>();
const MAX_AVATAR_CACHE = 400;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function fetchAndShrinkAvatar(rawUrl: string): Promise<string> {
  const url = (rawUrl || "").trim();
  if (/^data:image\/(webp|jpeg|png);base64,/i.test(url)) {
    return url.length <= 44_000 ? url : "";
  }
  if (!/^https:\/\/[^/]*whatsapp\.net\//i.test(url)) return "";
  const cached = avatarDataCache.get(url);
  if (cached !== undefined) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const resp = await fetch(url, { signal: controller.signal, credentials: "omit" });
    if (!resp.ok) {
      avatarDataCache.set(url, "");
      return "";
    }
    const blob = await resp.blob();
    if (!blob.size || blob.size > 4_000_000) {
      avatarDataCache.set(url, "");
      return "";
    }
    let outBlob: Blob = blob;
    let mime = blob.type || "image/jpeg";
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      const bitmap = await createImageBitmap(blob);
      try {
        const size = 96;
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const side = Math.min(bitmap.width, bitmap.height);
          const sx = Math.floor((bitmap.width - side) / 2);
          const sy = Math.floor((bitmap.height - side) / 2);
          ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
          try {
            outBlob = await canvas.convertToBlob({ type: "image/webp", quality: 0.78 });
            mime = "image/webp";
          } catch {
            outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
            mime = "image/jpeg";
          }
        }
      } finally {
        bitmap.close();
      }
    }
    if (mime !== "image/webp" && mime !== "image/jpeg" && mime !== "image/png") {
      avatarDataCache.set(url, "");
      return "";
    }
    const buf = new Uint8Array(await outBlob.arrayBuffer());
    if (buf.length < 24 || buf.length > 34_000) {
      avatarDataCache.set(url, "");
      return "";
    }
    const dataUri = `data:${mime};base64,${bytesToBase64(buf)}`;
    if (avatarDataCache.size >= MAX_AVATAR_CACHE) {
      const oldest = avatarDataCache.keys().next().value;
      if (oldest) avatarDataCache.delete(oldest);
    }
    avatarDataCache.set(url, dataUri);
    return dataUri;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function hydrateBatchAvatars(batch: IngestBatchPayload): Promise<IngestBatchPayload> {
  const targets: Array<{ avatar_url?: string; avatar_data?: string }> = [];
  for (const c of batch.chats || []) {
    if (c.avatar_url && !c.avatar_data) targets.push(c);
  }
  for (const c of batch.contacts || []) {
    if (c.avatar_url && !c.avatar_data) targets.push(c);
  }
  for (const mb of batch.members || []) {
    if (mb.avatar_url && !mb.avatar_data) targets.push(mb);
  }
  const capped = targets.slice(0, 48);
  if (capped.length > 0) {
    let idx = 0;
    const worker = async () => {
      while (idx < capped.length) {
        const cur = capped[idx++];
        if (!cur.avatar_url) continue;
        const dataUri = await fetchAndShrinkAvatar(cur.avatar_url);
        if (dataUri) {
          cur.avatar_data = dataUri;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, capped.length) }, () => worker()));
  }
  // Strip transient WhatsApp CDN/blob URLs before posting to Echo server.
  return {
    ...batch,
    chats: (batch.chats || []).map(({ avatar_url: _u, ...rest }) => rest),
    contacts: (batch.contacts || []).map(({ avatar_url: _u, ...rest }) => rest),
    messages: (batch.messages || []).map(({ media_thumb_url: _u, ...rest }) => rest),
    members: batch.members ? batch.members.map(({ avatar_url: _u, ...rest }) => rest) : undefined,
  };
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:") {
      return u.origin;
    }
  } catch {
    // Fall back to trimmed value while typing.
  }
  return trimmed;
}

async function getConfig(): Promise<ExtensionConfig> {
  const data = await chrome.storage.local.get(CONFIG_KEY);
  return { ...DEFAULT_CONFIG, ...(data[CONFIG_KEY] || {}) };
}

async function setConfig(cfg: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const prev = await getConfig();
  const next: ExtensionConfig = {
    serverUrl: cfg.serverUrl !== undefined ? normalizeServerUrl(cfg.serverUrl) : prev.serverUrl,
    ingestToken: cfg.ingestToken !== undefined ? cfg.ingestToken.trim() : prev.ingestToken,
    paused: cfg.paused !== undefined ? Boolean(cfg.paused) : prev.paused,
  };
  await chrome.storage.local.set({ [CONFIG_KEY]: next });
  if (next.paused) {
    const apState = await getAutopilotState();
    if (apState.status === "running") {
      await stopAutopilot();
    }
  }
  return next;
}

async function getQueue(): Promise<IngestBatchPayload[]> {
  const data = await chrome.storage.local.get(QUEUE_KEY);
  return Array.isArray(data[QUEUE_KEY]) ? (data[QUEUE_KEY] as IngestBatchPayload[]) : [];
}

async function setQueue(queue: IngestBatchPayload[]): Promise<void> {
  await chrome.storage.local.set({ [QUEUE_KEY]: queue.slice(-MAX_QUEUED_BATCHES) });
}

async function getStats(): Promise<StoredStats> {
  const data = await chrome.storage.local.get(STATS_KEY);
  const s: StoredStats = { ...defaultStats(), ...(data[STATS_KEY] || {}) };
  if (s.dayKey !== todayKey()) {
    s.dayKey = todayKey();
    s.capturedToday = 0;
    s.upsertedToday = 0;
  }
  return s;
}

async function setStats(patch: Partial<StoredStats>): Promise<StoredStats> {
  const next = { ...(await getStats()), ...patch };
  await chrome.storage.local.set({ [STATS_KEY]: next });
  return next;
}

function batchItemCount(b: IngestBatchPayload): number {
  return (b.contacts?.length || 0) + (b.chats?.length || 0) + (b.messages?.length || 0) + (b.members?.length || 0);
}

function describeHttpError(status: number, bodyText: string): string {
  if (status === 401) {
    return "Unauthorized (401): invalid or revoked X-Echo-Ingest-Token. Generate a new echo_ing_ token in Echo -> Chrome & MCP.";
  }
  if (status === 403) {
    return "Forbidden (403): server rejected the extension Origin or route. Check Server URL and ensure Echo Drop is up to date.";
  }
  const snippet = bodyText.trim().slice(0, 140);
  return `Server returned HTTP ${status}${snippet ? `: ${snippet}` : ""}`;
}

async function testConnection(): Promise<{ ok: boolean; status: number; message: string; label?: string }> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, status: 0, message: "Enter your Echo Server URL and echo_ing_ token first." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/ping`, {
      method: "GET",
      headers: buildIngestHeaders("X-Echo-Ingest-Token", cfg.ingestToken),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!resp.ok) {
      const message = describeHttpError(resp.status, text);
      await setStats({ lastError: message, lastStatusCode: resp.status });
      return { ok: false, status: resp.status, message };
    }
    let parsed: { token_label?: string; token_prefix?: string } = {};
    try {
      parsed = JSON.parse(text) as { token_label?: string; token_prefix?: string };
    } catch {
      // ignore
    }
    await setStats({ lastError: "", lastStatusCode: resp.status });
    return {
      ok: true,
      status: resp.status,
      label: parsed.token_label,
      message: `Connected${parsed.token_label ? ` (${parsed.token_label})` : ""}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network error reaching Echo server.";
    await setStats({ lastError: message, lastStatusCode: 0 });
    return { ok: false, status: 0, message };
  } finally {
    clearTimeout(timer);
  }
}

function enqueueBatchSerialized(batch: IngestBatchPayload): Promise<void> {
  queueChain = queueChain
    .then(async () => {
      const queue = await getQueue();
      queue.push(batch);
      await setQueue(queue);
      const stats = await getStats();
      await setStats({ capturedToday: stats.capturedToday + batchItemCount(batch) });
    })
    .catch(() => {});
  return queueChain;
}

function shiftBatchSerialized(): Promise<void> {
  queueChain = queueChain
    .then(async () => {
      const queue = await getQueue();
      if (queue.length > 0) {
        queue.shift();
        await setQueue(queue);
      }
    })
    .catch(() => {});
  return queueChain;
}

function flushQueue(): Promise<{ ok: boolean; sent: number; upserted: number; remaining: number; error?: string }> {
  if (flushPromise) {
    return flushPromise;
  }
  const p = runFlushQueue().finally(() => {
    if (flushPromise === p) {
      flushPromise = null;
    }
  });
  flushPromise = p;
  return p;
}

async function runFlushQueue(): Promise<{ ok: boolean; sent: number; upserted: number; remaining: number; error?: string }> {
  await queueChain;
  const cfg = await getConfig();
  let queue = await getQueue();
  if (!cfg.serverUrl || !cfg.ingestToken || cfg.paused || queue.length === 0) {
    return { ok: true, sent: 0, upserted: 0, remaining: queue.length };
  }

  let sentItems = 0;
  let upsertedItems = 0;
  try {
    while (true) {
      await queueChain;
      queue = await getQueue();
      if (queue.length === 0) break;

      const batch = queue[0];
      const hydrated = await hydrateBatchAvatars(batch);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const resp = await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
          method: "POST",
          headers: buildIngestHeaders("X-Echo-Ingest-Token", cfg.ingestToken, {
            "Content-Type": "application/json",
          }),
          body: JSON.stringify(hydrated),
          signal: controller.signal,
        });
        const text = await resp.text();
        if (!resp.ok) {
          const errMsg = describeHttpError(resp.status, text);
          await setStats({ lastError: errMsg, lastStatusCode: resp.status });
          return { ok: false, sent: sentItems, upserted: upsertedItems, remaining: queue.length, error: errMsg };
        }
        let parsed: { items_upserted?: number } = {};
        try {
          parsed = JSON.parse(text) as { items_upserted?: number };
        } catch {
          // ignore
        }
        sentItems += batchItemCount(batch);
        upsertedItems += Number(parsed.items_upserted || 0);
        await shiftBatchSerialized();
      } finally {
        clearTimeout(timer);
      }
    }

    const prev = await getStats();
    await setStats({
      upsertedToday: prev.upsertedToday + upsertedItems,
      totalSentItems: prev.totalSentItems + sentItems,
      lastFlushAt: new Date().toISOString(),
      lastError: "",
      lastStatusCode: 200,
    });
    return { ok: true, sent: sentItems, upserted: upsertedItems, remaining: 0 };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Network error flushing ingest queue.";
    await setStats({ lastError: errMsg, lastStatusCode: 0 });
    const latestQueue = await getQueue();
    return { ok: false, sent: sentItems, upserted: upsertedItems, remaining: latestQueue.length, error: errMsg };
  }
}

async function getStatus(): Promise<ExtensionStatus> {
  const [cfg, queue, stats] = await Promise.all([getConfig(), getQueue(), getStats()]);
  const queuedItems = queue.reduce((sum, b) => sum + batchItemCount(b), 0);
  return {
    configured: Boolean(cfg.serverUrl && cfg.ingestToken),
    paused: cfg.paused,
    queuedBatches: queue.length,
    queuedItems,
    capturedToday: stats.capturedToday,
    upsertedToday: stats.upsertedToday,
    totalSentItems: stats.totalSentItems,
    lastFlushAt: stats.lastFlushAt,
    lastError: stats.lastError,
    lastStatusCode: stats.lastStatusCode,
  };
}

// --- Opt-in Read-Only WhatsApp Web Autopilot ---

async function getAutopilotConfig(): Promise<AutopilotConfig> {
  const res = await chrome.storage.local.get(AUTOPILOT_CFG_KEY);
  return sanitizeAutopilotConfig(
    (res[AUTOPILOT_CFG_KEY] || {}) as Partial<AutopilotConfig>,
    defaultAutopilotConfig(),
  );
}

async function setAutopilotConfig(partial: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  const cur = await getAutopilotConfig();
  const next = sanitizeAutopilotConfig(partial, cur);
  await chrome.storage.local.set({ [AUTOPILOT_CFG_KEY]: next });
  return next;
}

async function getAutopilotState(): Promise<AutopilotState> {
  const res = await chrome.storage.local.get(AUTOPILOT_STATE_KEY);
  const today = todayKey();
  const s: AutopilotState = {
    ...defaultAutopilotState(today),
    ...(res[AUTOPILOT_STATE_KEY] || {}),
  };
  if (!s.serverCounts) {
    s.serverCounts = { chats: 0, history: 0, contacts: 0, groups: 0, archived: 0 };
  } else if (typeof s.serverCounts.archived !== "number") {
    s.serverCounts.archived = 0;
  }
  if (!Array.isArray(s.visitedHashes)) {
    s.visitedHashes = [];
  }
  if (!Array.isArray(s.skippedHashes)) {
    s.skippedHashes = [];
  }
  if (typeof s.skippedUnchangedInRun !== "number") {
    s.skippedUnchangedInRun = s.skippedHashes.length;
  }
  if (s.dayKey !== today) {
    s.dayKey = today;
    s.visitedToday = 0;
  }
  return s;
}

async function saveAutopilotState(state: AutopilotState): Promise<void> {
  await chrome.storage.local.set({ [AUTOPILOT_STATE_KEY]: state });
}

function mutateAutopilotState(mutator: (state: AutopilotState) => void): Promise<AutopilotState> {
  const next = autopilotStateChain.then(async () => {
    const state = await getAutopilotState();
    mutator(state);
    await saveAutopilotState(state);
    return state;
  });
  autopilotStateChain = next.catch(() => {});
  return next;
}

async function getTrackedChats(): Promise<TrackedChatsMap> {
  const res = await chrome.storage.local.get(AUTOPILOT_TRACKED_KEY);
  const raw = res[AUTOPILOT_TRACKED_KEY];
  if (!raw || typeof raw !== "object") return {};
  return raw as TrackedChatsMap;
}

async function saveTrackedChat(
  titleHash: string,
  snapshot: Omit<TrackedChatEntry, "syncedAt">,
): Promise<void> {
  if (!titleHash) return;
  const map = await getTrackedChats();
  map[titleHash] = { ...snapshot, syncedAt: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_TRACKED_CHATS) {
    keys.sort((a, b) => (map[b]?.syncedAt || 0) - (map[a]?.syncedAt || 0));
    const pruned: TrackedChatsMap = {};
    for (const k of keys.slice(0, MAX_TRACKED_CHATS)) {
      pruned[k] = map[k];
    }
    await chrome.storage.local.set({ [AUTOPILOT_TRACKED_KEY]: pruned });
    return;
  }
  await chrome.storage.local.set({ [AUTOPILOT_TRACKED_KEY]: map });
}

async function clearTrackedChats(): Promise<void> {
  await chrome.storage.local.set({ [AUTOPILOT_TRACKED_KEY]: {} });
}

async function fetchEnrichmentQueue(
  kinds: EnrichmentKind[],
  limit: number,
): Promise<{
  ok: boolean;
  items: EnrichmentItem[];
  counts: Record<EnrichmentKind, number>;
  pendingRefreshes: PendingRefreshHint[];
  error?: string;
}> {
  const emptyCounts: Record<EnrichmentKind, number> = {
    chats: 0,
    history: 0,
    contacts: 0,
    groups: 0,
    archived: 0,
  };
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return {
      ok: false,
      items: [],
      counts: emptyCounts,
      pendingRefreshes: [],
      error: "Configure Echo Server URL and Ingest Token first.",
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const qs = new URLSearchParams({
      kinds: kinds.length > 0 ? kinds.join(",") : "chats",
      limit: String(Math.min(100, Math.max(1, limit))),
    });
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/enrichment-queue?${qs.toString()}`, {
      method: "GET",
      headers: buildIngestHeaders("X-Echo-Ingest-Token", cfg.ingestToken),
      signal: controller.signal,
    });
    if (resp.status === 401) {
      return {
        ok: false,
        items: [],
        counts: emptyCounts,
        pendingRefreshes: [],
        error: "Ingest token rejected (HTTP 401).",
      };
    }
    if (!resp.ok) {
      return {
        ok: false,
        items: [],
        counts: emptyCounts,
        pendingRefreshes: [],
        error: `Server returned HTTP ${resp.status}.`,
      };
    }
    const data = (await resp.json()) as {
      items?: EnrichmentItem[];
      counts?: Partial<Record<EnrichmentKind, number>>;
      pending_refreshes?: PendingRefreshHint[];
    };
    const counts: Record<EnrichmentKind, number> = {
      chats: Number(data.counts?.chats || 0),
      history: Number(data.counts?.history || 0),
      contacts: Number(data.counts?.contacts || 0),
      groups: Number(data.counts?.groups || 0),
      archived: Number(data.counts?.archived || 0),
    };
    return {
      ok: true,
      items: Array.isArray(data.items) ? data.items : [],
      counts,
      pendingRefreshes: Array.isArray(data.pending_refreshes) ? data.pending_refreshes : [],
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      counts: emptyCounts,
      pendingRefreshes: [],
      error: err instanceof Error ? err.message : "Failed to fetch enrichment queue",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function markRefreshCompletedOnServer(jobId: string): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.ingestToken || !jobId) return;
  try {
    await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
      method: "POST",
      headers: buildIngestHeaders("X-Echo-Ingest-Token", cfg.ingestToken, {
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({
        source: "extension",
        surface: "priority_refresh",
        page_url: "https://web.whatsapp.com/",
        refresh_completed_id: jobId,
        contacts: [],
        chats: [],
        messages: [],
      }),
    });
  } catch {
    // Non-fatal: job will auto-expire after TTL.
  }
}

function sendPriorityRefreshToTab(
  tabId: number,
  job: PendingRefreshHint,
): Promise<AutopilotStepResult> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "ECHO_RUN_PRIORITY_REFRESH", job }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: "WhatsApp Web tab not ready yet." });
        return;
      }
      resolve((resp as AutopilotStepResult) || { ok: false, error: "Empty response." });
    });
  });
}

async function hasOpenEchoServerTab(serverUrl: string): Promise<boolean> {
  if (!serverUrl) return false;
  try {
    const tabs = await chrome.tabs.query({});
    return tabsMatchOrigin(tabs, serverUrl);
  } catch {
    return false;
  }
}

function checkAndRunPendingRefreshes(tabId: number): Promise<void> {
  if (pendingRefreshPromise) return pendingRefreshPromise;
  const p = (async () => {
    const [cfg, apState] = await Promise.all([getConfig(), getAutopilotState()]);
    if (cfg.paused || !cfg.serverUrl || !cfg.ingestToken) return;
    if (apState.status === "running") return;
    // Never wake a sleeping Drop VM just to check for pending refreshes when no Echo UI tab is open.
    if (!(await hasOpenEchoServerTab(cfg.serverUrl))) return;

    const fetched = await fetchEnrichmentQueue(["chats"], 1);
    if (!fetched.ok || fetched.pendingRefreshes.length === 0) return;

    // Run newest user-triggered refresh job(s) from the backlog immediately.
    const jobs = fetched.pendingRefreshes.slice(-3).reverse();
    for (const job of jobs) {
      const latestCfg = await getConfig();
      const latestAp = await getAutopilotState();
      if (latestCfg.paused || latestAp.status === "running") break;

      await mutateAutopilotState((s) => {
        s.lastMessage = `Refreshing mirror from backlog (${job.resource_type})…`;
        s.lastActionAt = new Date().toISOString();
      });

      const res = await sendPriorityRefreshToTab(tabId, job);
      if (res.blockedReason) {
        await tripAutopilotCircuitBreaker(res.blockedReason);
        return;
      }
      if (!res.ok) {
        continue;
      }
      await flushQueue();
      await markRefreshCompletedOnServer(job.id);

      const parts: string[] = [];
      if (res.messagesExtracted) parts.push(`${res.messagesExtracted} msgs`);
      if (res.mediaDownloaded) parts.push(`${res.mediaDownloaded} media`);
      if (res.drawerCaptured) parts.push("info ✓");
      const suffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
      await mutateAutopilotState((s) => {
        if (s.status === "blocked") {
          s.status = "idle";
          s.blockedReason = "";
        }
        s.lastVisitedLabel = res.visitedLabel || "chat";
        s.lastActionAt = new Date().toISOString();
        s.lastMessage = `Refreshed mirror: ${res.visitedLabel || "chat"}${suffix} ✓`;
      });
    }
  })()
    .catch(() => {})
    .finally(() => {
      if (pendingRefreshPromise === p) pendingRefreshPromise = null;
    });
  pendingRefreshPromise = p;
  return p;
}

function buildPriorityHashMap(items: EnrichmentItem[]): Record<string, { kind: EnrichmentKind; priority: number }> {
  const out: Record<string, { kind: EnrichmentKind; priority: number }> = {};
  for (const item of items) {
    if (!item.title_hash) continue;
    const prev = out[item.title_hash];
    if (!prev || item.priority > prev.priority) {
      out[item.title_hash] = { kind: item.kind, priority: item.priority };
    }
  }
  return out;
}

async function sendAbortToTab(tabId: number | null): Promise<void> {
  if (tabId === null) return;
  try {
    await new Promise<void>((resolve) => {
      chrome.tabs.sendMessage(tabId, { type: "ECHO_AUTOPILOT_ABORT" }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  } catch {
    // Tab may already be closed.
  }
}

async function findWhatsAppTab(preferredTabId: number | null): Promise<number | null> {
  if (preferredTabId !== null) {
    try {
      const t = await chrome.tabs.get(preferredTabId);
      if (t.id !== undefined && typeof t.url === "string" && /^https:\/\/web\.whatsapp\.com\//i.test(t.url)) {
        return t.id;
      }
    } catch {
      // Tab closed; fall through to search open WhatsApp Web tabs.
    }
  }
  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const cur = activeTabs[0];
  if (cur?.id !== undefined && typeof cur.url === "string" && /^https:\/\/web\.whatsapp\.com\//i.test(cur.url)) {
    return cur.id;
  }
  const waTabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  const first = waTabs.find((t) => t.id !== undefined);
  return first?.id ?? null;
}

async function tripAutopilotCircuitBreaker(reason: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let prevTabId: number | null = null;
  const state = await mutateAutopilotState((s) => {
    prevTabId = s.tabId;
    s.status = "blocked";
    s.tabId = null;
    s.currentChatLabel = "";
    s.blockedReason = reason;
    s.lastMessage = reason;
    s.lastActionAt = new Date().toISOString();
  });
  await sendAbortToTab(prevTabId);
  return state;
}

function probeWhatsAppTabHealth(tabId: number): Promise<LiveWhatsAppHealth | null> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "ECHO_GET_DEBUG" }, (resp) => {
      if (chrome.runtime.lastError || !resp || typeof resp !== "object") {
        resolve(null);
        return;
      }
      const r = resp as LiveWhatsAppHealth;
      resolve({
        ok: Boolean(r.ok),
        hasPaneSide: Boolean(r.hasPaneSide),
        circuitBreaker: typeof r.circuitBreaker === "string" ? r.circuitBreaker : null,
      });
    });
  });
}

async function reconcileStaleBlockedState(preferredTabId: number | null = null): Promise<AutopilotState> {
  const current = await getAutopilotState();
  if (current.status !== "blocked") return current;
  const tabId = await findWhatsAppTab(preferredTabId ?? current.tabId);
  if (tabId === null) return current;
  const live = await probeWhatsAppTabHealth(tabId);
  const next = reconcileBlockedAutopilotState(current, live);
  if (!next) return current;
  return mutateAutopilotState((s) => {
    if (s.status !== "blocked") return;
    s.status = next.status;
    s.blockedReason = next.blockedReason;
    s.lastMessage = next.lastMessage;
    s.lastActionAt = next.lastActionAt;
  });
}

async function finishAutopilot(message: string): Promise<AutopilotState> {
  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  let prevTabId: number | null = null;
  const state = await mutateAutopilotState((s) => {
    prevTabId = s.tabId;
    s.status = "idle";
    s.tabId = null;
    s.currentChatLabel = "";
    s.lastMessage = message;
    s.lastActionAt = new Date().toISOString();
  });
  await sendAbortToTab(prevTabId);
  return state;
}

function sendAutopilotStepToTab(tabId: number, request: AutopilotStepRequest): Promise<AutopilotStepResult> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "ECHO_AUTOPILOT_STEP", request }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({
          ok: false,
          error: "WhatsApp Web tab needs a reload so the Echo extension can attach.",
        });
        return;
      }
      resolve((resp as AutopilotStepResult) || { ok: false, error: "Empty response from WhatsApp tab." });
    });
  });
}

function triggerAutopilotStep(): Promise<void> {
  if (autopilotStepPromise) return autopilotStepPromise;
  const p = runAutopilotStep().finally(() => {
    if (autopilotStepPromise === p) {
      autopilotStepPromise = null;
    }
  });
  autopilotStepPromise = p;
  return p;
}

async function runAutopilotStep(): Promise<void> {
  const myEpoch = autopilotCancelEpoch;
  let stepsInLoop = 0;
  let currentChatMediaTotal = 0;
  let currentChatOlderTotal = 0;
  let currentChatScrollsTotal = 0;
  try {
    while (autopilotCancelEpoch === myEpoch) {
      const [cfg, apCfg, state] = await Promise.all([
        getConfig(),
        getAutopilotConfig(),
        getAutopilotState(),
      ]);
      if (state.status !== "running") return;

      if (cfg.paused || !cfg.serverUrl || !cfg.ingestToken) {
        await finishAutopilot("Stopped: capture paused or server not configured.");
        return;
      }

      const scope: AutopilotScope =
        state.scope === "archived"
          ? "archived"
          : state.scope === "current"
            ? "current"
            : "all";

      const kinds = selectedKindsList(apCfg);
      if (scope !== "current" && kinds.length === 0) {
        await finishAutopilot("Stopped: no categories selected.");
        return;
      }

      const tabId = await findWhatsAppTab(state.tabId);
      if (tabId === null) {
        await finishAutopilot("Stopped: open https://web.whatsapp.com first.");
        return;
      }

      // Periodically refresh server enrichment counts (on first step and every 5 steps).
      if (stepsInLoop === 0 || stepsInLoop % 5 === 0) {
        const fetched = await fetchEnrichmentQueue(
          kinds.length > 0 ? kinds : ["chats", "history", "contacts", "groups", "archived"],
          25,
        );
        if (autopilotCancelEpoch !== myEpoch) return;
        if (fetched.ok) {
          await mutateAutopilotState((s) => {
            s.tabId = tabId;
            s.serverCounts = fetched.counts;
          });
        } else {
          await mutateAutopilotState((s) => {
            s.tabId = tabId;
          });
        }
      }

      const visitedHashes = Array.isArray(state.visitedHashes) ? state.visitedHashes : [];
      const skippedHashes = Array.isArray(state.skippedHashes) ? state.skippedHashes : [];
      const trackedChats = scope !== "current" && apCfg.skipUnchanged ? await getTrackedChats() : {};
      const stepReq: AutopilotStepRequest = {
        visitedHashes: [...visitedHashes, ...skippedHashes],
        trackedChats,
        skipUnchanged: scope !== "current" && apCfg.skipUnchanged,
        downloadMedia: scope === "current" ? true : apCfg.downloadMedia,
        continueCurrentScroll: scope === "current" && stepsInLoop > 0,
        resetToTop: visitedHashes.length === 0 && skippedHashes.length === 0,
        scope,
        kinds: apCfg.kinds,
        skipUnread: apCfg.skipUnread,
        settleMs: apCfg.settleMs,
        scrollSteps: scope === "current" ? 10 : apCfg.kinds.history ? apCfg.scrollSteps : 0,
      };

      await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        s.tabId = tabId;
        s.currentChatLabel = scope === "current" ? s.lastVisitedLabel || "current chat" : "scanning…";
        if (scope === "current") {
          s.lastMessage =
            stepsInLoop === 0
              ? "Walking back in open chat & loading media previews…"
              : `Walking back in ${s.lastVisitedLabel || "chat"} (pass #${stepsInLoop + 1}, ${currentChatMediaTotal} previews loaded)…`;
        } else {
          const scopeLabel = scope === "archived" ? "archived chat" : "chat";
          s.lastMessage =
            visitedHashes.length === 0 && skippedHashes.length === 0
              ? `Starting from most recent ${scopeLabel}…`
              : `Scanning for next changed ${scopeLabel} (#${visitedHashes.length + 1})…`;
        }
        s.lastActionAt = new Date().toISOString();
      });

      const stepRes = await sendAutopilotStepToTab(tabId, stepReq);
      if (autopilotCancelEpoch !== myEpoch || stepRes.canceled) {
        return;
      }
      if (stepRes.blockedReason) {
        await tripAutopilotCircuitBreaker(stepRes.blockedReason);
        return;
      }
      if (!stepRes.ok) {
        await finishAutopilot(`Stopped: ${stepRes.error || "Autopilot step failed."}`);
        return;
      }

      // Dedicated "This chat" deep history & media download loop.
      if (scope === "current") {
        await flushQueue();
        if (autopilotCancelEpoch !== myEpoch) return;
        currentChatMediaTotal += stepRes.mediaDownloaded || 0;
        currentChatOlderTotal += stepRes.olderHistoryClicks || 0;
        currentChatScrollsTotal += stepRes.scrollRounds || 0;
        stepsInLoop += 1;
        const label = stepRes.visitedLabel || "current chat";

        const parts: string[] = [`${currentChatScrollsTotal} scrolls`];
        if (currentChatMediaTotal > 0) parts.push(`${currentChatMediaTotal} media`);
        if (currentChatOlderTotal > 0) parts.push(`${currentChatOlderTotal} older sync`);

        if (stepRes.reachedChatStart) {
          await finishAutopilot(`Done! ${label}: reached beginning (${parts.join(", ")}).`);
          return;
        }
        await mutateAutopilotState((s) => {
          if (s.status !== "running") return;
          s.lastVisitedLabel = label;
          s.lastActionAt = new Date().toISOString();
          s.lastMessage = `${label}: walking back (${parts.join(", ")})…`;
        });
        await chrome.alarms.create(AUTOPILOT_STEP_ALARM, { delayInMinutes: 1 });
        continue;
      }

      const newlySkipped = Array.isArray(stepRes.skippedUnchangedHashes)
        ? stepRes.skippedUnchangedHashes
        : [];
      const mergedSkippedCount = new Set([...skippedHashes, ...newlySkipped]).size;

      if (stepRes.exhausted) {
        await flushQueue();
        await mutateAutopilotState((s) => {
          for (const h of newlySkipped) {
            if (!s.skippedHashes.includes(h)) s.skippedHashes.push(h);
          }
          s.skippedUnchangedInRun = s.skippedHashes.length;
        });
        const notes: string[] = [];
        if (mergedSkippedCount > 0) notes.push(`${mergedSkippedCount} unchanged skipped`);
        if (stepRes.skippedUnread && stepRes.skippedUnread > 0) {
          notes.push(`${stepRes.skippedUnread} unread skipped`);
        }
        const suffix = notes.length > 0 ? ` (${notes.join(", ")})` : "";
        if (visitedHashes.length === 0 && mergedSkippedCount > 0) {
          await finishAutopilot(`All up to date! ${mergedSkippedCount} unchanged chats skipped.`);
        } else {
          await finishAutopilot(`Done! Downloaded ${visitedHashes.length} chats newest → oldest${suffix}.`);
        }
        return;
      }

      // Flush captured messages/chats/contacts promptly to Echo BEFORE recording as tracked.
      const flushRes = await flushQueue();
      if (autopilotCancelEpoch !== myEpoch) return;

      if (
        stepRes.chatOpened === true &&
        stepRes.visitedTitleHash &&
        stepRes.trackedSnapshot &&
        flushRes.ok
      ) {
        await saveTrackedChat(stepRes.visitedTitleHash, stepRes.trackedSnapshot);
      }

      const latest = await mutateAutopilotState((s) => {
        if (s.status !== "running") return;
        for (const h of newlySkipped) {
          if (!s.skippedHashes.includes(h)) s.skippedHashes.push(h);
        }
        s.skippedUnchangedInRun = s.skippedHashes.length;
        if (stepRes.visitedTitleHash && !s.visitedHashes.includes(stepRes.visitedTitleHash)) {
          s.visitedHashes.push(stepRes.visitedTitleHash);
        }
        s.visitedToday += 1;
        s.currentChatLabel = "";
        s.lastVisitedLabel = stepRes.visitedLabel || "chat";
        s.lastActionAt = new Date().toISOString();
      });
      if (latest.status !== "running" || autopilotCancelEpoch !== myEpoch) return;

      stepsInLoop += 1;

      const detailParts: string[] = [];
      if (stepRes.inArchivedView) detailParts.push("archived");
      if (stepRes.chatOpened === false) detailParts.push("skipped");
      if (stepRes.messagesExtracted) detailParts.push(`${stepRes.messagesExtracted} msgs`);
      if (stepRes.mediaDownloaded) detailParts.push(`${stepRes.mediaDownloaded} media`);
      if (stepRes.olderHistoryClicks) detailParts.push(`${stepRes.olderHistoryClicks} older`);
      if (stepRes.scrollRounds) detailParts.push(`${stepRes.scrollRounds} scrolls`);
      if (stepRes.drawerCaptured) detailParts.push("info ✓");
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(", ")})` : "";
      const skippedSuffix =
        latest.skippedUnchangedInRun > 0 ? ` · ${latest.skippedUnchangedInRun} unchanged skipped` : "";

      await mutateAutopilotState((s) => {
        s.lastMessage = `Downloaded #${latest.visitedHashes.length}: ${latest.lastVisitedLabel}${detailSuffix}${skippedSuffix}`;
      });
      await chrome.alarms.create(AUTOPILOT_STEP_ALARM, { delayInMinutes: 1 });
    }
  } catch (err) {
    if (autopilotCancelEpoch !== myEpoch) return;
    const msg = err instanceof Error ? err.message : "Autopilot step failed";
    await finishAutopilot(`Stopped: ${msg}`);
  }
}

async function startAutopilot(scope: AutopilotScope = "all"): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const cfg = await getConfig();
  const apCfg = await getAutopilotConfig();
  const state = await getAutopilotState();
  if (!cfg.serverUrl || !cfg.ingestToken) {
    return { ok: false, state, error: "Configure Echo Server URL and Ingest Token first." };
  }
  if (cfg.paused) {
    return { ok: false, state, error: "Enable Echo capture (Active) before starting Autopilot." };
  }
  const kinds = selectedKindsList(apCfg);
  if (scope === "all" && kinds.length === 0) {
    return { ok: false, state, error: "Select at least one category." };
  }

  const tabId = await findWhatsAppTab(null);
  if (tabId === null) {
    return { ok: false, state, error: "Open https://web.whatsapp.com in Chrome first." };
  }

  const fetched = await fetchEnrichmentQueue(
    kinds.length > 0 ? kinds : ["chats", "history", "contacts", "groups", "archived"],
    100,
  );
  if (!fetched.ok) {
    return { ok: false, state: await getAutopilotState(), error: fetched.error || "Could not reach Echo server." };
  }

  autopilotCancelEpoch += 1;
  await chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  if (autopilotStepPromise) {
    await autopilotStepPromise.catch(() => {});
  }

  const started = await mutateAutopilotState((s) => {
    s.serverCounts = fetched.counts;
    s.scope = scope;
    s.visitedHashes = [];
    s.skippedHashes = [];
    s.skippedUnchangedInRun = 0;
    s.blockedReason = "";
    s.status = "running";
    s.tabId = tabId;
    s.currentChatLabel = "";
    s.lastMessage =
      scope === "archived"
        ? "Opening Archived folder (newest → oldest)…"
        : scope === "current"
          ? "Walking back in open chat & loading media previews…"
          : "Starting from newest chat (top → bottom)…";
    s.lastActionAt = new Date().toISOString();
  });

  void triggerAutopilotStep();
  return { ok: true, state: started };
}

async function stopAutopilot(): Promise<AutopilotState> {
  return finishAutopilot("Stopped by user.");
}

async function refreshAutopilotCounts(): Promise<{ ok: boolean; state: AutopilotState; error?: string }> {
  const apCfg = await getAutopilotConfig();
  const kinds = selectedKindsList(apCfg);
  const fetched = await fetchEnrichmentQueue(
    kinds.length > 0 ? kinds : ["chats", "history", "contacts", "groups", "archived"],
    50,
  );
  if (!fetched.ok) {
    return { ok: false, state: await getAutopilotState(), error: fetched.error };
  }
  const updated = await mutateAutopilotState((s) => {
    s.serverCounts = fetched.counts;
  });
  return { ok: true, state: updated };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
  // Autopilot is strictly manual opt-in: stop cleanly on browser restart.
  void chrome.alarms.clear(AUTOPILOT_STEP_ALARM);
  void mutateAutopilotState((s) => {
    if (s.status === "running") {
      s.status = "idle";
      s.tabId = null;
      s.currentChatLabel = "";
      s.lastMessage = "Stopped after browser restart. Click Start to run again.";
    }
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushQueue();
  } else if (alarm.name === AUTOPILOT_STEP_ALARM) {
    void triggerAutopilotStep();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && typeof tab.url === "string" && /^https:\/\/web\.whatsapp\.com\//i.test(tab.url)) {
    void checkAndRunPendingRefreshes(tabId);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((tab) => {
      if (typeof tab.url === "string" && /^https:\/\/web\.whatsapp\.com\//i.test(tab.url)) {
        void checkAndRunPendingRefreshes(tabId);
      }
    })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void getAutopilotState().then((state) => {
    if (state.tabId !== null && state.tabId === tabId) {
      if (state.status === "running") {
        void finishAutopilot("Stopped: WhatsApp Web tab was closed.");
      } else {
        void mutateAutopilotState((s) => {
          if (s.tabId === tabId) s.tabId = null;
        });
      }
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "ECHO_CHECK_PENDING_REFRESH") {
    const tid = sender.tab?.id;
    if (tid !== undefined) {
      void reconcileStaleBlockedState(tid);
      void checkAndRunPendingRefreshes(tid);
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "ECHO_ENQUEUE_BATCH" && msg.batch) {
    void (async () => {
      try {
        const cfg = await getConfig();
        if (cfg.paused) {
          sendResponse({ ok: true, skipped: true });
          return;
        }
        const batch = msg.batch as IngestBatchPayload;
        await enqueueBatchSerialized(batch);
        const res = await flushQueue();
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Enqueue failed" });
      }
    })();
    return true;
  }

  const respondAsync = (p: Promise<unknown>) => {
    void p
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
  };

  if (msg.type === "ECHO_GET_STATE") {
    respondAsync(
      Promise.all([
        getConfig(),
        getStatus(),
        getAutopilotConfig(),
        reconcileStaleBlockedState(),
        getTrackedChats(),
      ]).then(([config, status, autopilotConfig, autopilotState, trackedChats]) => ({
        ok: true,
        config,
        status,
        autopilotConfig,
        autopilotState,
        trackedCount: Object.keys(trackedChats).length,
      })),
    );
    return true;
  }

  if (msg.type === "ECHO_GET_CONFIG") {
    respondAsync(getConfig().then((config) => ({ ok: true, config })));
    return true;
  }

  if (msg.type === "ECHO_SAVE_CONFIG") {
    respondAsync(setConfig(msg.config || {}).then((config) => ({ ok: true, config })));
    return true;
  }

  if (msg.type === "ECHO_TEST_CONNECTION") {
    respondAsync(testConnection());
    return true;
  }

  if (msg.type === "ECHO_FLUSH_NOW") {
    respondAsync(flushQueue());
    return true;
  }

  if (msg.type === "ECHO_GET_STATUS") {
    respondAsync(getStatus().then((status) => ({ ok: true, status })));
    return true;
  }

  if (msg.type === "ECHO_AUTOPILOT_SET_CONFIG") {
    respondAsync(
      setAutopilotConfig(msg.config || {}).then((autopilotConfig) => ({
        ok: true,
        autopilotConfig,
      })),
    );
    return true;
  }

  if (msg.type === "ECHO_AUTOPILOT_REFRESH") {
    respondAsync(refreshAutopilotCounts());
    return true;
  }

  if (msg.type === "ECHO_AUTOPILOT_START") {
    const scope: AutopilotScope =
      msg.scope === "archived"
        ? "archived"
        : msg.scope === "current"
          ? "current"
          : "all";
    respondAsync(startAutopilot(scope));
    return true;
  }

  if (msg.type === "ECHO_AUTOPILOT_STOP") {
    respondAsync(stopAutopilot().then((state) => ({ ok: true, state })));
    return true;
  }

  if (msg.type === "ECHO_AUTOPILOT_CLEAR_HISTORY") {
    respondAsync(clearTrackedChats().then(() => ({ ok: true })));
    return true;
  }

  return false;
});

if (process.env.DEV_HOT_RELOAD === "1") {
  startDevHotReloadPolling(
    { bridgeUrl: "http://127.0.0.1:18999" },
    { reloadExtension: () => chrome.runtime.reload() },
  );
}
