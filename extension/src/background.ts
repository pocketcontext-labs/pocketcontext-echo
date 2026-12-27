import type { ExtensionConfig, ExtensionStatus, IngestBatchPayload } from "./types";

const CONFIG_KEY = "echo_config";
const QUEUE_KEY = "echo_queue";
const STATS_KEY = "echo_stats";
const MAX_QUEUED_BATCHES = 50;
const FLUSH_ALARM = "echo_flush_alarm";

interface StoredStats {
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

const DEFAULT_STATS: StoredStats = {
  totalSentItems: 0,
  lastFlushAt: "",
  lastError: "",
  lastStatusCode: 0,
};

function normalizeServerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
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
  return { ...DEFAULT_STATS, ...(data[STATS_KEY] || {}) };
}

async function setStats(patch: Partial<StoredStats>): Promise<StoredStats> {
  const next = { ...(await getStats()), ...patch };
  await chrome.storage.local.set({ [STATS_KEY]: next });
  return next;
}

function batchItemCount(b: IngestBatchPayload): number {
  return (b.contacts?.length || 0) + (b.chats?.length || 0) + (b.messages?.length || 0);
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
  try {
    const resp = await fetch(`${cfg.serverUrl}/api/ingest/ping`, {
      method: "GET",
      headers: {
        "X-Echo-Ingest-Token": cfg.ingestToken,
      },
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
  }
}

let flushing = false;

async function flushQueue(): Promise<{ ok: boolean; sent: number; remaining: number; error?: string }> {
  if (flushing) {
    const q = await getQueue();
    return { ok: true, sent: 0, remaining: q.length };
  }
  const cfg = await getConfig();
  const queue = await getQueue();
  if (!cfg.serverUrl || !cfg.ingestToken || cfg.paused || queue.length === 0) {
    return { ok: true, sent: 0, remaining: queue.length };
  }

  flushing = true;
  let sentItems = 0;
  try {
    while (queue.length > 0) {
      const batch = queue[0];
      const resp = await fetch(`${cfg.serverUrl}/api/ingest/batch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Echo-Ingest-Token": cfg.ingestToken,
        },
        body: JSON.stringify(batch),
      });
      const text = await resp.text();
      if (!resp.ok) {
        const errMsg = describeHttpError(resp.status, text);
        await setStats({ lastError: errMsg, lastStatusCode: resp.status });
        await setQueue(queue);
        return { ok: false, sent: sentItems, remaining: queue.length, error: errMsg };
      }
      sentItems += batchItemCount(batch);
      queue.shift();
      await setQueue(queue);
    }

    const prev = await getStats();
    await setStats({
      totalSentItems: prev.totalSentItems + sentItems,
      lastFlushAt: new Date().toISOString(),
      lastError: "",
      lastStatusCode: 200,
    });
    return { ok: true, sent: sentItems, remaining: 0 };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Network error flushing ingest queue.";
    await setStats({ lastError: errMsg, lastStatusCode: 0 });
    await setQueue(queue);
    return { ok: false, sent: sentItems, remaining: queue.length, error: errMsg };
  } finally {
    flushing = false;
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
    totalSentItems: stats.totalSentItems,
    lastFlushAt: stats.lastFlushAt,
    lastError: stats.lastError,
    lastStatusCode: stats.lastStatusCode,
  };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) {
    void flushQueue();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "ECHO_ENQUEUE_BATCH" && msg.batch) {
    void (async () => {
      const cfg = await getConfig();
      if (cfg.paused) {
        sendResponse({ ok: true, skipped: true });
        return;
      }
      const queue = await getQueue();
      queue.push(msg.batch as IngestBatchPayload);
      await setQueue(queue);
      const res = await flushQueue();
      sendResponse(res);
    })();
    return true;
  }

  if (msg.type === "ECHO_GET_CONFIG") {
    void getConfig().then((config) => sendResponse({ ok: true, config }));
    return true;
  }

  if (msg.type === "ECHO_SAVE_CONFIG") {
    void setConfig(msg.config || {}).then((config) => sendResponse({ ok: true, config }));
    return true;
  }

  if (msg.type === "ECHO_TEST_CONNECTION") {
    void testConnection().then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "ECHO_FLUSH_NOW") {
    void flushQueue().then((res) => sendResponse(res));
    return true;
  }

  if (msg.type === "ECHO_GET_STATUS") {
    void getStatus().then((status) => sendResponse({ ok: true, status }));
    return true;
  }
});
