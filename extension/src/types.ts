export interface IngestContact {
  jid?: string;
  phone?: string;
  full_name?: string;
  push_name?: string;
  about?: string;
}

export interface IngestChat {
  chat_key?: string;
  jid?: string;
  chat_type?: "dm" | "group" | "community" | "broadcast";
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
  message_uid?: string;
  sender_jid?: string;
  sender_phone?: string;
  sender_name?: string;
  body?: string;
  quoted_sender?: string;
  quoted_body?: string;
  media_type?: string;
  sent_at?: string;
  sent_precision?: string;
  is_from_me?: boolean;
  source?: string;
}

export interface IngestBatchPayload {
  source: string;
  surface: string;
  page_url: string;
  contacts: IngestContact[];
  chats: IngestChat[];
  messages: IngestMessage[];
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
  totalSentItems: number;
  lastFlushAt: string;
  lastError: string;
  lastStatusCode: number;
}
