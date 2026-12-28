import PocketBase, { LocalAuthStore } from "pocketbase";
import { retryReadFetch, type ExtensionSetupInfo } from "./kit";

const STORAGE_KEY = "pocketcontext.echo.reader.auth";
const LOCAL_EMAIL = "account@local.invalid";

export const pb = new PocketBase(
  typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8110",
  new LocalAuthStore(STORAGE_KEY),
);
pb.autoCancellation(false);

export type AuthMode = "password" | "email";

export interface AuthModeInfo {
  mode: AuthMode;
  identitySignIn: boolean;
}

export interface EchoContact {
  id: string;
  natural_key: string;
  jid: string;
  phone: string;
  full_name: string;
  push_name: string;
  about: string;
  avatar_data: string;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
  created: string;
  updated: string;
  whatsapp_url?: string;
  refresh_path?: string;
}

export interface EchoChat {
  id: string;
  natural_key: string;
  chat_key: string;
  jid: string;
  chat_type: "dm" | "group" | "community" | "broadcast" | string;
  is_archived: boolean;
  list_order: number;
  avatar_data: string;
  title: string;
  participant_names: string;
  description: string;
  last_message_at: string;
  last_message_preview: string;
  message_count: number;
  notes: string;
  first_seen_at: string;
  last_seen_at: string;
  created: string;
  updated: string;
  whatsapp_url?: string;
  refresh_path?: string;
}

export interface EchoMessage {
  id: string;
  natural_key: string;
  chat_id: string;
  chat_title: string;
  message_uid: string;
  sender_contact_id: string;
  sender_name: string;
  body: string;
  quoted_sender: string;
  quoted_body: string;
  media_type: string;
  media_thumb_data: string;
  sent_at: string;
  sent_precision: string;
  is_from_me: boolean;
  source: string;
  first_seen_at: string;
  last_seen_at: string;
  created: string;
  updated: string;
  refresh_path?: string;
}

export interface EchoChatMember {
  id: string;
  chat_id: string;
  contact_id: string;
  dm_chat_id: string;
  display_name: string;
  push_name: string;
  phone: string;
  jid: string;
  role: "admin" | "member" | string;
  about: string;
  notes: string;
  avatar_data: string;
  is_self: boolean;
  messages_in_chat: number;
  last_message_in_chat_at: string;
  source: string;
  last_seen_at: string;
  whatsapp_url?: string;
  refresh_path?: string;
}

export interface RefreshQueueResponse {
  ok: boolean;
  whatsapp_url: string;
  pending_count: number;
  job: {
    id: string;
    resource_type: string;
    title_hash: string;
  };
}

export interface ChatMembersResponse {
  chat: EchoChat;
  members: EchoChatMember[];
  total_members: number;
  filtered_members: number;
  admin_count: number;
  active_speakers_count: number;
  dm_linked_count: number;
  drawer_enriched_count: number;
}

export interface EchoIngestRun {
  id: string;
  source: string;
  surface: string;
  items_received: number;
  items_upserted: number;
  items_skipped: number;
  page_url: string;
  created: string;
}

export interface EchoTokenMeta {
  id: string;
  label: string;
  token_prefix: string;
  last_used_at: string;
  revoked_at: string;
  created: string;
  active: boolean;
}

export interface StatsOverview {
  contacts: number;
  chats: number;
  dm_chats: number;
  group_chats: number;
  archived_chats: number;
  messages: number;
  ingest_runs: number;
  active_tokens: number;
  recent_runs: EchoIngestRun[];
}

export interface SearchHit {
  id: string;
  score?: number;
  snippet?: string;
  excerpt?: string;
}

export interface SearchResponse {
  index: string;
  hits: SearchHit[];
  truncated: boolean;
  generation?: string;
}

export interface GlobalSearchHit {
  type: "message" | "chat" | "contact" | string;
  id: string;
  title: string;
  subtitle?: string;
  snippet: string;
  timestamp: string;
  score: number;
  matched_fields: string[];
  echo_href: string;
  refresh_path?: string;
  avatar_data?: string;
  chat_id?: string;
  chat_title?: string;
  chat_type?: string;
  sender_name?: string;
  sender_contact_id?: string;
  media_type?: string;
  has_media: boolean;
  is_from_me: boolean;
  has_note: boolean;
  is_archived: boolean;
  message_count: number;
}

export interface GlobalSearchFacetBucket {
  value: string;
  label: string;
  count: number;
}

export interface GlobalSearchAttributeFacets {
  with_notes: number;
  with_media: number;
  from_me: number;
  archived: number;
}

export interface GlobalSearchFacets {
  types: GlobalSearchFacetBucket[];
  dates: GlobalSearchFacetBucket[];
  attributes: GlobalSearchAttributeFacets;
}

export interface GlobalSearchResponse {
  query: string;
  took_ms: number;
  total: number;
  has_more: boolean;
  highlight_terms: string[];
  hits: GlobalSearchHit[];
  facets: GlobalSearchFacets;
}

export interface ImportChatResponse {
  ok: boolean;
  chat_title: string;
  chat_type: string;
  parsed_messages: number;
  system_skipped: number;
  participant_names: string[];
  ingest: {
    ok: boolean;
    run_id: string;
    items_received: number;
    items_upserted: number;
    items_skipped: number;
    contacts_upserted: number;
    chats_upserted: number;
    messages_upserted: number;
  };
}

export interface WorkspaceInfo {
  app: string;
  display_name: string;
  version: string;
  commit?: string;
  stats?: StatsOverview;
  read_ops?: string[];
  write_ops?: string[];
  extension?: ExtensionSetupInfo;
  portable_backup?: {
    format: string;
    backup_path: string;
    restore_path: string;
    max_bytes: number;
  };
}

export interface PortableRestoreResult {
  ok: boolean;
  app: string;
  version?: string;
  format: string;
  created_at?: string;
  total_rows: number;
  tables: Record<string, number>;
}

export function errorMessage(err: unknown): string {
  if (!err) return "Something went wrong.";
  if (typeof err === "string") return err;
  if (typeof err === "object") {
    const anyErr = err as { response?: { message?: string }; message?: string };
    if (anyErr.response?.message) return anyErr.response.message;
    if (anyErr.message) return anyErr.message;
  }
  return "Request failed.";
}

async function authedJSON<T>(
  path: string,
  body?: unknown,
  method = "POST",
  opts: { retry?: boolean; keepalive?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (pb.authStore.token) {
    headers["Authorization"] = pb.authStore.token;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.retry) {
    headers["X-PC-Idempotent-Read"] = "1";
  }

  const resp = await retryReadFetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
    keepalive: opts.keepalive,
    maxAttempts: opts.retry ? 3 : 1,
    baseDelayMs: 350,
  });

  const text = await resp.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { message: text };
  }
  if (!resp.ok) {
    if (resp.status === 401) {
      pb.authStore.clear();
    }
    const msg =
      (parsed &&
      typeof parsed === "object" &&
      "message" in parsed &&
      typeof (parsed as { message: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : "") || `HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return parsed as T;
}

export const api = {
  isSignedIn(): boolean {
    return pb.authStore.isValid;
  },

  onAuthChange(cb: () => void): () => void {
    return pb.authStore.onChange(() => cb());
  },

  signOut(): void {
    pb.authStore.clear();
  },

  async refreshAuth(): Promise<boolean> {
    if (!pb.authStore.token) return false;
    try {
      await pb.collection("users").authRefresh();
      return pb.authStore.isValid;
    } catch {
      pb.authStore.clear();
      return false;
    }
  },

  async loginMode(): Promise<AuthModeInfo> {
    const resp = await retryReadFetch("/api/bundle/auth-mode", { credentials: "same-origin" });
    if (!resp.ok) return { mode: "password", identitySignIn: false };
    const data = (await resp.json()) as { mode?: string; identitySignIn?: boolean; identity_sign_in?: boolean };
    return {
      mode: data.mode === "email" ? "email" : "password",
      identitySignIn: Boolean(data.identitySignIn ?? data.identity_sign_in),
    };
  },

  async loginPassword(password: string): Promise<void> {
    await pb.collection("users").authWithPassword(LOCAL_EMAIL, password);
  },

  async loginCode(code: string): Promise<void> {
    const data = await authedJSON<{ token: string; record: Record<string, unknown> }>("/api/bundle/redeem", {
      code: code.trim(),
    });
    pb.authStore.save(data.token, data.record as never);
  },

  async loginWithDrop(code: string, state: string): Promise<void> {
    const data = await authedJSON<{ token: string; record: Record<string, unknown> }>("/api/drop/sign-in", {
      code,
      state,
    });
    pb.authStore.save(data.token, data.record as never);
  },

  async requestEmailLogin(email: string): Promise<string> {
    const res = await pb.collection("users").requestOTP(email.trim());
    return res.otpId;
  },

  async loginEmailCode(otpId: string, code: string): Promise<void> {
    await pb.collection("users").authWithOTP(otpId, code.trim());
  },

  async loginEmailLink(otpId: string, token: string): Promise<void> {
    await pb.collection("users").authWithOTP(otpId, token.trim());
  },

  read<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return authedJSON<T>("/api/echo/read", { op, input }, "POST", { retry: true });
  },

  write<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    return authedJSON<T>("/api/echo/write", { op, input });
  },

  queueRefresh(resourceType: string, resourceId: string): Promise<RefreshQueueResponse> {
    return authedJSON<RefreshQueueResponse>(
      "/api/echo/write",
      { op: "refresh.queue", input: { resource_type: resourceType, resource_id: resourceId } },
      "POST",
      { retry: true, keepalive: true },
    );
  },

  search(index: "messages" | "chats" | "contacts", query: string, limit = 20): Promise<SearchResponse> {
    return authedJSON<SearchResponse>("/api/context/search", { index, query, limit }, "POST", { retry: true });
  },

  async importChatFile(file: File, chatTitle: string, myName: string): Promise<ImportChatResponse> {
    const form = new FormData();
    form.append("file", file);
    if (chatTitle.trim()) form.append("chat_title", chatTitle.trim());
    if (myName.trim()) form.append("my_name", myName.trim());
    const headers: Record<string, string> = {};
    if (pb.authStore.token) headers["Authorization"] = pb.authStore.token;
    const resp = await fetch("/api/echo/import-chat", {
      method: "POST",
      headers,
      body: form,
      credentials: "same-origin",
    });
    const data = (await resp.json()) as ImportChatResponse & { message?: string };
    if (!resp.ok) {
      throw new Error(data.message || `Import failed (HTTP ${resp.status})`);
    }
    return data;
  },

  async downloadPortableBackup(): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) headers["Authorization"] = pb.authStore.token;
    const resp = await fetch("/api/echo/portable-backup", { headers, credentials: "same-origin" });
    if (!resp.ok) {
      throw new Error(`Backup download failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pocketcontext-echo-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async downloadExtensionZip(filename?: string): Promise<void> {
    const headers: Record<string, string> = {};
    if (pb.authStore.token) headers["Authorization"] = pb.authStore.token;
    const resp = await fetch("/api/echo/extension.zip", { headers, credentials: "same-origin" });
    if (!resp.ok) {
      if (resp.status === 401) {
        pb.authStore.clear();
      }
      throw new Error(`Extension download failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || "pocketcontext-echo-extension.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async restorePortableBackup(file: File): Promise<PortableRestoreResult> {
    const form = new FormData();
    form.append("file", file);
    const headers: Record<string, string> = {};
    if (pb.authStore.token) headers["Authorization"] = pb.authStore.token;
    const resp = await fetch("/api/echo/portable-restore", {
      method: "POST",
      headers,
      body: form,
      credentials: "same-origin",
    });
    const text = await resp.text();
    let parsed: (PortableRestoreResult & { message?: string }) | null = null;
    try {
      parsed = text ? (JSON.parse(text) as PortableRestoreResult & { message?: string }) : null;
    } catch {
      parsed = null;
    }
    if (!resp.ok) {
      if (resp.status === 401) {
        pb.authStore.clear();
      }
      throw new Error(parsed?.message || text || `Restore failed (HTTP ${resp.status})`);
    }
    if (!parsed) {
      throw new Error("Empty response from portable restore.");
    }
    return parsed;
  },
};
