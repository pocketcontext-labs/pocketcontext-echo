export interface IngestContact {
  jid?: string;
  phone?: string;
  full_name?: string;
  push_name?: string;
  about?: string;
  avatar_url?: string;
  avatar_data?: string;
}

export interface IngestChat {
  chat_key?: string;
  jid?: string;
  chat_type?: "dm" | "group" | "community" | "broadcast";
  is_archived?: boolean;
  list_order?: number;
  avatar_url?: string;
  avatar_data?: string;
  title?: string;
  participant_names?: string;
  description?: string;
  last_message_at?: string;
  last_message_preview?: string;
}

export interface IngestMessage {
  chat_key?: string;
  chat_jid?: string;
  chat_title?: string;
  chat_type?: "dm" | "group" | "community" | "broadcast";
  chat_is_archived?: boolean;
  message_uid?: string;
  sender_jid?: string;
  sender_phone?: string;
  sender_name?: string;
  body?: string;
  quoted_sender?: string;
  quoted_body?: string;
  media_type?: string;
  media_thumb_url?: string;
  media_thumb_data?: string;
  sent_at?: string;
  sent_precision?: string;
  is_from_me?: boolean;
  source?: string;
}

export interface IngestChatMember {
  chat_key?: string;
  chat_jid?: string;
  chat_title?: string;
  jid?: string;
  phone?: string;
  display_name?: string;
  push_name?: string;
  role?: string;
  about?: string;
  avatar_url?: string;
  avatar_data?: string;
  is_self?: boolean;
}

export interface IngestBatchPayload {
  source: string;
  surface: string;
  page_url: string;
  refresh_completed_id?: string;
  contacts: IngestContact[];
  chats: IngestChat[];
  messages: IngestMessage[];
  members?: IngestChatMember[];
}

export interface PendingRefreshHint {
  id: string;
  resource_type: string;
  title_hash: string;
  phone_hash?: string;
  chat_type: string;
  is_archived: boolean;
  wants_history: boolean;
  wants_info: boolean;
  wants_members: boolean;
  wants_media: boolean;
  requested_at: string;
  expires_at: string;
}

export interface PassiveDiagnostics {
  hasPaneSide: boolean;
  hasMain: boolean;
  hasRightDrawer: boolean;
  sidebarRowsFound: number;
  activeMessagesFound: number;
  contactsExtracted: number;
  chatsExtracted: number;
  messagesExtracted: number;
  activeChatIsGroup: boolean;
  mainHeaderHasTitle?: boolean;
  mainDataIdCount?: number;
  mainDataIdParsedCount?: number;
  mainDataIdSampleShape?: string;
  mainPrePlainTextCount?: number;
  mainMessageInOutCount?: number;
  mainSelectableTextCount?: number;
  mainCopyableTextCount?: number;
  inArchivedView?: boolean;
  hasArchivedButton?: boolean;
  scannedAt: string;
}

export interface ExtensionConfig {
  serverUrl: string;
  ingestToken: string;
  paused: boolean;
}

export interface ExtensionStatus {
  configured: boolean;
  paused: boolean;
  queuedBatches: number;
  queuedItems: number;
  capturedToday: number;
  upsertedToday: number;
  totalSentItems: number;
  lastFlushAt: string;
  lastError: string;
  lastStatusCode: number;
}

import type { TrackedChatEntry, TrackedChatsMap } from "./autopilot";

export type AutopilotScope = "all" | "archived" | "current";

export interface AutopilotStepRequest {
  visitedHashes: string[];
  trackedChats: TrackedChatsMap;
  skipUnchanged: boolean;
  downloadMedia: boolean;
  continueCurrentScroll?: boolean;
  resetToTop: boolean;
  scope: AutopilotScope;
  kinds: {
    chats: boolean;
    history: boolean;
    contacts: boolean;
    groups: boolean;
    archived: boolean;
  };
  skipUnread: boolean;
  settleMs: number;
  scrollSteps: number;
}

export interface AutopilotStepResult {
  ok: boolean;
  visitedTitleHash?: string;
  visitedLabel?: string;
  trackedSnapshot?: Omit<TrackedChatEntry, "syncedAt">;
  skippedUnchangedCount?: number;
  skippedUnchangedHashes?: string[];
  chatOpened?: boolean;
  chatType?: string;
  messagesExtracted?: number;
  mediaDownloaded?: number;
  olderHistoryClicks?: number;
  reachedChatStart?: boolean;
  scrollRounds?: number;
  drawerCaptured?: boolean;
  inArchivedView?: boolean;
  skippedUnread?: number;
  exhausted?: boolean;
  blockedReason?: string;
  canceled?: boolean;
  error?: string;
}
