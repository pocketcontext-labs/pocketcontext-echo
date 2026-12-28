export type HelpTopic =
  | "overview"
  | "search"
  | "ingest_runs"
  | "chats"
  | "archived_chats"
  | "whatsapp_refresh"
  | "group_members"
  | "contacts"
  | "messages"
  | "export"
  | "connect"
  | "autopilot"
  | "mcp"
  | "ingest_tokens"
  | "backup";

export interface HelpEntry {
  name: string;
  question: string;
  what: string;
  action: string;
  section: "workspace" | "whatsapp" | "setup";
  href?: string;
  hrefLabel?: string;
}

export const helpContent: Record<HelpTopic, HelpEntry> = {
  overview: {
    name: "Overview",
    question: "What is Overview?",
    what: "Your personal WhatsApp archive at a glance: total saved messages, chats (direct, groups, and archived), contacts, instant search, and recent sync batches.",
    action: "Click any summary card to jump straight to that section, or type a word or name in the search box below to find any past conversation.",
    section: "workspace",
    href: "#/",
    hrefLabel: "Open Overview",
  },
  search: {
    name: "Global Faceted Search (⌘K)",
    question: "How does Global Search work?",
    what: "Searches across every WhatsApp message, chat, contact, phone number, media item, and private note with live facets, date windows, and highlighted snippets. Press ⌘K (or Ctrl+K) from anywhere in Echo to open it.",
    action: "Combine plain keywords with operators like \"exact phrase\", -exclude, from:, chat:, type:message, has:note, has:media, is:mine, or is:archived, filter by timeframe or attributes on the left, and click any result to jump straight to that exact message, chat, or contact.",
    section: "workspace",
    href: "#/search",
    hrefLabel: "Open Global Search",
  },
  ingest_runs: {
    name: "Recent Capture Batches",
    question: "What are Capture Batches?",
    what: "A live activity log showing every batch of chats, messages, or contacts sent by your Chrome extension or imported from a .txt file.",
    action: "Check this table if you want to confirm syncing is working. If nothing new appears, click the Echo icon in Chrome on WhatsApp Web and click Sync now.",
    section: "workspace",
    href: "#/",
    hrefLabel: "View activity",
  },
  chats: {
    name: "Chats",
    question: "How do Chats work in Echo?",
    what: "A clean mirror of your WhatsApp conversations in the exact same order as WhatsApp Web, complete with avatars, photo previews, call records, and a neutral counter of how many messages are saved locally.",
    action: "Switch between All, Direct, Groups, and Archived on the left, click any chat to read from the newest message, click Add note for private searchable notes, or click WhatsApp to verify and refresh live.",
    section: "whatsapp",
    href: "#/chats",
    hrefLabel: "Open Chats",
  },
  archived_chats: {
    name: "Archived Chats",
    question: "How are Archived chats synced?",
    what: "Echo keeps your Archived WhatsApp chats in their own Archived tab so they never clutter your main inbox, while remaining 100% searchable.",
    action: "To fill in older archived conversations, open the Echo Chrome extension popup on WhatsApp Web and click Archived in Autopilot.",
    section: "whatsapp",
    href: "#/chats?filter=archived",
    hrefLabel: "Open Archived",
  },
  whatsapp_refresh: {
    name: "Open in WhatsApp (Auto-Refresh)",
    question: "What happens when I click a WhatsApp link?",
    what: "Every chat, group, contact, and message in Echo has a WhatsApp link. Clicking it tells Echo to queue a priority refresh job, then opens that exact conversation in WhatsApp Web.",
    action: "Whenever something looks older or incomplete, click WhatsApp: as soon as WhatsApp Web loads, your Chrome extension automatically pulls fresh messages, photo previews, and chat info into Echo.",
    section: "whatsapp",
    href: "#/chats",
    hrefLabel: "Try from Chats",
  },
  group_members: {
    name: "Group Members Directory",
    question: "How does the Group Members directory work?",
    what: "Shows everyone in a WhatsApp group with their photo, display name, ~handle, phone number, bio, Admin badge, how many messages they sent in the group, and links to your 1:1 chat with them.",
    action: "Use the filter tabs (All, Admins, Spoke, With DM) or search box to find someone fast. Click Open in WhatsApp to automatically refresh the group's member list and avatars.",
    section: "whatsapp",
    href: "#/chats?filter=group",
    hrefLabel: "Browse Groups",
  },
  contacts: {
    name: "Contacts & Private Notes",
    question: "How are Contacts organized?",
    what: "Every person seen in your direct chats or groups is merged into one contact card with their avatar, phone number, bio, recent messages across all chats, and your private notes.",
    action: "Click any contact card to read their recent messages, jump straight to a message in context, add a private note (searchable by you and AI assistants), or open them on WhatsApp.",
    section: "workspace",
    href: "#/contacts",
    hrefLabel: "Open Contacts",
  },
  messages: {
    name: "Messages Stream",
    question: "What is the Messages view?",
    what: "One chronological timeline of every captured message across all your direct chats and groups, showing quoted replies, media types, and senders.",
    action: "Filter by keyword or sender, click the chat badge or timestamp to jump straight to that exact message highlighted inside its conversation, or click WhatsApp to refresh it live.",
    section: "workspace",
    href: "#/messages",
    hrefLabel: "Open Messages",
  },
  export: {
    name: "Official WhatsApp .txt Export",
    question: "When should I upload a .txt Chat Export?",
    what: "WhatsApp Web only loads recent history until you scroll back. Uploading an official .txt export from your phone brings in years of older messages in seconds without creating duplicates.",
    action: "Export any chat (Without Media) from WhatsApp on iPhone or Android, select the .txt file here, and Echo merges it cleanly with your existing chat history.",
    section: "setup",
    href: "#/export",
    hrefLabel: "Open Chat Export",
  },
  connect: {
    name: "Chrome & MCP Setup",
    question: "How do I connect Chrome and AI assistants?",
    what: "Your setup hub for connecting the Echo Chrome extension (to capture WhatsApp Web) and connecting AI assistants like Claude, ChatGPT, or Cursor to search your archive safely.",
    action: "Generate an Ingest Token below and paste both the Server URL and token into the Chrome extension popup, or copy the MCP URL into your favorite AI assistant.",
    section: "setup",
    href: "#/connect",
    hrefLabel: "Open Chrome & MCP",
  },
  autopilot: {
    name: "Chrome Extension & Autopilot",
    question: "How does the Chrome extension capture WhatsApp?",
    what: "By default the extension is 100% passive: it simply saves whatever chats and messages you view while using WhatsApp Web normally, and never sends or edits messages.",
    action: "When you want to catch up quickly, open the extension popup and use read-only Autopilot: pick Chats, Archived, or This chat. It skips unchanged chats, loads older history and photo previews, avoids unread chats, and stops whenever you click Stop.",
    section: "whatsapp",
    href: "#/connect",
    hrefLabel: "Extension setup",
  },
  mcp: {
    name: "AI Assistants (Remote MCP)",
    question: "What can AI assistants do with Echo?",
    what: "Lets AI tools like Claude, ChatGPT, Cursor, or Antigravity search your WhatsApp history, look up contacts and group members, add private notes, or queue a live WhatsApp refresh—only after you approve access.",
    action: "Copy the Remote MCP URL from Chrome & MCP, paste it into your AI app's MCP settings, and sign in once with your Echo account.",
    section: "setup",
    href: "#/connect",
    hrefLabel: "Copy MCP URL",
  },
  ingest_tokens: {
    name: "Write-Only Ingest Tokens",
    question: "Why are Chrome extension tokens write-only?",
    what: "An ingest token (echo_ing_...) can only send new WhatsApp captures into Echo and check for pending refresh jobs. It can never read your messages, run queries, or appear in backups.",
    action: "Create one token per computer or Chrome profile, paste it into the extension once, and click Revoke immediately if you ever stop using that device.",
    section: "setup",
    href: "#/connect",
    hrefLabel: "Manage tokens",
  },
  backup: {
    name: "Portable Backup (ZIP)",
    question: "How do I back up my Echo archive?",
    what: "Downloads a clean, self-contained ZIP backup of all your captured chats, messages, contacts, group members, and private notes—automatically excluding passwords and tokens.",
    action: "Click Backup in the bottom-left corner anytime to save a copy to your computer.",
    section: "setup",
  },
};

export function guideHash(topic?: HelpTopic): string {
  if (!topic) return "#/guide";
  return `#/guide?topic=${encodeURIComponent(topic)}`;
}

export function guideTopicFromHash(hash: string): HelpTopic | null {
  const qIdx = hash.indexOf("?");
  if (qIdx === -1) return null;
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const raw = params.get("topic") || "";
  return raw in helpContent ? (raw as HelpTopic) : null;
}
