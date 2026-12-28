import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronUp,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Info,
  LogOut,
  Menu,
  MessageSquare,
  MessagesSquare,
  Moon,
  PanelLeft,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Shield,
  StickyNote,
  Sun,
  Trash2,
  Upload,
  Users,
  Video,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type ChatMembersResponse,
  type EchoChat,
  type EchoContact,
  type EchoMessage,
  type EchoTokenMeta,
  type GlobalSearchHit,
  type GlobalSearchResponse,
  type ImportChatResponse,
  type StatsOverview,
} from "./api";
import BackupRestoreModal from "./BackupRestoreModal";
import Brand from "./Brand";
import GlobalSearchView, { HighlightedText } from "./GlobalSearchView";
import Help from "./Help";
import { helpContent, guideTopicFromHash, type HelpTopic } from "./helpContent";
import { showAllHelp } from "./helpPrefs";
import { helpIds, PageExplainer } from "./HideHelp";
import { dataUriToBlobUrl, registerGlobalSearchShortcut } from "./kit";
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import { useColorScheme } from "./theme";

type TabId = "overview" | "search" | "chats" | "contacts" | "messages" | "export" | "connect" | "guide" | "open-wa";
type ChatFilterType = "all" | "dm" | "group" | "archived";
type MemberRoleFilter = "all" | "admin" | "active" | "dm";
type QuickSearchType = "" | "message" | "chat" | "contact";

interface AppRoute {
  tab: TabId;
  rawHash: string;
  chatId: string;
  chatSubView: "thread" | "members";
  chatFilter: ChatFilterType;
  chatQuery: string;
  memberRole: MemberRoleFilter;
  memberQuery: string;
  messageId: string;
  contactId: string;
  contactQuery: string;
  messageQuery: string;
  searchType: QuickSearchType;
  searchQuery: string;
  openWaType: string;
  openWaId: string;
  guideTopic: HelpTopic | null;
}

function parseRouteFromHash(hash: string): AppRoute {
  const raw = (hash || "").replace(/^#\/?/, "");
  const qIdx = raw.indexOf("?");
  const pathPart = (qIdx >= 0 ? raw.slice(0, qIdx) : raw).replace(/^\/+|\/+$/g, "");
  const params = new URLSearchParams(qIdx >= 0 ? raw.slice(qIdx + 1) : "");
  const segments = pathPart ? pathPart.split("/").filter(Boolean) : [];
  const head = (segments[0] || "").toLowerCase();
  const safeDecode = (s: string | undefined) => {
    if (!s) return "";
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };

  const base: AppRoute = {
    tab: "overview",
    rawHash: hash || "#/",
    chatId: "",
    chatSubView: "thread",
    chatFilter: "all",
    chatQuery: "",
    memberRole: "all",
    memberQuery: "",
    messageId: "",
    contactId: "",
    contactQuery: "",
    messageQuery: "",
    searchType: "",
    searchQuery: "",
    openWaType: "",
    openWaId: "",
    guideTopic: null,
  };

  if (head === "open-wa") {
    base.tab = "open-wa";
    base.openWaType = safeDecode(segments[1]).toLowerCase();
    base.openWaId = safeDecode(segments[2]);
    return base;
  }
  if (head === "search") {
    base.tab = "search";
    return base;
  }
  if (head === "guide") {
    base.tab = "guide";
    base.guideTopic = guideTopicFromHash(hash);
    return base;
  }

  if (head === "chats") {
    base.tab = "chats";
    base.chatId = safeDecode(segments[1]);
    if (base.chatId && (segments[2] || "").toLowerCase() === "members") {
      const r = (params.get("role") || "").toLowerCase();
      base.chatSubView = "members";
      base.memberRole = r === "admin" || r === "active" || r === "dm" ? r : "all";
      base.memberQuery = params.get("q") || "";
      return base;
    }
    const f = (params.get("filter") || "").toLowerCase();
    base.chatFilter = f === "dm" || f === "group" || f === "archived" ? f : "all";
    base.chatQuery = params.get("q") || "";
    base.messageId = params.get("msg") || "";
    return base;
  }
  if (head === "contacts") {
    base.tab = "contacts";
    base.contactId = safeDecode(segments[1]);
    base.contactQuery = params.get("q") || "";
    return base;
  }
  if (head === "messages") {
    base.tab = "messages";
    base.messageId = safeDecode(segments[1]);
    base.messageQuery = params.get("q") || "";
    return base;
  }
  if (head === "export") {
    base.tab = "export";
    return base;
  }
  if (head === "connect") {
    base.tab = "connect";
    return base;
  }
  const rawType = (params.get("type") || params.get("index") || "").toLowerCase();
  base.tab = "overview";
  if (rawType === "message" || rawType === "messages") base.searchType = "message";
  else if (rawType === "chat" || rawType === "chats") base.searchType = "chat";
  else if (rawType === "contact" || rawType === "contacts") base.searchType = "contact";
  else base.searchType = "";
  base.searchQuery = params.get("q") || "";
  return base;
}

function buildOverviewHref(searchType: QuickSearchType = "", searchQuery = ""): string {
  const params = new URLSearchParams();
  if (searchQuery.trim()) {
    params.set("q", searchQuery.trim());
  }
  if (searchType) {
    params.set("type", searchType);
  }
  const qs = params.toString();
  return qs ? `#/?${qs}` : "#/";
}

function buildSearchHref(query = "", type: QuickSearchType = ""): string {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (type) params.set("type", type);
  const qs = params.toString();
  return qs ? `#/search?${qs}` : "#/search";
}

function buildChatHref(
  chatId = "",
  filter: ChatFilterType = "all",
  query = "",
  msgId = "",
): string {
  const base = chatId ? `#/chats/${encodeURIComponent(chatId)}` : "#/chats";
  const params = new URLSearchParams();
  if (filter && filter !== "all") params.set("filter", filter);
  if (query.trim()) params.set("q", query.trim());
  if (msgId) params.set("msg", msgId);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function buildChatMembersHref(
  chatId: string,
  role: MemberRoleFilter = "all",
  query = "",
): string {
  const base = `#/chats/${encodeURIComponent(chatId)}/members`;
  const params = new URLSearchParams();
  if (role && role !== "all") params.set("role", role);
  if (query.trim()) params.set("q", query.trim());
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function buildContactsHref(contactId = "", query = ""): string {
  const base = contactId ? `#/contacts/${encodeURIComponent(contactId)}` : "#/contacts";
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function buildMessagesHref(messageId = "", query = ""): string {
  const base = messageId ? `#/messages/${encodeURIComponent(messageId)}` : "#/messages";
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function buildTabHref(tab: TabId): string {
  if (tab === "overview") return "#/";
  return `#/${tab}`;
}

function buildOpenWaHref(
  resourceType: "chat" | "members" | "contact" | "message",
  resourceId: string,
): string {
  return `#/open-wa/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}`;
}

function formatDateTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays === 0) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (diffDays === 1) {
    return "Yesterday";
  }
  if (diffDays > 1 && diffDays < 7) {
    return d.toLocaleDateString("en-US", { weekday: "long" });
  }
  return d.toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "numeric" });
}

const AVATAR_PALETTES = [
  { bg: "#dbeafe", fg: "#1e3a8a" }, // soft blue (like CK)
  { bg: "#ede0d4", fg: "#5c4033" }, // warm tan (like MB)
  { bg: "#dcfce7", fg: "#166534" }, // soft green
  { bg: "#fce7f3", fg: "#9d174d" }, // soft rose
  { bg: "#fef3c7", fg: "#92400e" }, // soft amber
  { bg: "#e0e7ff", fg: "#3730a3" }, // soft indigo
  { bg: "#f3e8ff", fg: "#6b21a8" }, // soft purple
  { bg: "#ccfbf1", fg: "#115e59" }, // soft teal
];

function avatarInitials(name: string): string {
  const clean = (name || "").trim();
  if (!clean) return "?";
  if (/^\+?\d[\d\s\-()]+$/.test(clean)) {
    const digits = clean.replace(/\D/g, "");
    return digits.slice(-2) || "#";
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function avatarPaletteFor(name: string): { bg: string; fg: string } {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length];
}

function formatBubbleClock(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

function messageDayKey(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDateDividerLabel(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startTarget) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays > 1 && diffDays < 7) {
    return d.toLocaleDateString("en-US", { weekday: "long" });
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function isEmojiOnlyText(text: string): boolean {
  const s = text.trim();
  if (!s || s.length > 16) return false;
  // Matches 1-3 pictographic emoji clusters without letters or digits.
  return !/[A-Za-z0-9]/.test(s) && /\p{Extended_Pictographic}/u.test(s);
}

function renderLinkifiedText(text: string) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((part, idx) => {
    if (/^https?:\/\//.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--pc-accent)] underline break-all"
        >
          {part}
        </a>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function MessageMediaThumb({
  src,
  alt,
  onLoaded,
  onZoom,
}: {
  src?: string;
  alt?: string;
  onLoaded?: () => void;
  onZoom?: (blobUrl: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(src), [src]);
  useEffect(() => {
    setFailed(false);
  }, [blobUrl]);
  if (!blobUrl || failed) return null;
  const imgEl = (
    <img
      src={blobUrl}
      alt={alt || "Photo"}
      decoding="async"
      onLoad={onLoaded}
      onError={() => setFailed(true)}
      className="rounded-lg max-w-[260px] max-h-[300px] w-auto h-auto object-cover border border-[var(--pc-border)] block"
    />
  );
  if (!onZoom) return imgEl;
  return (
    <button
      type="button"
      onClick={() => onZoom(blobUrl)}
      title="Click to enlarge"
      aria-label={`Enlarge ${alt || "photo"}`}
      className="block p-0 m-0 border-0 bg-transparent cursor-zoom-in rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--pc-accent)]"
    >
      {imgEl}
    </button>
  );
}

const SENDER_NAME_COLORS = [
  "#0f766e", // teal
  "#1d4ed8", // blue
  "#7c3aed", // violet
  "#be123c", // rose
  "#b45309", // amber
  "#15803d", // green
  "#0369a1", // sky
  "#a21caf", // fuchsia
];

function senderColorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return SENDER_NAME_COLORS[hash % SENDER_NAME_COLORS.length];
}

function formatChatTypeLabel(chatType: string): string {
  switch ((chatType || "").toLowerCase()) {
    case "dm":
      return "Direct";
    case "group":
      return "Group";
    case "community":
      return "Community";
    case "broadcast":
      return "Broadcast";
    default:
      return chatType || "Direct";
  }
}

function parseParticipantList(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && p !== "~" && p !== "…");
}

function ChatAvatar({
  name,
  src,
  size = 44,
}: {
  name: string;
  src?: string;
  size?: number;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(src), [src]);
  useEffect(() => {
    setImgFailed(false);
  }, [blobUrl]);

  const palette = avatarPaletteFor(name || "?");
  const style = { width: size, height: size };
  if (blobUrl && !imgFailed) {
    return (
      <img
        src={blobUrl}
        alt=""
        loading="lazy"
        onError={() => setImgFailed(true)}
        style={style}
        className="rounded-full object-cover shrink-0 border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{
        ...style,
        backgroundColor: palette.bg,
        color: palette.fg,
        fontSize: Math.max(11, Math.round(size * 0.34)),
      }}
      className="rounded-full shrink-0 inline-flex items-center justify-center font-semibold tracking-tight select-none"
    >
      {avatarInitials(name)}
    </span>
  );
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="pc-btn pc-btn--secondary pc-btn--sm"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        });
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? "Copied" : label}
    </button>
  );
}

export default function App() {
  const [scheme, setScheme] = useColorScheme();
  const [signedIn, setSignedIn] = useState(() => api.isSignedIn());
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== "undefined" ? parseRouteFromHash(window.location.hash) : parseRouteFromHash(""),
  );
  const tab = route.tab;
  const chatFilterType = route.chatFilter;
  const highlightedMessageId = route.tab === "chats" ? route.messageId : "";
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [restoreSeq, setRestoreSeq] = useState(0);
  const [bannerError, setBannerError] = useState("");

  // Overview state (Quick Global Search)
  const [stats, setStats] = useState<StatsOverview | null>(null);
  const [searchType, setSearchType] = useState<QuickSearchType>(() => route.searchType);
  const [searchQuery, setSearchQuery] = useState(() => route.searchQuery);
  const [quickSearchRes, setQuickSearchRes] = useState<GlobalSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  // Chats state
  const [chats, setChats] = useState<EchoChat[]>([]);
  const [chatQuery, setChatQuery] = useState(() => route.chatQuery);
  const [selectedChat, setSelectedChat] = useState<EchoChat | null>(null);
  const [selectedChatContactId, setSelectedChatContactId] = useState<string>("");
  const [selectedChatMemberCount, setSelectedChatMemberCount] = useState<number>(0);
  const [chatMessages, setChatMessages] = useState<EchoMessage[]>([]);
  const [chatHasMore, setChatHasMore] = useState(false);
  const [chatNextOffset, setChatNextOffset] = useState(0);
  const [loadingChat, setLoadingChat] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [chatScrolledUp, setChatScrolledUp] = useState(false);
  const [chatScrollGen, setChatScrollGen] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [chatMembersData, setChatMembersData] = useState<ChatMembersResponse | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [memberQuery, setMemberQuery] = useState(() => route.memberQuery);
  const [showChatInfo, setShowChatInfo] = useState(false);
  const [editingChatNote, setEditingChatNote] = useState(false);
  const [chatNoteDraft, setChatNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const threadContentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const lastThreadScrollTopRef = useRef<number>(0);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledChatIdRef = useRef<string>("");
  const chatDetailSeqRef = useRef<number>(0);
  const lastAutoRefreshRef = useRef<number>(0);

  // Contacts state
  const [contacts, setContacts] = useState<EchoContact[]>([]);
  const [contactQuery, setContactQuery] = useState(() => route.contactQuery);
  const [contactDetail, setContactDetail] = useState<{
    contact: EchoContact;
    messages: EchoMessage[];
    total_messages: number;
    dm_chat_id?: string;
  } | null>(null);
  const [contactNoteDraft, setContactNoteDraft] = useState("");

  // Messages state
  const [messages, setMessages] = useState<EchoMessage[]>([]);
  const [messageQuery, setMessageQuery] = useState(() => route.messageQuery);

  // Export state
  const [exportFile, setExportFile] = useState<File | null>(null);
  const [exportTitle, setExportTitle] = useState("");
  const [exportMyName, setExportMyName] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportChatResponse | null>(null);

  // Chrome & MCP state
  const [tokens, setTokens] = useState<EchoTokenMeta[]>([]);
  const [newTokenLabel, setNewTokenLabel] = useState("");
  const [mintedToken, setMintedToken] = useState<{ label: string; value: string } | null>(null);
  const [redirectExceptionsText, setRedirectExceptionsText] = useState("");
  const [savedRedirects, setSavedRedirects] = useState(false);

  // Open-in-WhatsApp trigger route (#/open-wa/<type>/<id>) state
  const [openWaState, setOpenWaState] = useState<{
    status: "queueing" | "redirecting" | "error";
    url?: string;
    error?: string;
  }>({ status: "queueing" });
  const [helpResetNotice, setHelpResetNotice] = useState(false);

  const selectedChatId = route.tab === "chats" ? route.chatId || chats[0]?.id || "" : "";

  const navigateHash = useCallback((nextHash: string) => {
    setMobileMenu(false);
    setBannerError("");
    if (typeof window !== "undefined") {
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      setRoute(parseRouteFromHash(nextHash));
    }
  }, []);

  const replaceHash = useCallback((nextHash: string) => {
    if (typeof window !== "undefined") {
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", nextHash);
      }
      setRoute(parseRouteFromHash(nextHash));
    }
  }, []);

  useEffect(() => {
    const unsub = api.onAuthChange(() => setSignedIn(api.isSignedIn()));
    void api.refreshAuth().finally(() => {
      setSignedIn(api.isSignedIn());
      setCheckingAuth(false);
    });
    return unsub;
  }, []);

  // Redirect back to OAuth authorize flow if user signed in via /#/signin?next=...
  useEffect(() => {
    if (!signedIn || typeof window === "undefined") return;
    if (isSigninHash(window.location.hash)) {
      const target = oauthTargetFromHash(window.location.hash);
      if (target) {
        window.location.assign(target);
      } else {
        replaceHash("#/");
      }
    }
  }, [signedIn, replaceHash]);

  // Listen to browser Back/Forward & manual hash changes.
  useEffect(() => {
    const syncFromLocation = () => {
      if (isSigninHash(window.location.hash)) return;
      const next = parseRouteFromHash(window.location.hash);
      setRoute(next);
      setMobileMenu(false);
      setBannerError("");
    };
    window.addEventListener("hashchange", syncFromLocation);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      window.removeEventListener("hashchange", syncFromLocation);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, []);

  // Global Cmd+K / Ctrl+K shortcut to jump to Global Search.
  useEffect(() => {
    if (!signedIn) return;
    return registerGlobalSearchShortcut(() => {
      if (tab !== "search") {
        navigateHash("#/search");
      }
      setSearchFocusSeq((n) => n + 1);
    });
  }, [signedIn, tab, navigateHash]);

  // Close image lightbox on Escape.
  useEffect(() => {
    if (!lightboxUrl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxUrl("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxUrl]);

  // Keep input boxes synced when navigating via Back/Forward.
  useEffect(() => {
    if (route.tab === "overview") {
      setSearchType(route.searchType);
      setSearchQuery(route.searchQuery);
    } else if (route.tab === "chats") {
      if (route.chatSubView === "members") {
        setMemberQuery(route.memberQuery);
      } else {
        setChatQuery(route.chatQuery);
      }
    } else if (route.tab === "contacts") {
      setContactQuery(route.contactQuery);
    } else if (route.tab === "messages") {
      setMessageQuery(route.messageQuery);
    }
  }, [route]);

  const loadOverview = useCallback(async () => {
    const data = await api.read<StatsOverview>("stats.overview");
    setStats(data);
  }, []);

  const loadChats = useCallback(async () => {
    const data = await api.read<{ chats: EchoChat[] }>("chat.list", {
      query: chatQuery,
      chat_type: chatFilterType === "all" ? "" : chatFilterType,
      archived: chatFilterType === "archived" ? "only" : chatQuery.trim() ? "all" : "active",
      limit: 120,
    });
    setBannerError("");
    setChats(data.chats || []);
  }, [chatQuery, chatFilterType]);

  const loadChatDetail = useCallback(
    async (id: string, explicitRouteChatId: string, curFilter: ChatFilterType, msgId: string) => {
      const seq = ++chatDetailSeqRef.current;
      if (!id) {
        setSelectedChat(null);
        setSelectedChatContactId("");
        setSelectedChatMemberCount(0);
        setChatMessages([]);
        setChatHasMore(false);
        setChatNextOffset(0);
        setChatScrolledUp(false);
        return;
      }
      setLoadingChat(true);
      try {
        const pageSize = 120;
        const data = await api.read<{
          chat: EchoChat;
          messages: EchoMessage[];
          total_messages?: number;
          has_more?: boolean;
          next_offset?: number;
          contact_id?: string;
          member_count?: number;
        }>("chat.get", {
          id,
          limit: pageSize,
          offset: 0,
        });
        if (chatDetailSeqRef.current !== seq) return;
        let combinedMsgs = data.messages || [];
        let hasMore = Boolean(
          data.has_more ?? (typeof data.total_messages === "number" && combinedMsgs.length < data.total_messages),
        );
        let nextOffset = data.next_offset ?? combinedMsgs.length;

        // If deep-linked to an older message (?msg=<id>), page back automatically up to 5 pages
        // so the target message is loaded and highlighted immediately.
        if (msgId && !combinedMsgs.some((m) => m.id === msgId) && hasMore) {
          for (let page = 0; page < 5 && hasMore; page++) {
            const olderRes = await api.read<{
              messages: EchoMessage[];
              has_more?: boolean;
              next_offset?: number;
            }>("chat.get", {
              id,
              limit: pageSize,
              offset: nextOffset,
            });
            if (chatDetailSeqRef.current !== seq) return;
            const older = olderRes.messages || [];
            if (older.length === 0) {
              hasMore = false;
              break;
            }
            const existingIds = new Set(combinedMsgs.map((m) => m.id));
            combinedMsgs = [...older.filter((m) => !existingIds.has(m.id)), ...combinedMsgs];
            hasMore = Boolean(olderRes.has_more);
            nextOffset = olderRes.next_offset ?? nextOffset + older.length;
            if (combinedMsgs.some((m) => m.id === msgId)) break;
          }
        }

        setBannerError("");
        setSelectedChat(data.chat);
        setSelectedChatContactId(data.contact_id || "");
        setSelectedChatMemberCount(Number(data.member_count || 0));
        setChatMessages(combinedMsgs);
        setChatHasMore(hasMore);
        setChatNextOffset(nextOffset);
        setChatScrolledUp(false);
        setChatScrollGen((g) => g + 1);
        setChatNoteDraft(data.chat.notes || "");

        // When navigated to a specific chat URL (#/chats/<id>), ensure the left sidebar filter
        // shows that chat's bucket (Archived vs All) via replaceState so Back never loops.
        if (explicitRouteChatId && explicitRouteChatId === data.chat.id) {
          const isArch = Boolean(data.chat.is_archived);
          let nextFilter: ChatFilterType = curFilter;
          if (isArch && curFilter !== "archived") {
            nextFilter = "archived";
          } else if (!isArch && curFilter === "archived") {
            nextFilter = "all";
          } else if (!isArch && curFilter === "dm" && data.chat.chat_type !== "dm") {
            nextFilter = "all";
          } else if (!isArch && curFilter === "group" && data.chat.chat_type !== "group") {
            nextFilter = "all";
          }
          if (nextFilter !== curFilter) {
            replaceHash(buildChatHref(data.chat.id, nextFilter, "", msgId));
          }
        }
      } catch (err) {
        if (chatDetailSeqRef.current === seq) {
          setBannerError(errorMessage(err));
        }
      } finally {
        if (chatDetailSeqRef.current === seq) {
          setLoadingChat(false);
        }
      }
    },
    [replaceHash],
  );

  const loadOlderMessages = useCallback(async () => {
    if (!selectedChat || !chatHasMore || loadingOlder) return;
    const chatId = selectedChat.id;
    const offset = chatNextOffset;
    const el = threadScrollRef.current;
    const prevScrollHeight = el ? el.scrollHeight : 0;
    const prevScrollTop = el ? el.scrollTop : 0;
    stickToBottomRef.current = false;
    setLoadingOlder(true);
    try {
      const data = await api.read<{
        messages: EchoMessage[];
        total_messages?: number;
        has_more?: boolean;
        next_offset?: number;
      }>("chat.get", {
        id: chatId,
        limit: 120,
        offset,
      });
      const older = data.messages || [];
      setChatMessages((cur) => {
        const existingIds = new Set(cur.map((m) => m.id));
        const uniqueOlder = older.filter((m) => !existingIds.has(m.id));
        return [...uniqueOlder, ...cur];
      });
      setChatHasMore(Boolean(data.has_more));
      setChatNextOffset(data.next_offset ?? offset + older.length);
      window.requestAnimationFrame(() => {
        const node = threadScrollRef.current;
        if (node) {
          const nextTop = node.scrollHeight - prevScrollHeight + prevScrollTop;
          node.scrollTop = nextTop;
          lastThreadScrollTopRef.current = nextTop;
        }
      });
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  }, [selectedChat, chatHasMore, loadingOlder, chatNextOffset]);

  const loadContacts = useCallback(async () => {
    const data = await api.read<{ contacts: EchoContact[] }>("contact.list", {
      query: contactQuery,
      limit: 120,
    });
    setBannerError("");
    setContacts(data.contacts || []);
  }, [contactQuery]);

  const loadMessages = useCallback(async () => {
    const data = await api.read<{ messages: EchoMessage[] }>("message.list", {
      query: messageQuery,
      limit: 100,
    });
    setBannerError("");
    setMessages(data.messages || []);
  }, [messageQuery]);

  const loadConnect = useCallback(async () => {
    const [tokData, setData] = await Promise.all([
      api.read<{ tokens: EchoTokenMeta[] }>("token.list"),
      api.read<{ mcp_redirect_exceptions: string[] }>("settings.get"),
    ]);
    setBannerError("");
    setTokens(tokData.tokens || []);
    setRedirectExceptionsText((setData.mcp_redirect_exceptions || []).join("\n"));
  }, []);

  const loadActiveTab = useCallback(async () => {
    if (!signedIn) return;
    setBannerError("");
    try {
      if (tab === "overview") await loadOverview();
      else if (tab === "connect") await loadConnect();
    } catch (err) {
      setBannerError(errorMessage(err));
    }
  }, [signedIn, tab, loadOverview, loadConnect]);

  useEffect(() => {
    if (!signedIn) return;
    void loadActiveTab();
  }, [signedIn, tab, loadActiveTab]);

  // Execute Overview Quick Global Search whenever URL search params change (also restores on Back/Forward).
  useEffect(() => {
    if (!signedIn || route.tab !== "overview") return;
    const q = route.searchQuery.trim();
    if (!q && !route.searchType) {
      setQuickSearchRes(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setBannerError("");
    void api
      .read<GlobalSearchResponse>("search.global", {
        query: q,
        types: route.searchType ? [route.searchType] : [],
        limit: 8,
      })
      .then((res) => {
        if (!cancelled) setQuickSearchRes(res);
      })
      .catch((err) => {
        if (!cancelled) setBannerError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, route.tab, route.searchType, route.searchQuery]);

  // Resolve deep links to #/messages/<id> straight into #/chats/<chatId>?msg=<id> via replaceState.
  useEffect(() => {
    if (!signedIn || route.tab !== "messages" || !route.messageId) return;
    let cancelled = false;
    void api
      .read<{ message: EchoMessage }>("message.get", { id: route.messageId })
      .then((res) => {
        if (!cancelled && res.message?.chat_id) {
          replaceHash(buildChatHref(res.message.chat_id, "all", "", res.message.id));
        }
      })
      .catch((err) => {
        if (!cancelled) setBannerError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, route.tab, route.messageId, replaceHash]);

  // Smooth-scroll to the focused topic card when opening #/guide?topic=<topic>.
  useEffect(() => {
    if (!signedIn || route.tab !== "guide" || !route.guideTopic) return;
    const t = window.setTimeout(() => {
      const el = document.getElementById(`guide-${route.guideTopic}`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 60);
    return () => window.clearTimeout(t);
  }, [signedIn, route.tab, route.guideTopic]);

  // Execute #/open-wa/<resourceType>/<resourceId>: enqueue priority mirror refresh in Echo backend,
  // then immediately redirect to WhatsApp Web so the Chrome extension auto-pulls fresh data on boot.
  useEffect(() => {
    if (!signedIn || route.tab !== "open-wa") return;
    if (!route.openWaType || !route.openWaId) {
      setOpenWaState({ status: "error", error: "Missing resource type or ID in WhatsApp refresh link." });
      return;
    }
    let cancelled = false;
    setOpenWaState({ status: "queueing" });
    void api
      .queueRefresh(route.openWaType, route.openWaId)
      .then((res) => {
        if (cancelled) return;
        const targetUrl = res.whatsapp_url || "https://web.whatsapp.com/";
        setOpenWaState({ status: "redirecting", url: targetUrl });
        window.location.replace(targetUrl);
      })
      .catch((err) => {
        if (!cancelled) {
          setOpenWaState({ status: "error", error: errorMessage(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, route.tab, route.openWaType, route.openWaId]);

  // Load or close Contact Detail modal strictly from #/contacts/<id> URL so Back/Forward always works.
  useEffect(() => {
    if (!signedIn || route.tab !== "contacts" || !route.contactId) {
      setContactDetail(null);
      return;
    }
    let cancelled = false;
    void api
      .read<{
        contact: EchoContact;
        messages: EchoMessage[];
        total_messages: number;
        dm_chat_id?: string;
      }>("contact.get", { id: route.contactId, limit: 50 })
      .then((data) => {
        if (!cancelled) {
          setContactDetail(data);
          setContactNoteDraft(data.contact.notes || "");
        }
      })
      .catch((err) => {
        if (!cancelled) setBannerError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, route.tab, route.contactId]);

  useEffect(() => {
    if (!signedIn || tab !== "chats" || route.chatSubView !== "thread") return;
    const t = setTimeout(() => {
      if (chatQuery !== route.chatQuery) {
        replaceHash(buildChatHref(route.chatId, route.chatFilter, chatQuery, route.messageId));
      }
      void loadChats().catch((e) => setBannerError(errorMessage(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [signedIn, tab, route.chatSubView, chatQuery, chatFilterType, route.chatId, route.chatFilter, route.chatQuery, route.messageId, replaceHash, loadChats]);

  // Load dedicated Group Members directory (#/chats/<id>/members).
  useEffect(() => {
    if (!signedIn || tab !== "chats" || route.chatSubView !== "members" || !route.chatId) {
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      if (memberQuery !== route.memberQuery) {
        replaceHash(buildChatMembersHref(route.chatId, route.memberRole, memberQuery));
      }
      setLoadingMembers(true);
      void api
        .read<ChatMembersResponse>("chat.members", {
          id: route.chatId,
          query: memberQuery,
          role: route.memberRole,
        })
        .then((data) => {
          if (!cancelled) {
            setChatMembersData(data);
            setSelectedChat(data.chat);
          }
        })
        .catch((err) => {
          if (!cancelled) setBannerError(errorMessage(err));
        })
        .finally(() => {
          if (!cancelled) setLoadingMembers(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [signedIn, tab, route.chatSubView, route.chatId, route.memberRole, route.memberQuery, memberQuery, replaceHash]);

  useEffect(() => {
    setShowChatInfo(false);
    if (!signedIn || tab !== "chats" || route.chatSubView !== "thread") return;
    if (selectedChatId) {
      void loadChatDetail(selectedChatId, route.chatId, route.chatFilter, route.messageId);
    } else {
      setSelectedChat(null);
      setSelectedChatContactId("");
      setSelectedChatMemberCount(0);
      setChatMessages([]);
    }
  }, [signedIn, tab, route.chatSubView, selectedChatId, route.chatId, route.chatFilter, route.messageId, loadChatDetail]);

  // Scroll the active chat row into view in the left sidebar whenever the selected chat changes.
  useEffect(() => {
    if (tab !== "chats" || !route.chatId) return;
    if (lastScrolledChatIdRef.current === `${route.chatId}:${route.chatFilter}`) return;
    if (!chats.some((c) => c.id === route.chatId)) return;
    const listEl = chatListRef.current;
    if (!listEl) return;
    const rowEl = listEl.querySelector<HTMLElement>(`[data-chat-id="${CSS.escape(route.chatId)}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      lastScrolledChatIdRef.current = `${route.chatId}:${route.chatFilter}`;
    }
  }, [tab, route.chatId, route.chatFilter, chats]);

  const pinThreadToBottom = useCallback(() => {
    const el = threadScrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    lastThreadScrollTopRef.current = el.scrollTop;
  }, []);

  const scrollChatToBottom = useCallback((smooth = true) => {
    const el = threadScrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setChatScrolledUp(false);
    if (smooth && typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastThreadScrollTopRef.current = el.scrollTop;
  }, []);

  const scrollToHighlightedMessage = useCallback(() => {
    if (!highlightedMessageId || !threadScrollRef.current) return false;
    const targetEl = threadScrollRef.current.querySelector<HTMLElement>(
      `[data-msg-id="${CSS.escape(highlightedMessageId)}"]`,
    );
    if (!targetEl) return false;
    targetEl.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  }, [highlightedMessageId]);

  // Scroll message thread either to a deep-linked ?msg=<id> (centered + animated highlight)
  // or strictly to the newest (bottom) message, staying pinned while photo thumbnails decode.
  // Depends on chatScrollGen (not chatMessages) so prepending older pages preserves scroll position.
  useLayoutEffect(() => {
    stickToBottomRef.current = !highlightedMessageId;
    if (loadingChat || !threadScrollRef.current || chatMessages.length === 0) return;
    if (highlightedMessageId) {
      scrollToHighlightedMessage();
      const raf = window.requestAnimationFrame(() => scrollToHighlightedMessage());
      const t = window.setTimeout(() => scrollToHighlightedMessage(), 220);
      return () => {
        window.cancelAnimationFrame(raf);
        window.clearTimeout(t);
      };
    }
    pinThreadToBottom();
    const raf = window.requestAnimationFrame(() => pinThreadToBottom());
    return () => window.cancelAnimationFrame(raf);
  }, [selectedChatId, highlightedMessageId, loadingChat, chatScrollGen, pinThreadToBottom, scrollToHighlightedMessage]);

  // Keep pinned to the newest message (or centered on ?msg=<id>) if media thumbnails grow height after opening.
  useEffect(() => {
    const contentEl = threadContentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (highlightedMessageId) {
        scrollToHighlightedMessage();
      } else if (stickToBottomRef.current) {
        pinThreadToBottom();
      }
    });
    ro.observe(contentEl);
    return () => ro.disconnect();
  }, [selectedChatId, highlightedMessageId, loadingChat, pinThreadToBottom, scrollToHighlightedMessage]);

  // Lightweight background auto-refresh when returning to the Echo browser tab (throttled 5s).
  useEffect(() => {
    if (!signedIn) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastAutoRefreshRef.current < 5000) return;
      if (tab === "export" || tab === "guide" || tab === "open-wa" || tab === "search") return;
      lastAutoRefreshRef.current = Date.now();
      if (tab === "overview") {
        void loadOverview().catch(() => {});
      } else if (tab === "chats") {
        void loadChats().catch(() => {});
        if (
          route.chatSubView === "thread" &&
          selectedChatId &&
          !highlightedMessageId &&
          !chatScrolledUp &&
          !loadingOlder
        ) {
          void loadChatDetail(selectedChatId, route.chatId, route.chatFilter, "");
        }
      } else if (tab === "contacts") {
        void loadContacts().catch(() => {});
      } else if (tab === "messages" && !route.messageId) {
        void loadMessages().catch(() => {});
      } else if (tab === "connect") {
        void loadConnect().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [
    signedIn,
    tab,
    route.chatSubView,
    route.chatId,
    route.chatFilter,
    route.messageId,
    selectedChatId,
    highlightedMessageId,
    chatScrolledUp,
    loadingOlder,
    loadOverview,
    loadChats,
    loadChatDetail,
    loadContacts,
    loadMessages,
    loadConnect,
  ]);

  useEffect(() => {
    if (!signedIn || tab !== "contacts") return;
    const t = setTimeout(() => {
      if (contactQuery !== route.contactQuery) {
        replaceHash(buildContactsHref(route.contactId, contactQuery));
      }
      void loadContacts().catch((e) => setBannerError(errorMessage(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [signedIn, tab, contactQuery, route.contactId, route.contactQuery, replaceHash, loadContacts]);

  useEffect(() => {
    if (!signedIn || tab !== "messages" || route.messageId) return;
    const t = setTimeout(() => {
      if (messageQuery !== route.messageQuery) {
        replaceHash(buildMessagesHref("", messageQuery));
      }
      void loadMessages().catch((e) => setBannerError(errorMessage(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [signedIn, tab, messageQuery, route.messageId, route.messageQuery, replaceHash, loadMessages]);

  const origin = useMemo(
    () => (typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8110"),
    [],
  );

  const onSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    navigateHash(buildOverviewHref(searchType, q));
  };

  const saveChatNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedChat) return;
    setSavingNote(true);
    try {
      const res = await api.write<{ chat: EchoChat }>("chat.note", {
        id: selectedChat.id,
        notes: chatNoteDraft,
      });
      setSelectedChat(res.chat);
      setChats((prev) => prev.map((c) => (c.id === res.chat.id ? res.chat : c)));
      setEditingChatNote(false);
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  const saveContactNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!contactDetail) return;
    setSavingNote(true);
    try {
      const res = await api.write<{ contact: EchoContact }>("contact.note", {
        id: contactDetail.contact.id,
        notes: contactNoteDraft,
      });
      setContactDetail({ ...contactDetail, contact: res.contact });
      setContacts((prev) => prev.map((c) => (c.id === res.contact.id ? res.contact : c)));
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  const onImportSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!exportFile) return;
    setImporting(true);
    setBannerError("");
    setImportResult(null);
    try {
      const res = await api.importChatFile(exportFile, exportTitle, exportMyName);
      setImportResult(res);
      setExportFile(null);
      setExportTitle("");
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const onCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    setBannerError("");
    try {
      const res = await api.write<{ token: EchoTokenMeta; token_value: string }>("token.create", {
        label: newTokenLabel.trim() || "Chrome Extension",
      });
      setMintedToken({ label: res.token.label, value: res.token_value });
      setNewTokenLabel("");
      await loadConnect();
    } catch (err) {
      setBannerError(errorMessage(err));
    }
  };

  const onRevokeToken = async (id: string) => {
    setBannerError("");
    try {
      await api.write("token.revoke", { id });
      await loadConnect();
    } catch (err) {
      setBannerError(errorMessage(err));
    }
  };

  const onSaveRedirects = async (e: FormEvent) => {
    e.preventDefault();
    setBannerError("");
    setSavedRedirects(false);
    const list = redirectExceptionsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await api.write<{ mcp_redirect_exceptions: string[] }>(
        "settings.mcp_redirects.set",
        { exceptions: list },
      );
      setRedirectExceptionsText((res.mcp_redirect_exceptions || []).join("\n"));
      setSavedRedirects(true);
      setTimeout(() => setSavedRedirects(false), 2000);
    } catch (err) {
      setBannerError(errorMessage(err));
    }
  };

  if (checkingAuth) {
    return (
      <main className="min-h-dvh grid place-items-center bg-[var(--pc-bg)] text-[var(--pc-text-muted)] text-sm">
        Loading PocketContext Echo…
      </main>
    );
  }

  if (!signedIn) {
    return (
      <SignIn
        onHashRestored={(h) => {
          if (!isSigninHash(h)) setRoute(parseRouteFromHash(h));
        }}
      />
    );
  }

  const navItems: { id: TabId; label: string; icon: typeof Activity }[] = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "search", label: "Search", icon: Search },
    { id: "chats", label: "Chats", icon: MessagesSquare },
    { id: "contacts", label: "Contacts", icon: Users },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "export", label: "Chat Export", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: Chrome },
    { id: "guide", label: "Guide", icon: BookOpen },
  ];

  const currentLabel =
    tab === "open-wa"
      ? "Open in WhatsApp"
      : navItems.find((n) => n.id === tab)?.label || "Overview";

  const topbarWaTarget = (() => {
    if (tab === "chats" && selectedChat) {
      if (route.chatSubView === "members") {
        return {
          href: buildOpenWaHref("members", selectedChat.id),
          title: `Open "${selectedChat.title}" group in WhatsApp Web and queue an automatic members refresh`,
        };
      }
      return {
        href: selectedChat.refresh_path || buildOpenWaHref("chat", selectedChat.id),
        title: `Open "${selectedChat.title}" in WhatsApp Web and queue an automatic mirror refresh`,
      };
    }
    if (tab === "contacts" && contactDetail) {
      const name =
        contactDetail.contact.full_name ||
        contactDetail.contact.push_name ||
        contactDetail.contact.phone ||
        "contact";
      return {
        href: contactDetail.contact.refresh_path || buildOpenWaHref("contact", contactDetail.contact.id),
        title: `Open ${name} in WhatsApp Web and queue an automatic mirror refresh`,
      };
    }
    return {
      href: "https://web.whatsapp.com/",
      title: "Open WhatsApp Web in a new tab",
    };
  })();

  const currentHelpTopic: HelpTopic | null = (() => {
    switch (tab) {
      case "overview":
        return "overview";
      case "search":
        return "search";
      case "chats":
        if (route.chatSubView === "members") return "group_members";
        if (chatFilterType === "archived") return "archived_chats";
        return "chats";
      case "contacts":
        return "contacts";
      case "messages":
        return "messages";
      case "export":
        return "export";
      case "connect":
        return "connect";
      case "open-wa":
        return "whatsapp_refresh";
      case "guide":
        return null;
      default:
        return "overview";
    }
  })();

  const sidebarContent = (isDrawer: boolean) => (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-[var(--pc-border)]">
        <Brand href="#/" />
        {isDrawer && (
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Close navigation"
            onClick={() => setMobileMenu(false)}
          >
            <X size={16} />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5" aria-label="Primary navigation">
        {navItems.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <a
              key={id}
              href={buildTabHref(id)}
              aria-current={active ? "page" : undefined}
              onClick={() => setMobileMenu(false)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors no-underline ${
                active
                  ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                  : "text-[var(--pc-text-muted)] hover:bg-[var(--pc-surface-subtle)] hover:text-[var(--pc-text)] font-medium"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{label}</span>
            </a>
          );
        })}
      </nav>

      <div className="px-3 py-2.5 border-t border-[var(--pc-border)] flex items-center justify-between gap-1">
        <button
          type="button"
          className="pc-btn pc-btn--ghost pc-btn--sm text-xs min-w-0 truncate"
          title="Backup & Restore portable ZIP archive"
          onClick={() => {
            setMobileMenu(false);
            setBackupModalOpen(true);
          }}
        >
          <Download size={14} />
          <span className="truncate">Backup</span>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Toggle color theme"
            title="Toggle color theme"
            onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
          >
            {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => api.signOut()}
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-[var(--pc-bg)] text-[var(--pc-text)]">
      {/* Desktop sticky sidebar */}
      <aside
        hidden={navCollapsed}
        className="hidden md:block shrink-0 w-[252px] border-r border-[var(--pc-border)] bg-[var(--pc-surface)] sticky top-0 h-dvh"
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenu && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={() => setMobileMenu(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[min(280px,85vw)] bg-[var(--pc-surface)] h-full shadow-2xl border-r border-[var(--pc-border)]">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 px-4 md:px-6 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]/95 backdrop-blur-sm">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              className="md:hidden pc-btn pc-btn--ghost pc-btn--icon"
              aria-label="Open navigation"
              onClick={() => setMobileMenu(true)}
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              className="hidden md:inline-flex pc-btn pc-btn--ghost pc-btn--icon"
              aria-label={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              title={navCollapsed ? "Show sidebar" : "Hide sidebar"}
              onClick={() => setNavCollapsed((v) => !v)}
            >
              <PanelLeft size={16} />
            </button>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 text-sm text-[var(--pc-text-muted)] min-w-0"
            >
              <a
                href="#/"
                className="hidden sm:inline shrink-0 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] no-underline"
              >
                Echo
              </a>
              <span className="hidden sm:inline opacity-45" aria-hidden="true">
                /
              </span>
              {(tab === "chats" && selectedChat) || (tab === "contacts" && contactDetail) ? (
                <>
                  <a
                    href={buildTabHref(tab)}
                    className="shrink-0 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] no-underline"
                  >
                    {currentLabel}
                  </a>
                  <span className="opacity-45" aria-hidden="true">
                    /
                  </span>
                  {tab === "chats" && route.chatSubView === "members" && selectedChat ? (
                    <>
                      <a
                        href={buildChatHref(selectedChat.id)}
                        className="truncate text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] no-underline"
                      >
                        {selectedChat.title || "Chat"}
                      </a>
                      <span className="opacity-45" aria-hidden="true">
                        /
                      </span>
                      <strong className="font-semibold text-[var(--pc-text)] shrink-0">Members</strong>
                    </>
                  ) : (
                    <strong className="font-semibold text-[var(--pc-text)] truncate">
                      {tab === "chats"
                        ? selectedChat?.title || "Chat"
                        : contactDetail?.contact.full_name ||
                          contactDetail?.contact.push_name ||
                          contactDetail?.contact.phone ||
                          "Contact"}
                    </strong>
                  )}
                </>
              ) : (
                <strong className="font-semibold text-[var(--pc-text)] truncate">{currentLabel}</strong>
              )}
              {currentHelpTopic && <Help topic={currentHelpTopic} />}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {tab !== "search" && (
              <button
                type="button"
                onClick={() => navigateHash("#/search")}
                title="Global Search (⌘K)"
                aria-label="Global Search"
                className="pc-btn pc-btn--secondary pc-btn--sm shrink-0"
              >
                <Search size={14} />
                <span className="hidden sm:inline">Search</span>
                <kbd className="hidden md:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-[var(--pc-text-muted)] leading-none">
                  ⌘K
                </kbd>
              </button>
            )}
            <a
              href={topbarWaTarget.href}
              target="_blank"
              rel="noopener noreferrer"
              title={topbarWaTarget.title}
              className="pc-btn pc-btn--secondary pc-btn--sm no-underline shrink-0"
            >
              <ExternalLink size={14} />
              <span className="hidden sm:inline">Open in WhatsApp</span>
            </a>
          </div>
        </header>

        <main
          className={`flex-1 min-w-0 ${
            tab === "chats" && route.chatSubView === "thread" ? "p-3 md:p-5" : "p-4 md:p-8"
          }`}
        >
          <div
            className={`${
              tab === "chats" && route.chatSubView === "thread" ? "max-w-[1440px]" : "max-w-5xl"
            } mx-auto space-y-6`}
          >
        {bannerError && (
          <div
            role="alert"
            className="rounded-lg px-4 py-3 text-sm bg-[var(--pc-danger-soft)] text-[var(--pc-danger)] flex items-center justify-between gap-3"
          >
            <span>{bannerError}</span>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              onClick={() => setBannerError("")}
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* OPEN IN WHATSAPP TRIGGER ROUTE (#/open-wa/<type>/<id>) */}
        {tab === "open-wa" && (
          <div className="pc-card p-8 max-w-lg mx-auto text-center space-y-4">
            {openWaState.status === "error" ? (
              <>
                <h1 className="text-base font-semibold m-0 text-[var(--pc-danger)]">
                  Could not queue WhatsApp refresh
                </h1>
                <p className="text-sm text-[var(--pc-text-muted)] m-0">{openWaState.error}</p>
                <div className="flex items-center justify-center gap-2 pt-2">
                  <a href="#/" className="pc-btn pc-btn--secondary pc-btn--sm no-underline">
                    Back to Echo
                  </a>
                  <a
                    href="https://web.whatsapp.com/"
                    className="pc-btn pc-btn--primary pc-btn--sm no-underline"
                  >
                    <ExternalLink size={14} />
                    Open WhatsApp Web anyway
                  </a>
                </div>
              </>
            ) : (
              <>
                <h1 className="text-base font-semibold m-0">
                  {openWaState.status === "redirecting"
                    ? "Opening WhatsApp Web…"
                    : "Queueing mirror refresh…"}
                </h1>
                <p className="text-sm text-[var(--pc-text-muted)] m-0">
                  Echo queued a priority refresh job in the backlog. As soon as WhatsApp Web loads,
                  the Chrome extension will automatically pull fresh messages, media previews, and
                  chat details.
                </p>
                {openWaState.url && (
                  <div className="pt-2">
                    <a
                      href={openWaState.url}
                      className="pc-btn pc-btn--primary pc-btn--sm no-underline"
                    >
                      <ExternalLink size={14} />
                      Continue to WhatsApp Web
                    </a>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* GLOBAL SEARCH TAB (#/search) */}
        {tab === "search" && (
          <GlobalSearchView
            key={restoreSeq}
            hash={route.rawHash}
            focusSeq={searchFocusSeq}
            onNavigateHash={navigateHash}
          />
        )}

        {/* OVERVIEW TAB */}
        {tab === "overview" && (
          <div className="space-y-6">
            <PageExplainer id={helpIds.page("overview")} topic="overview" />
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <a
                href="#/messages"
                className="pc-card p-4 space-y-1 no-underline text-inherit hover:border-[var(--pc-accent)] transition-colors block"
              >
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Messages</p>
                <p className="text-2xl font-semibold tracking-tight m-0 text-[var(--pc-text)]">
                  {stats ? stats.messages.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">Deduplicated WhatsApp history</p>
              </a>
              <a
                href="#/chats"
                className="pc-card p-4 space-y-1 no-underline text-inherit hover:border-[var(--pc-accent)] transition-colors block"
              >
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Chats</p>
                <p className="text-2xl font-semibold tracking-tight m-0 text-[var(--pc-text)]">
                  {stats ? stats.chats.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  {stats
                    ? `${stats.dm_chats} direct · ${stats.group_chats} groups${
                        stats.archived_chats ? ` · ${stats.archived_chats} archived` : ""
                      }`
                    : "—"}
                </p>
              </a>
              <a
                href="#/contacts"
                className="pc-card p-4 space-y-1 no-underline text-inherit hover:border-[var(--pc-accent)] transition-colors block"
              >
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Contacts</p>
                <p className="text-2xl font-semibold tracking-tight m-0 text-[var(--pc-text)]">
                  {stats ? stats.contacts.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">People &amp; phone records</p>
              </a>
              <a
                href="#/connect"
                className="pc-card p-4 space-y-1 no-underline text-inherit hover:border-[var(--pc-accent)] transition-colors block"
              >
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Ingest Tokens</p>
                <p className="text-2xl font-semibold tracking-tight m-0 text-[var(--pc-text)]">
                  {stats ? stats.active_tokens.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  {stats ? `${stats.ingest_runs} capture batches` : "—"}
                </p>
              </a>
            </section>

            {/* Quick Global Search */}
            <section className="pc-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold m-0 inline-flex items-center">
                    Quick Global Search
                    <Help topic="search" />
                  </h2>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5">
                    Search across messages, chats, contacts, and private notes with live facets.
                  </p>
                </div>
                <a
                  href={buildSearchHref(searchQuery, searchType)}
                  className="text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline inline-flex items-center gap-1 shrink-0"
                >
                  Open faceted search (⌘K) →
                </a>
              </div>

              <form onSubmit={onSearchSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search
                    size={15}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder='Search messages, chats, contacts… e.g. from:Ada has:media'
                    className="pc-input !pl-9"
                  />
                </div>
                <button type="submit" disabled={searching} className="pc-btn pc-btn--primary">
                  {searching ? "Searching…" : "Search"}
                </button>
              </form>

              {/* Clickable type-facet pills */}
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Quick search type">
                {(
                  [
                    { value: "" as QuickSearchType, label: "All" },
                    { value: "message" as QuickSearchType, label: "Messages" },
                    { value: "chat" as QuickSearchType, label: "Chats" },
                    { value: "contact" as QuickSearchType, label: "Contacts" },
                  ] as const
                ).map((opt) => {
                  const active = searchType === opt.value;
                  const bucketCount = quickSearchRes
                    ? opt.value === ""
                      ? (quickSearchRes.facets?.types || []).reduce((acc, b) => acc + b.count, 0)
                      : quickSearchRes.facets?.types?.find((b) => b.value === opt.value)?.count
                    : undefined;
                  return (
                    <a
                      key={opt.value || "all"}
                      href={buildOverviewHref(opt.value, searchQuery.trim())}
                      role="tab"
                      aria-selected={active}
                      className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors no-underline ${
                        active
                          ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                          : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                      }`}
                    >
                      {opt.label}
                      {typeof bucketCount === "number" ? ` (${bucketCount.toLocaleString()})` : ""}
                    </a>
                  );
                })}
              </div>

              {quickSearchRes !== null && (() => {
                const quickHits: GlobalSearchHit[] = quickSearchRes.hits || [];
                const hlTerms = quickSearchRes.highlight_terms || [];
                const jumpHref = (hit: GlobalSearchHit) => {
                  if (hit.type === "message" && hit.chat_id) {
                    return buildChatHref(hit.chat_id, "all", "", hit.id);
                  }
                  if (hit.type === "chat") return buildChatHref(hit.id);
                  if (hit.type === "contact") return buildContactsHref(hit.id);
                  return hit.echo_href || "#/search";
                };
                return (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)]">
                      <span>
                        Found <strong className="text-[var(--pc-text)]">{quickSearchRes.total.toLocaleString()}</strong>{" "}
                        result{quickSearchRes.total === 1 ? "" : "s"} in {quickSearchRes.took_ms} ms
                      </span>
                      {quickSearchRes.total > quickHits.length && (
                        <a
                          href={buildSearchHref(searchQuery, searchType)}
                          className="text-[var(--pc-accent)] font-medium hover:underline no-underline"
                        >
                          View all {quickSearchRes.total.toLocaleString()} results →
                        </a>
                      )}
                    </div>
                    {quickHits.length === 0 ? (
                      <p className="text-sm text-[var(--pc-text-muted)] py-3 m-0">No matches found.</p>
                    ) : (
                      <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
                        {quickHits.map((hit) => {
                          const href = jumpHref(hit);
                          return (
                            <div
                              key={`${hit.type}:${hit.id}`}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-[var(--pc-surface)] hover:bg-[var(--pc-surface-subtle)]"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="pc-chip pc-chip--neutral !text-[10px] uppercase tracking-wider shrink-0">
                                    {hit.type}
                                  </span>
                                  <a
                                    href={href}
                                    className="text-sm font-semibold text-[var(--pc-text)] hover:text-[var(--pc-accent)] no-underline hover:underline truncate"
                                  >
                                    <HighlightedText text={hit.title} terms={hlTerms} />
                                  </a>
                                  {hit.subtitle && (
                                    <span className="text-xs text-[var(--pc-text-muted)] truncate hidden sm:inline">
                                      · <HighlightedText text={hit.subtitle} terms={hlTerms} />
                                    </span>
                                  )}
                                </div>
                                {hit.snippet && (
                                  <p className="text-xs text-[var(--pc-text-muted)] m-0 truncate">
                                    <HighlightedText text={hit.snippet} terms={hlTerms} />
                                  </p>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <a
                                  href={href}
                                  className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                                >
                                  {hit.type === "message"
                                    ? "Jump"
                                    : hit.type === "chat"
                                      ? "Open chat"
                                      : "View contact"}
                                </a>
                                <a
                                  href={
                                    hit.refresh_path ||
                                    buildOpenWaHref(
                                      hit.type === "chat"
                                        ? "chat"
                                        : hit.type === "contact"
                                          ? "contact"
                                          : "message",
                                      hit.id,
                                    )
                                  }
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="pc-btn pc-btn--ghost pc-btn--sm no-underline"
                                  title="Open in WhatsApp Web and queue an automatic mirror refresh"
                                >
                                  <ExternalLink size={13} />
                                  <span className="hidden sm:inline">WhatsApp</span>
                                </a>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}
            </section>

            {/* Recent Capture Batches */}
            <section className="pc-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold m-0 inline-flex items-center">
                  Recent Capture Batches
                  <Help topic="ingest_runs" />
                </h2>
                <a
                  href="#/connect"
                  className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                >
                  Configure Chrome Extension
                </a>
              </div>
              {!stats || stats.recent_runs.length === 0 ? (
                <p className="text-sm text-[var(--pc-text-muted)] m-0 py-4">
                  No capture batches yet. Connect the passive Chrome extension in{" "}
                  <strong>Chrome &amp; MCP</strong> or import an official WhatsApp <code>.txt</code>{" "}
                  file in <strong>Chat Export</strong>.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[var(--pc-border)] text-xs text-[var(--pc-text-muted)]">
                        <th className="py-2 pr-3 font-medium">When</th>
                        <th className="py-2 pr-3 font-medium">Source</th>
                        <th className="py-2 pr-3 font-medium">Surface</th>
                        <th className="py-2 pr-3 font-medium text-right">Received</th>
                        <th className="py-2 pr-3 font-medium text-right">Upserted</th>
                        <th className="py-2 font-medium text-right">Skipped</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--pc-border)]">
                      {stats.recent_runs.map((run) => (
                        <tr key={run.id}>
                          <td className="py-2 pr-3 whitespace-nowrap text-xs text-[var(--pc-text-muted)]">
                            {formatDateTime(run.created)}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="pc-chip pc-chip--accent">{run.source}</span>
                          </td>
                          <td className="py-2 pr-3 text-xs font-mono text-[var(--pc-text-muted)]">
                            {run.surface}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono text-xs">{run.items_received}</td>
                          <td className="py-2 pr-3 text-right font-mono text-xs text-[var(--pc-accent)]">
                            +{run.items_upserted}
                          </td>
                          <td className="py-2 text-right font-mono text-xs text-[var(--pc-text-muted)]">
                            {run.items_skipped}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* GROUP MEMBERS DIRECTORY PAGE (#/chats/<id>/members) */}
        {tab === "chats" && route.chatSubView === "members" && (
          <div className="space-y-5">
            <PageExplainer id={helpIds.page("group_members")} topic="group_members" />
            <div className="pc-card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <ChatAvatar
                    name={chatMembersData?.chat.title || selectedChat?.title || "?"}
                    src={chatMembersData?.chat.avatar_data || selectedChat?.avatar_data}
                    size={52}
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h1 className="text-lg font-semibold m-0 truncate text-[var(--pc-text)]">
                        {chatMembersData?.chat.title || selectedChat?.title || "Group Members"}
                      </h1>
                      <span className="pc-chip pc-chip--accent">Group</span>
                      {chatMembersData?.chat.is_archived && (
                        <span className="pc-chip pc-chip--neutral">Archived</span>
                      )}
                    </div>
                    {chatMembersData?.chat.description && (
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 max-w-2xl whitespace-pre-wrap">
                        {chatMembersData.chat.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="pc-chip pc-chip--neutral tabular-nums">
                        {chatMembersData?.total_members ?? 0} members
                      </span>
                      {(chatMembersData?.admin_count ?? 0) > 0 && (
                        <span className="pc-chip pc-chip--accent tabular-nums">
                          {chatMembersData?.admin_count} admin{chatMembersData?.admin_count === 1 ? "" : "s"}
                        </span>
                      )}
                      <span className="pc-chip pc-chip--info tabular-nums">
                        {chatMembersData?.active_speakers_count ?? 0} spoke in group
                      </span>
                      {(chatMembersData?.dm_linked_count ?? 0) > 0 && (
                        <span className="pc-chip pc-chip--neutral tabular-nums">
                          {chatMembersData?.dm_linked_count} with 1:1 chat
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="inline-flex items-center">
                    <a
                      href={buildOpenWaHref("members", route.chatId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="pc-btn pc-btn--primary pc-btn--sm no-underline"
                      title="Open group in WhatsApp Web and queue an automatic members & chat refresh"
                    >
                      <ExternalLink size={14} />
                      Open in WhatsApp
                    </a>
                    <Help topic="whatsapp_refresh" />
                  </div>
                  <a
                    href={buildChatHref(route.chatId)}
                    className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                  >
                    <ArrowLeft size={14} />
                    Back to chat
                  </a>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--pc-border)]">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                  />
                  <input
                    type="search"
                    value={memberQuery}
                    onChange={(e) => setMemberQuery(e.target.value)}
                    placeholder="Filter members by name, ~handle, phone, bio…"
                    className="pc-input !pl-8"
                  />
                </div>
                <div className="pc-seg" role="tablist" aria-label="Filter group members">
                  {(
                    [
                      ["all", "All"],
                      ["admin", "Admins"],
                      ["active", "Spoke"],
                      ["dm", "With DM"],
                    ] as const
                  ).map(([val, label]) => (
                    <a
                      key={val}
                      href={buildChatMembersHref(route.chatId, val, memberQuery)}
                      role="tab"
                      aria-selected={route.memberRole === val}
                      className="pc-seg-item no-underline"
                    >
                      {label}
                    </a>
                  ))}
                </div>
              </div>

              {chatMembersData && chatMembersData.drawer_enriched_count === 0 && (
                <div className="rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] px-3.5 py-2.5 text-xs text-[var(--pc-text-muted)]">
                  Showing participants captured from chat header &amp; messages. Open this group&apos;s{" "}
                  <strong>Group Info</strong> panel on WhatsApp Web (or run Autopilot with{" "}
                  <strong>Groups</strong> enabled) to also scrape member avatars, phone numbers, bios,
                  and admin roles.
                </div>
              )}
            </div>

            {loadingMembers && !chatMembersData ? (
              <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                Loading group members…
              </div>
            ) : !chatMembersData || chatMembersData.members.length === 0 ? (
              <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                No members match this filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {chatMembersData.members.map((mb) => {
                  const primaryName =
                    mb.display_name || mb.push_name || mb.phone || mb.jid || "Unknown member";
                  const showPushName =
                    Boolean(mb.push_name) &&
                    mb.push_name.toLowerCase() !== primaryName.toLowerCase();
                  const showPhone =
                    Boolean(mb.phone) && mb.phone !== primaryName;
                  return (
                    <article
                      key={mb.id}
                      className="pc-card p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <ChatAvatar name={primaryName} src={mb.avatar_data} size={46} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {mb.contact_id ? (
                                  <a
                                    href={buildContactsHref(mb.contact_id)}
                                    className="text-sm font-semibold text-[var(--pc-text)] no-underline hover:underline truncate"
                                  >
                                    {primaryName}
                                  </a>
                                ) : (
                                  <span className="text-sm font-semibold text-[var(--pc-text)] truncate">
                                    {primaryName}
                                  </span>
                                )}
                                {mb.role === "admin" && (
                                  <span className="pc-chip pc-chip--accent !text-[10px]">Admin</span>
                                )}
                                {mb.is_self && (
                                  <span className="pc-chip pc-chip--neutral !text-[10px]">You</span>
                                )}
                                {mb.notes && (
                                  <span className="pc-chip pc-chip--warn !text-[10px]" title="Private note">
                                    <StickyNote size={9} /> Note
                                  </span>
                                )}
                              </div>
                              {showPushName && (
                                <p className="text-xs text-[var(--pc-text-muted)] m-0 truncate">
                                  ~{mb.push_name}
                                </p>
                              )}
                              {showPhone && (
                                <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0 truncate">
                                  {mb.phone}
                                </p>
                              )}
                            </div>
                          </div>
                          <span
                            className={`inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums shrink-0 ${
                              mb.messages_in_chat > 0
                                ? "bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-[var(--pc-text-muted)]"
                                : "text-[var(--pc-text-muted)]/60"
                            }`}
                          >
                            {mb.messages_in_chat} {mb.messages_in_chat === 1 ? "msg" : "msgs"}
                          </span>
                        </div>

                        {mb.about && (
                          <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-2">
                            {mb.about}
                          </p>
                        )}
                        {mb.notes && (
                          <p className="text-xs bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] rounded-md px-2 py-1 m-0 line-clamp-2">
                            <strong>Note:</strong> {mb.notes}
                          </p>
                        )}
                        {mb.jid && (
                          <p className="text-[11px] font-mono text-[var(--pc-text-muted)] m-0 truncate">
                            {mb.jid}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--pc-border)] text-[11px] text-[var(--pc-text-muted)]">
                        <span>
                          {mb.last_message_in_chat_at
                            ? `Last spoke ${formatShortTime(mb.last_message_in_chat_at)}`
                            : mb.last_seen_at
                              ? `Seen ${formatShortTime(mb.last_seen_at)}`
                              : "Captured from group"}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {mb.contact_id && (
                            <a
                              href={buildContactsHref(mb.contact_id)}
                              className="pc-btn pc-btn--secondary pc-btn--sm !py-0.5 !px-2 !text-[11px] no-underline"
                            >
                              Contact
                            </a>
                          )}
                          {mb.dm_chat_id && (
                            <a
                              href={buildChatHref(mb.dm_chat_id)}
                              className="pc-btn pc-btn--secondary pc-btn--sm !py-0.5 !px-2 !text-[11px] no-underline"
                            >
                              Direct chat
                            </a>
                          )}
                          <a
                            href={
                              mb.refresh_path ||
                              (mb.contact_id
                                ? buildOpenWaHref("contact", mb.contact_id)
                                : buildOpenWaHref("members", route.chatId))
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pc-btn pc-btn--secondary pc-btn--sm !py-0.5 !px-2 !text-[11px] no-underline"
                            title="Open in WhatsApp Web and queue an automatic mirror refresh"
                          >
                            <ExternalLink size={11} />
                            WhatsApp
                          </a>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* CHATS TAB (Unified WhatsApp-style Split Master-Detail) */}
        {tab === "chats" && route.chatSubView === "thread" && (
          <div className="space-y-3">
          {chats.length === 0 && !chatQuery.trim() && (
            <PageExplainer
              id={helpIds.page(chatFilterType === "archived" ? "archived_chats" : "chats")}
              topic={chatFilterType === "archived" ? "archived_chats" : "chats"}
            />
          )}
          <div className="pc-card overflow-hidden flex flex-col lg:flex-row h-[calc(100dvh-6.25rem)] min-h-[520px]">
            {/* Master List */}
            <aside className="w-full lg:w-[340px] xl:w-[360px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--pc-border)] flex flex-col max-h-[38dvh] lg:max-h-none bg-[var(--pc-surface)]">
              <div className="p-3 border-b border-[var(--pc-border)] space-y-2.5 shrink-0">
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                  />
                  <input
                    type="search"
                    value={chatQuery}
                    onChange={(e) => setChatQuery(e.target.value)}
                    placeholder="Filter chats…"
                    className="pc-input !pl-8 !py-1.5 text-sm"
                  />
                </div>
                <div className="pc-seg w-full" role="tablist" aria-label="Chat type">
                  {(
                    [
                      ["all", "All"],
                      ["dm", "Direct"],
                      ["group", "Groups"],
                      ["archived", "Archived"],
                    ] as const
                  ).map(([val, label]) => (
                    <a
                      key={val}
                      href={buildChatHref("", val, chatQuery)}
                      role="tab"
                      aria-selected={chatFilterType === val}
                      className="pc-seg-item flex-1 no-underline text-center"
                    >
                      {label}
                    </a>
                  ))}
                </div>
              </div>

              <div ref={chatListRef} className="flex-1 overflow-y-auto divide-y divide-[var(--pc-border)]">
                {chats.length === 0 ? (
                  <p className="p-5 text-sm text-[var(--pc-text-muted)] text-center m-0">
                    No chats match this filter.
                  </p>
                ) : (
                  chats.map((c) => {
                    const active = c.id === selectedChatId;
                    const ts = formatShortTime(c.last_message_at);
                    return (
                      <a
                        key={c.id}
                        data-chat-id={c.id}
                        href={buildChatHref(c.id, chatFilterType, chatQuery)}
                        aria-current={active ? "page" : undefined}
                        className={`w-full text-left px-3 py-2.5 transition-colors no-underline text-inherit flex items-center gap-3 ${
                          active
                            ? "bg-[var(--pc-accent-soft)]"
                            : "bg-transparent hover:bg-[var(--pc-surface-subtle)]"
                        }`}
                      >
                        <ChatAvatar name={c.title || "?"} src={c.avatar_data} size={44} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-medium text-sm truncate text-[var(--pc-text)]">
                              {c.title || "Untitled Chat"}
                            </span>
                            {ts && (
                              <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0">
                                {ts}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 flex-1">
                              {c.last_message_preview || "No preview yet"}
                            </p>
                            <div className="flex items-center gap-1 shrink-0">
                              {c.chat_type === "group" && (
                                <span className="pc-chip pc-chip--info !text-[10px] !py-0">
                                  Group
                                </span>
                              )}
                              {c.is_archived && chatFilterType !== "archived" && (
                                <span className="pc-chip pc-chip--neutral !text-[10px] !py-0">
                                  Archived
                                </span>
                              )}
                              {c.notes && (
                                <span className="pc-chip pc-chip--warn !text-[10px] !py-0" title="Has private note">
                                  <StickyNote size={9} />
                                </span>
                              )}
                              <span
                                className={`inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-[10px] font-medium tabular-nums leading-none ${
                                  c.message_count > 0
                                    ? "bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-[var(--pc-text-muted)]"
                                    : "text-[var(--pc-text-muted)]/60"
                                }`}
                                title={`${c.message_count} ${c.message_count === 1 ? "message" : "messages"} downloaded in Echo mirror`}
                              >
                                {c.message_count} {c.message_count === 1 ? "msg" : "msgs"}
                              </span>
                            </div>
                          </div>
                        </div>
                      </a>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Detail Thread */}
            <section className="flex-1 min-w-0 flex flex-col bg-[var(--pc-surface)]">
              {!selectedChat ? (
                <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)] bg-[var(--pc-surface-subtle)]/40">
                  Select a chat to read captured messages.
                </div>
              ) : (() => {
                const participants = parseParticipantList(selectedChat.participant_names);
                const hasMeta = Boolean(
                  participants.length > 0 ||
                    selectedChat.description ||
                    selectedChat.jid ||
                    selectedChat.notes,
                );
                const headerSubtitle =
                  participants.length > 0
                    ? `${participants.slice(0, 5).join(", ")}${
                        participants.length > 5 ? ` … (${participants.length} participants)` : ""
                      }`
                    : selectedChat.description || "";
                return (
                  <>
                    {/* Compact WhatsApp-style single-bar header */}
                    <div className="px-4 py-2.5 border-b border-[var(--pc-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--pc-surface)]">
                      <button
                        type="button"
                        onClick={() => hasMeta && setShowChatInfo((v) => !v)}
                        className={`flex items-center gap-3 min-w-0 flex-1 text-left bg-transparent border-0 p-0 ${
                          hasMeta ? "cursor-pointer" : "cursor-default"
                        }`}
                        title={hasMeta ? "Click to toggle chat info & participants" : undefined}
                      >
                        <ChatAvatar
                          name={selectedChat.title || "?"}
                          src={selectedChat.avatar_data}
                          size={40}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <h2 className="text-sm font-semibold m-0 truncate text-[var(--pc-text)]">
                              {selectedChat.title}
                            </h2>
                            <span className="pc-chip pc-chip--accent !text-[10.5px] shrink-0">
                              {formatChatTypeLabel(selectedChat.chat_type)}
                            </span>
                            <span
                              className="pc-chip pc-chip--neutral !text-[10.5px] tabular-nums shrink-0"
                              title={`${selectedChat.message_count} ${selectedChat.message_count === 1 ? "message" : "messages"} downloaded in Echo mirror`}
                            >
                              {selectedChat.message_count}{" "}
                              {selectedChat.message_count === 1 ? "msg" : "msgs"}
                            </span>
                            {selectedChat.is_archived && (
                              <span className="pc-chip pc-chip--neutral !text-[10.5px] shrink-0">
                                Archived
                              </span>
                            )}
                          </div>
                          {headerSubtitle && (
                            <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 mt-0.5">
                              {headerSubtitle}
                            </p>
                          )}
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="inline-flex items-center">
                          <a
                            href={selectedChat.refresh_path || buildOpenWaHref("chat", selectedChat.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                            title="Open this chat in WhatsApp Web and automatically refresh the mirror"
                          >
                            <ExternalLink size={14} />
                            <span className="hidden sm:inline">WhatsApp</span>
                          </a>
                          <Help topic="whatsapp_refresh" />
                        </div>
                        {selectedChat.chat_type === "group" && (
                          <a
                            href={buildChatMembersHref(selectedChat.id)}
                            className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                            title="Open full group members directory with avatars & details"
                          >
                            <Users size={14} />
                            <span className="hidden sm:inline">
                              Members
                              {selectedChatMemberCount > 0 ? ` (${selectedChatMemberCount})` : ""}
                            </span>
                          </a>
                        )}
                        {selectedChatContactId && (
                          <a
                            href={buildContactsHref(selectedChatContactId)}
                            className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                            title="Open linked contact"
                          >
                            <Users size={14} />
                            <span className="hidden sm:inline">Contact</span>
                          </a>
                        )}
                        {hasMeta && (
                          <button
                            type="button"
                            className={`pc-btn pc-btn--sm ${
                              showChatInfo ? "pc-btn--primary" : "pc-btn--secondary"
                            }`}
                            onClick={() => setShowChatInfo((v) => !v)}
                            title="Toggle chat details & participants"
                          >
                            <Info size={14} />
                            <span className="hidden sm:inline">Info</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="pc-btn pc-btn--secondary pc-btn--sm"
                          onClick={() => {
                            setChatNoteDraft(selectedChat.notes || "");
                            setEditingChatNote(true);
                          }}
                        >
                          <StickyNote size={14} />
                          <span className="hidden sm:inline">
                            {selectedChat.notes ? "Edit note" : "Add note"}
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* Collapsible Chat Info Drawer (keeps message canvas spacious!) */}
                    {showChatInfo && hasMeta && (
                      <div className="px-4 py-3 border-b border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/70 max-h-56 overflow-y-auto space-y-2.5 text-xs shrink-0">
                        {selectedChat.notes && (
                          <div className="bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] rounded-md px-2.5 py-1.5">
                            <strong>Private note:</strong> {selectedChat.notes}
                          </div>
                        )}
                        {selectedChat.description && (
                          <div>
                            <div className="font-semibold text-[var(--pc-text-muted)] uppercase tracking-wider text-[10px] mb-0.5">
                              Description
                            </div>
                            <p className="m-0 text-[var(--pc-text)] whitespace-pre-wrap">
                              {selectedChat.description}
                            </p>
                          </div>
                        )}
                        {participants.length > 0 && (
                          <div>
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <span className="font-semibold text-[var(--pc-text-muted)] uppercase tracking-wider text-[10px]">
                                Participants ({Math.max(participants.length, selectedChatMemberCount)})
                              </span>
                              <a
                                href={buildChatMembersHref(selectedChat.id)}
                                className="text-[11px] font-medium text-[var(--pc-accent)] no-underline hover:underline"
                              >
                                View full directory →
                              </a>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {participants.map((p, i) => (
                                <a
                                  key={`${p}-${i}`}
                                  href={buildChatMembersHref(
                                    selectedChat.id,
                                    "all",
                                    p.replace(/^~+\s*/, ""),
                                  )}
                                  className="px-2 py-0.5 rounded-full bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] text-[var(--pc-text)] no-underline hover:border-[var(--pc-accent)]"
                                >
                                  {p}
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {selectedChat.jid && (
                          <div className="text-[11px] font-mono text-[var(--pc-text-muted)]">
                            JID: {selectedChat.jid}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Compact private note strip when Info panel is closed */}
                    {!showChatInfo && selectedChat.notes && (
                      <div className="px-4 py-1.5 border-b border-[var(--pc-border)] bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] text-xs flex items-center justify-between gap-2 shrink-0">
                        <span className="truncate">
                          <strong>Note:</strong> {selectedChat.notes}
                        </span>
                        <button
                          type="button"
                          className="text-[11px] underline bg-transparent border-0 text-current cursor-pointer shrink-0"
                          onClick={() => {
                            setChatNoteDraft(selectedChat.notes || "");
                            setEditingChatNote(true);
                          }}
                        >
                          Edit
                        </button>
                      </div>
                    )}

                    {/* Message Thread Canvas */}
                    <div className="relative flex-1 min-h-0 flex flex-col">
                      <div
                        ref={threadScrollRef}
                        onWheel={(e) => {
                          if (e.deltaY < 0) stickToBottomRef.current = false;
                        }}
                        onScroll={(e) => {
                          const el = e.currentTarget;
                          const distFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
                          setChatScrolledUp(distFromBottom > 140);
                          if (el.scrollTop < lastThreadScrollTopRef.current - 4 && distFromBottom > 40) {
                            stickToBottomRef.current = false;
                          } else if (distFromBottom <= 8) {
                            stickToBottomRef.current = true;
                          }
                          lastThreadScrollTopRef.current = el.scrollTop;
                          if (el.scrollTop < 48 && chatHasMore && !loadingOlder && !loadingChat) {
                            void loadOlderMessages();
                          }
                        }}
                        className="flex-1 overflow-y-auto px-4 md:px-6 py-4 bg-[var(--pc-surface-subtle)]/55"
                      >
                        <div ref={threadContentRef} className="space-y-2">
                        {!loadingChat && chatHasMore && (
                          <div className="flex justify-center pb-2">
                            <button
                              type="button"
                              disabled={loadingOlder}
                              onClick={() => void loadOlderMessages()}
                              className="pc-btn pc-btn--secondary pc-btn--sm text-xs"
                            >
                              <ChevronUp size={14} />
                              {loadingOlder ? "Loading older…" : "Load older messages"}
                            </button>
                          </div>
                        )}
                        {loadingChat ? (
                        <p className="text-sm text-[var(--pc-text-muted)] text-center py-8 m-0">
                          Loading messages…
                        </p>
                      ) : chatMessages.length === 0 ? (
                        <p className="text-sm text-[var(--pc-text-muted)] text-center py-8 m-0">
                          No messages captured in this chat yet. Open the conversation on WhatsApp Web
                          or import its <code>.txt</code> export.
                        </p>
                      ) : (
                        chatMessages.map((m, idx) => {
                          const prevDay = idx > 0 ? messageDayKey(chatMessages[idx - 1].sent_at) : "";
                          const curDay = messageDayKey(m.sent_at);
                          const showDivider = Boolean(curDay) && curDay !== prevDay;
                          const emojiOnly = !m.media_type && Boolean(m.body) && isEmojiOnlyText(m.body);
                          const isGroupChat = selectedChat.chat_type === "group";
                          const hasThumb = Boolean(m.media_thumb_data);
                          const isHighlighted = Boolean(highlightedMessageId) && m.id === highlightedMessageId;
                          return (
                            <div key={m.id} data-msg-id={m.id} className="space-y-2">
                              {showDivider && (
                                <div className="flex justify-center py-1.5">
                                  <span className="px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[var(--pc-text-muted)] shadow-xs">
                                    {formatDateDividerLabel(m.sent_at)}
                                  </span>
                                </div>
                              )}
                              <div className={`flex ${m.is_from_me ? "justify-end" : "justify-start"}`}>
                                <div
                                  key={isHighlighted ? `hl-${m.id}-${highlightedMessageId}` : m.id}
                                  className={`max-w-[78%] rounded-xl px-3.5 py-2 border text-sm space-y-1 shadow-2xs transition-shadow ${
                                    m.is_from_me
                                      ? "bg-[var(--pc-accent-soft)] border-[var(--pc-accent)]/25 rounded-tr-sm"
                                      : "bg-[var(--pc-surface)] border-[var(--pc-border)] rounded-tl-sm"
                                  } ${isHighlighted ? "echo-msg-highlight" : ""}`}
                                >
                                  {isGroupChat && !m.is_from_me && m.sender_name && (
                                    <div
                                      className="text-[11.5px] font-semibold leading-tight"
                                      style={{ color: senderColorFor(m.sender_name) }}
                                    >
                                      {m.sender_contact_id ? (
                                        <a
                                          href={buildContactsHref(m.sender_contact_id)}
                                          className="no-underline hover:underline"
                                          style={{ color: senderColorFor(m.sender_name) }}
                                        >
                                          {m.sender_name}
                                        </a>
                                      ) : (
                                        m.sender_name
                                      )}
                                    </div>
                                  )}
                                  {m.quoted_body && (
                                    <div className="border-l-2 border-[var(--pc-accent)] pl-2 py-0.5 text-xs text-[var(--pc-text-muted)] bg-[var(--pc-surface-subtle)] rounded-r">
                                      {m.quoted_sender && (
                                        <div className="font-medium text-[var(--pc-text)]">
                                          {m.quoted_sender}
                                        </div>
                                      )}
                                      <div className="line-clamp-2">{m.quoted_body}</div>
                                    </div>
                                  )}
                                  {hasThumb && (
                                    <MessageMediaThumb
                                      src={m.media_thumb_data}
                                      alt={m.body || "Photo"}
                                      onLoaded={pinThreadToBottom}
                                      onZoom={setLightboxUrl}
                                    />
                                  )}
                                  {m.media_type === "document" ? (
                                    <div className="flex items-center gap-2.5 rounded-lg bg-[var(--pc-surface-subtle)] px-2.5 py-2 border border-[var(--pc-border)]">
                                      <FileText size={18} className="text-[var(--pc-danger)] shrink-0" />
                                      <div className="min-w-0">
                                        <div className="text-xs font-medium text-[var(--pc-text)] break-words">
                                          {m.body || "Document"}
                                        </div>
                                        <div className="text-[10px] uppercase tracking-wide text-[var(--pc-text-muted)]">
                                          Document
                                        </div>
                                      </div>
                                    </div>
                                  ) : m.media_type === "call" ? (() => {
                                    const [callTitle, ...callMetaParts] = (m.body || "Call").split(" · ");
                                    const callMeta = callMetaParts.join(" · ");
                                    const isVideoCall = /video/i.test(callTitle);
                                    return (
                                      <div className="flex items-center gap-2.5 rounded-lg bg-[var(--pc-surface)]/80 px-2.5 py-2 border border-[var(--pc-border)] min-w-[170px]">
                                        <span className="w-8 h-8 rounded-full bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] inline-flex items-center justify-center shrink-0 text-[var(--pc-text)]">
                                          {isVideoCall ? <Video size={15} /> : <Phone size={15} />}
                                        </span>
                                        <div className="min-w-0">
                                          <div className="text-xs font-semibold text-[var(--pc-text)]">
                                            {callTitle}
                                          </div>
                                          {callMeta && (
                                            <div className="text-[11px] text-[var(--pc-text-muted)]">
                                              {callMeta}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })() : (
                                    <>
                                      {m.media_type && !hasThumb && (
                                        <span className="pc-chip pc-chip--neutral uppercase">
                                          {m.media_type}
                                        </span>
                                      )}
                                      {m.body && (
                                        <p
                                          className={`m-0 whitespace-pre-wrap break-words ${
                                            emojiOnly ? "text-3xl leading-none py-0.5" : "leading-relaxed"
                                          }`}
                                        >
                                          {renderLinkifiedText(m.body)}
                                        </p>
                                      )}
                                    </>
                                  )}
                                  <div className="flex items-center justify-end gap-1.5 text-[10.5px] text-[var(--pc-text-muted)] pt-0.5">
                                    <a
                                      href={m.refresh_path || buildOpenWaHref("message", m.id)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-inherit opacity-55 hover:opacity-100 hover:text-[var(--pc-accent)] no-underline inline-flex items-center"
                                      title="Open in WhatsApp Web & refresh this chat"
                                      aria-label="Open in WhatsApp Web and refresh"
                                    >
                                      <ExternalLink size={10} />
                                    </a>
                                    <a
                                      href={buildChatHref(selectedChat.id, chatFilterType, chatQuery, m.id)}
                                      className="text-inherit no-underline hover:underline"
                                      title={`${formatDateTime(m.sent_at)} — permalink to this message`}
                                    >
                                      {formatBubbleClock(m.sent_at)}
                                    </a>
                                    {m.is_from_me && (
                                      <span
                                        className="text-[var(--pc-accent)] font-semibold"
                                        aria-label="Sent by you"
                                      >
                                        ✓✓
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                        </div>
                      </div>
                      {chatScrolledUp && chatMessages.length > 0 && (
                        <button
                          type="button"
                          onClick={() => scrollChatToBottom(true)}
                          aria-label="Jump to latest message"
                          className="absolute bottom-3 right-4 pc-btn pc-btn--primary pc-btn--sm shadow-md rounded-full"
                        >
                          <ArrowDown size={14} />
                          Latest
                        </button>
                      )}
                    </div>
                  </>
                );
              })()}
            </section>
          </div>
          </div>
        )}

        {/* CONTACTS TAB */}
        {tab === "contacts" && (
          <div className="space-y-4">
            <PageExplainer id={helpIds.page("contacts")} topic="contacts" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-semibold m-0 inline-flex items-center">
                  Contacts
                  <Help topic="contacts" />
                </h1>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  Captured WhatsApp contacts, phone numbers, bios, and your private annotations.
                </p>
              </div>
              <div className="relative w-full sm:w-72">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                />
                <input
                  type="search"
                  value={contactQuery}
                  onChange={(e) => setContactQuery(e.target.value)}
                  placeholder="Search contacts…"
                  className="pc-input !pl-8"
                />
              </div>
            </div>

            {contacts.length === 0 ? (
              <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                No contacts found yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {contacts.map((c) => (
                  <a
                    key={c.id}
                    href={buildContactsHref(c.id, contactQuery)}
                    className="pc-card p-4 text-left space-y-2 hover:border-[var(--pc-accent)] transition-colors no-underline text-inherit block"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ChatAvatar
                          name={c.full_name || c.push_name || c.phone || "?"}
                          src={c.avatar_data}
                          size={38}
                        />
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold m-0 truncate text-[var(--pc-text)]">
                            {c.full_name || c.push_name || c.phone || c.jid || "Unnamed Contact"}
                          </h3>
                          {c.push_name && c.push_name !== c.full_name && (
                            <p className="text-xs text-[var(--pc-text-muted)] m-0 truncate">
                              ~{c.push_name}
                            </p>
                          )}
                        </div>
                      </div>
                      {c.notes && (
                        <span className="pc-chip pc-chip--warn shrink-0">
                          <StickyNote size={10} /> Note
                        </span>
                      )}
                    </div>
                    {c.phone && (
                      <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">{c.phone}</p>
                    )}
                    {c.about && (
                      <p className="text-xs text-[var(--pc-text-muted)] m-0 line-clamp-2">
                        {c.about}
                      </p>
                    )}
                    <p className="text-[11px] text-[var(--pc-text-muted)] m-0 pt-1">
                      Last seen {formatShortTime(c.last_seen_at)}
                    </p>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MESSAGES TAB */}
        {tab === "messages" && (
          <div className="space-y-4">
            <PageExplainer id={helpIds.page("messages")} topic="messages" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-semibold m-0 inline-flex items-center">
                  Messages
                  <Help topic="messages" />
                </h1>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  Chronological stream across all captured WhatsApp chats.
                </p>
              </div>
              <div className="relative w-full sm:w-80">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] pointer-events-none"
                />
                <input
                  type="search"
                  value={messageQuery}
                  onChange={(e) => setMessageQuery(e.target.value)}
                  placeholder="Filter messages or senders…"
                  className="pc-input !pl-8"
                />
              </div>
            </div>

            {messages.length === 0 ? (
              <div className="pc-card p-8 text-center text-sm text-[var(--pc-text-muted)]">
                No messages match your filter.
              </div>
            ) : (
              <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
                {messages.map((m) => (
                  <article key={m.id} className="p-4 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 flex-wrap">
                        <a
                          href={buildChatHref(m.chat_id, "all", "", m.id)}
                          className="pc-chip pc-chip--accent no-underline"
                        >
                          {m.chat_title || "Chat"}
                        </a>
                        {m.sender_contact_id && !m.is_from_me ? (
                          <a
                            href={buildContactsHref(m.sender_contact_id)}
                            className="font-semibold text-[var(--pc-text)] no-underline hover:underline"
                          >
                            {m.sender_name || "Contact"}
                          </a>
                        ) : (
                          <span className="font-semibold text-[var(--pc-text)]">
                            {m.is_from_me ? m.sender_name || "You" : m.sender_name || "Contact"}
                          </span>
                        )}
                        {m.is_from_me && <span className="pc-chip pc-chip--neutral">You</span>}
                        {m.media_type && (
                          <span className="pc-chip pc-chip--info uppercase">{m.media_type}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5">
                        <a
                          href={m.refresh_path || buildOpenWaHref("message", m.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] no-underline"
                          title="Open in WhatsApp Web & queue an automatic mirror refresh"
                        >
                          <ExternalLink size={11} />
                          WhatsApp
                        </a>
                        <a
                          href={buildChatHref(m.chat_id, "all", "", m.id)}
                          className="text-[var(--pc-text-muted)] no-underline hover:underline"
                          title="Open message in chat"
                        >
                          {formatDateTime(m.sent_at)}
                        </a>
                      </div>
                    </div>
                    {m.quoted_body && (
                      <div className="border-l-2 border-[var(--pc-accent)] pl-2.5 text-xs text-[var(--pc-text-muted)]">
                        {m.quoted_sender ? `${m.quoted_sender}: ` : ""}
                        {m.quoted_body}
                      </div>
                    )}
                    <p className="text-sm m-0 whitespace-pre-wrap break-words leading-relaxed">
                      {m.body || `[${m.media_type || "media"}]`}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* CHAT EXPORT TAB */}
        {tab === "export" && (
          <div className="space-y-5">
            <PageExplainer id={helpIds.page("export")} topic="export" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <section className="lg:col-span-7 pc-card p-6 space-y-5">
              <div>
                <h1 className="text-lg font-semibold m-0 inline-flex items-center">
                  Import Official WhatsApp Chat Export
                  <Help topic="export" />
                </h1>
                <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
                  Upload a <code>.txt</code> file exported from WhatsApp (iOS or Android). Imports
                  merge idempotently into existing chats and deduplicate against DOM captures.
                </p>
              </div>

              <form onSubmit={onImportSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                    WhatsApp export file (.txt)
                  </label>
                  <input
                    type="file"
                    accept=".txt,text/plain"
                    required
                    onChange={(e) => setExportFile(e.target.files?.[0] || null)}
                    className="pc-input file:mr-3 file:rounded-md file:border-0 file:bg-[var(--pc-accent-soft)] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-[var(--pc-accent)]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                      Chat title (optional)
                    </label>
                    <input
                      type="text"
                      value={exportTitle}
                      onChange={(e) => setExportTitle(e.target.value)}
                      placeholder="Auto-inferred from filename"
                      className="pc-input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                      Your display name in export (optional)
                    </label>
                    <input
                      type="text"
                      value={exportMyName}
                      onChange={(e) => setExportMyName(e.target.value)}
                      placeholder="Marks your messages as outgoing"
                      className="pc-input"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={importing || !exportFile}
                  className="pc-btn pc-btn--primary"
                >
                  <Upload size={15} />
                  {importing ? "Importing…" : "Import Chat Export"}
                </button>
              </form>

              {importResult && (
                <div className="rounded-lg border border-[var(--pc-accent)]/30 bg-[var(--pc-accent-soft)] p-4 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-[var(--pc-accent)] flex items-center gap-2">
                      <FileText size={15} />
                      Imported &ldquo;{importResult.chat_title}&rdquo; ({importResult.chat_type})
                    </div>
                    <a
                      href={buildChatHref("", "all", importResult.chat_title)}
                      className="pc-btn pc-btn--secondary pc-btn--sm no-underline shrink-0"
                    >
                      View in Chats
                    </a>
                  </div>
                  <p className="text-xs text-[var(--pc-text)] m-0">
                    Parsed {importResult.parsed_messages} messages · upserted{" "}
                    <strong>{importResult.ingest.messages_upserted}</strong> · skipped{" "}
                    {importResult.ingest.items_skipped} duplicates · ignored{" "}
                    {importResult.system_skipped} system notices.
                  </p>
                </div>
              )}
            </section>

            <aside className="lg:col-span-5 pc-card p-6 space-y-3">
              <h2 className="text-base font-semibold m-0">How to export a chat from WhatsApp</h2>
              <ol className="text-sm text-[var(--pc-text-muted)] space-y-2 pl-5 m-0 leading-relaxed">
                <li>
                  <strong>iOS:</strong> Open the chat → tap the contact/group name →{" "}
                  <strong>Export Chat</strong> → <strong>Without Media</strong> → unzip the archive
                  and upload <code>_chat.txt</code> (set Chat Title if named <code>_chat.txt</code>).
                </li>
                <li>
                  <strong>Android:</strong> Open the chat → tap <strong>⋮</strong> →{" "}
                  <strong>More</strong> → <strong>Export chat</strong> →{" "}
                  <strong>Without media</strong> → upload <code>WhatsApp Chat with ….txt</code>.
                </li>
                <li>
                  Supports 24h EU/international dates, 12h US AM/PM dates, multi-line messages, and
                  automatically strips encryption system notices.
                </li>
              </ol>
            </aside>
          </div>
          </div>
        )}

        {/* CHROME & MCP TAB */}
        {tab === "connect" && (
          <div className="space-y-5">
            <PageExplainer id={helpIds.page("connect")} topic="connect" />
            {/* MCP Endpoint */}
            <section className="pc-card p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold m-0 inline-flex items-center">
                    Remote MCP Server
                    <Help topic="mcp" />
                  </h2>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
                    Connect Claude, Cursor, ChatGPT, or any MCP-compatible assistant to search and
                    query your WhatsApp archive using OAuth.
                  </p>
                </div>
                <span className="pc-chip pc-chip--accent">
                  <Shield size={11} /> OAuth 2.1 + PKCE
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs">
                  {origin}/mcp
                </code>
                <CopyButton value={`${origin}/mcp`} label="Copy MCP URL" />
              </div>

              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Available tools: <code>echo_read</code>, <code>echo_write</code>,{" "}
                <code>echo_search</code>, <code>echo_schema</code>, <code>echo_query</code>.
              </p>

              <form onSubmit={onSaveRedirects} className="space-y-2 pt-2 border-t border-[var(--pc-border)]">
                <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                  MCP OAuth Redirect URI Exceptions (one URL per line, optional)
                </label>
                <textarea
                  rows={2}
                  value={redirectExceptionsText}
                  onChange={(e) => setRedirectExceptionsText(e.target.value)}
                  placeholder="https://claude.ai/api/mcp/auth_callback"
                  className="pc-textarea font-mono text-xs"
                />
                <div className="flex items-center gap-2">
                  <button type="submit" className="pc-btn pc-btn--secondary pc-btn--sm">
                    Save redirect exceptions
                  </button>
                  {savedRedirects && (
                    <span className="text-xs text-[var(--pc-accent)]">Saved</span>
                  )}
                </div>
              </form>
            </section>

            {/* Ingest Tokens */}
            <section className="pc-card p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold m-0 inline-flex items-center">
                  Write-Only Chrome Ingest Tokens
                  <Help topic="ingest_tokens" />
                </h2>
                <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
                  Tokens (<code>echo_ing_…</code>) can only push passive captures to{" "}
                  <code>/api/ingest/batch</code>, test <code>/api/ingest/ping</code>, and fetch
                  PII-free hash queues from <code>/api/ingest/enrichment-queue</code> for opt-in
                  Autopilot. They cannot read your archive, run SQL, or appear in backups.
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[var(--pc-text-muted)]">
                  Server URL (for Chrome Extension)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] text-xs text-[var(--pc-accent)] font-mono truncate">
                    {origin}
                  </code>
                  <CopyButton value={origin} label="Copy URL" />
                </div>
              </div>

              <form onSubmit={onCreateToken} className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={newTokenLabel}
                  onChange={(e) => setNewTokenLabel(e.target.value)}
                  placeholder="Token label (e.g. Work Chrome)"
                  className="pc-input flex-1 min-w-[200px]"
                />
                <button type="submit" className="pc-btn pc-btn--primary">
                  <Plus size={15} />
                  Generate Ingest Token
                </button>
              </form>

              {mintedToken && (
                <div className="rounded-lg border border-[var(--pc-accent)]/40 bg-[var(--pc-accent-soft)] p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-xs text-[var(--pc-accent)]">
                      New token for &ldquo;{mintedToken.label}&rdquo; — copy now, shown once!
                    </strong>
                    <button
                      type="button"
                      className="pc-btn pc-btn--ghost pc-btn--icon"
                      onClick={() => setMintedToken(null)}
                      aria-label="Close"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="flex-1 min-w-[220px] px-3 py-2 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-xs break-all">
                      {mintedToken.value}
                    </code>
                    <CopyButton value={mintedToken.value} label="Copy token" />
                  </div>
                </div>
              )}

              {tokens.length === 0 ? (
                <p className="text-sm text-[var(--pc-text-muted)] m-0">
                  No ingest tokens yet. Generate one above for the Chrome extension.
                </p>
              ) : (
                <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
                  {tokens.map((tok) => (
                    <div
                      key={tok.id}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[var(--pc-surface)]"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">{tok.label}</span>
                          <span
                            className={`pc-chip ${
                              tok.active ? "pc-chip--accent" : "pc-chip--danger"
                            }`}
                          >
                            {tok.active ? "Active" : "Revoked"}
                          </span>
                        </div>
                        <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">
                          {tok.token_prefix}… ·{" "}
                          {tok.last_used_at
                            ? `Last used ${formatDateTime(tok.last_used_at)}`
                            : "Never used"}
                        </p>
                      </div>
                      {tok.active && (
                        <button
                          type="button"
                          className="pc-btn pc-btn--danger-soft pc-btn--sm"
                          onClick={() => void onRevokeToken(tok.id)}
                        >
                          <Trash2 size={13} />
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Chrome Extension Setup */}
            <section className="pc-card p-6 space-y-3">
              <h2 className="text-base font-semibold m-0 inline-flex items-center">
                Passive Chrome Extension Setup
                <Help topic="autopilot" />
              </h2>
              <ol className="text-sm text-[var(--pc-text-muted)] space-y-2 pl-5 m-0 leading-relaxed">
                <li>
                  Build the extension (<code>make ext</code>) and open{" "}
                  <code>chrome://extensions</code> with <strong>Developer mode</strong> enabled.
                </li>
                <li>
                  Click <strong>Load unpacked</strong> and select the <code>extension/dist</code>{" "}
                  folder.
                </li>
                <li>
                  Click the PocketContext Echo icon, paste your Server URL (<code>{origin}</code>)
                  and an active <code>echo_ing_…</code> token, then click{" "}
                  <strong>Test connection</strong>.
                </li>
                <li>
                  Use <code>https://web.whatsapp.com</code> normally for 100% passive capture, or
                  start read-only <strong>Autopilot</strong> (Start / Stop, full speed) from the
                  extension popup with unread-chat protection and automatic circuit breakers.
                </li>
              </ol>
            </section>
          </div>
        )}

        {/* GUIDE TAB (Stock PocketContext Plain-Language Help Reference) */}
        {tab === "guide" && (() => {
          const focusTopic = route.guideTopic;
          const quickSteps = [
            {
              step: "1",
              title: "Connect Chrome once",
              detail:
                "Open Chrome & MCP, create a write-only Ingest Token, and paste your Server URL + token into the Echo Chrome extension.",
              href: "#/connect",
              cta: "Chrome & MCP",
            },
            {
              step: "2",
              title: "Browse or run Autopilot",
              detail:
                "Use WhatsApp Web normally for automatic passive capture—or click Chats, Archived, or This chat in the extension to catch up fast.",
              href: "#/chats",
              cta: "Open Chats",
            },
            {
              step: "3",
              title: "Search & refresh anytime",
              detail:
                "Find any message, contact, or group member instantly. If you ever want fresh data, click any WhatsApp link to auto-refresh.",
              href: "#/",
              cta: "Overview & Search",
            },
            {
              step: "4",
              title: "Connect AI or back up",
              detail:
                "Copy your MCP URL into Claude, ChatGPT, or Cursor to ask questions over your history, or click Backup anytime for a clean ZIP.",
              href: "#/connect",
              cta: "AI Setup",
            },
          ];
          const groups: Array<{
            id: "workspace" | "whatsapp" | "setup";
            title: string;
            subtitle: string;
          }> = [
            {
              id: "workspace",
              title: "Workspace, Search & Contacts",
              subtitle:
                "Where everything lives in Echo and how to search messages, inspect contacts, and keep private notes.",
            },
            {
              id: "whatsapp",
              title: "WhatsApp Mirror, Autopilot & Live Refresh",
              subtitle:
                "How Echo mirrors your chats, archived conversations, group members, and triggers instant refreshes on WhatsApp Web.",
            },
            {
              id: "setup",
              title: "Setup, .txt Exports, AI Assistants & Backups",
              subtitle:
                "Connecting Chrome, importing official phone chat exports, using Remote MCP, and saving portable backups.",
            },
          ];
          return (
            <div className="space-y-6">
              <div className="pc-card p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 max-w-2xl">
                  <div className="flex items-center gap-2 text-base font-semibold text-[var(--pc-text)]">
                    <BookOpen className="h-4 w-4 text-[var(--pc-accent)]" />
                    PocketContext Echo Guide
                  </div>
                  <p className="text-xs sm:text-sm text-[var(--pc-text-muted)] m-0 leading-relaxed">
                    Plain-language guide to every page, button, and workflow—no technical background
                    needed. Click any <strong>?</strong> button anywhere in Echo (including the top
                    bar) to see where you are and what to do next.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {helpResetNotice && (
                    <span className="text-xs text-[var(--pc-accent)] font-medium">
                      Help tips restored
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      showAllHelp();
                      setHelpResetNotice(true);
                      window.setTimeout(() => setHelpResetNotice(false), 2400);
                    }}
                    className="pc-btn pc-btn--secondary pc-btn--sm"
                  >
                    <RotateCcw size={13} />
                    Show all help tips again
                  </button>
                </div>
              </div>

              <section className="space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
                    How Echo works in 4 simple steps
                  </h2>
                  <p className="text-xs text-[var(--pc-text-muted)] mt-0.5 m-0">
                    New here? Follow these steps once and your WhatsApp archive stays searchable
                    automatically.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {quickSteps.map((s) => (
                    <div key={s.step} className="pc-card p-4 flex flex-col justify-between gap-3">
                      <div className="space-y-1.5">
                        <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] text-xs font-semibold">
                          {s.step}
                        </span>
                        <h3 className="text-sm font-semibold text-[var(--pc-text)] m-0">
                          {s.title}
                        </h3>
                        <p className="text-xs text-[var(--pc-text-muted)] leading-relaxed m-0">
                          {s.detail}
                        </p>
                      </div>
                      <a
                        href={s.href}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline w-fit"
                      >
                        {s.cta}
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                    </div>
                  ))}
                </div>
              </section>

              {groups.map((grp) => {
                const entries = (
                  Object.entries(helpContent) as Array<
                    [HelpTopic, (typeof helpContent)[HelpTopic]]
                  >
                ).filter(([, entry]) => entry.section === grp.id);
                return (
                  <section key={grp.id} className="space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
                        {grp.title}
                      </h2>
                      <p className="text-xs text-[var(--pc-text-muted)] mt-0.5 m-0">
                        {grp.subtitle}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {entries.map(([key, entry]) => {
                        const highlighted = focusTopic === key;
                        return (
                          <article
                            key={key}
                            id={`guide-${key}`}
                            className={`pc-card p-4 flex flex-col justify-between gap-2.5 transition-colors ${
                              highlighted
                                ? "border-[var(--pc-accent)] ring-2 ring-[var(--pc-accent)]/20 bg-[var(--pc-accent-soft)]/25"
                                : ""
                            }`}
                          >
                            <div className="space-y-1.5">
                              <div className="text-sm font-semibold text-[var(--pc-text)]">
                                {entry.name}
                              </div>
                              <p className="text-xs text-[var(--pc-text)] leading-relaxed m-0">
                                {entry.what}
                              </p>
                              <p className="text-xs text-[var(--pc-text-muted)] leading-relaxed m-0">
                                {entry.action}
                              </p>
                            </div>
                            {entry.href && (
                              <a
                                href={entry.href}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pc-accent)] hover:underline no-underline w-fit"
                              >
                                {entry.hrefLabel || "Open"}
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </a>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          );
        })()}
          </div>
        </main>
      </div>

      {/* Backup & Restore Modal */}
      <BackupRestoreModal
        open={backupModalOpen}
        onClose={() => setBackupModalOpen(false)}
        onRestored={() => {
          setRestoreSeq((n) => n + 1);
          setSelectedChat(null);
          setSelectedChatContactId("");
          setSelectedChatMemberCount(0);
          setChatMessages([]);
          setContactDetail(null);
          setQuickSearchRes(null);
          void loadOverview().catch(() => {});
          if (tab === "chats") void loadChats().catch(() => {});
          else if (tab === "contacts") void loadContacts().catch(() => {});
          else if (tab === "messages") void loadMessages().catch(() => {});
          else if (tab === "connect") void loadConnect().catch(() => {});
        }}
      />

      {/* Image Lightbox (CSP-safe blob: ObjectURL) */}
      {lightboxUrl && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setLightboxUrl("")}
        >
          <div className="relative max-w-[92vw] max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxUrl("")}
              aria-label="Close preview"
              className="absolute -top-3 -right-3 pc-btn pc-btn--secondary pc-btn--icon rounded-full shadow-md"
            >
              <X size={16} />
            </button>
            <img
              src={lightboxUrl}
              alt="Captured WhatsApp media"
              className="block max-w-[92vw] max-h-[88vh] rounded-xl shadow-2xl object-contain bg-[var(--pc-surface)]"
            />
          </div>
        </div>
      )}

      {/* Edit Chat Note Dialog */}
      {editingChatNote && selectedChat && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Edit chat note"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingChatNote(false);
          }}
        >
          <div className="pc-dialog-content space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold m-0">Private Note — {selectedChat.title}</h3>
              <button
                type="button"
                className="pc-btn pc-btn--ghost pc-btn--icon"
                onClick={() => setEditingChatNote(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={saveChatNote} className="space-y-4">
              <textarea
                rows={5}
                value={chatNoteDraft}
                onChange={(e) => setChatNoteDraft(e.target.value)}
                placeholder="Your private notes about this chat (searchable via FTS5 & MCP)…"
                className="pc-textarea"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="pc-btn pc-btn--secondary"
                  onClick={() => setEditingChatNote(false)}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingNote} className="pc-btn pc-btn--primary">
                  {savingNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Contact Detail Modal (URL-driven via #/contacts/<id>) */}
      {contactDetail && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Contact detail"
          onClick={(e) => {
            if (e.target === e.currentTarget) navigateHash(buildContactsHref("", contactQuery));
          }}
        >
          <div className="pc-dialog-content space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <ChatAvatar
                  name={
                    contactDetail.contact.full_name ||
                    contactDetail.contact.push_name ||
                    contactDetail.contact.phone ||
                    "?"
                  }
                  src={contactDetail.contact.avatar_data}
                  size={44}
                />
                <div className="min-w-0">
                  <h3 className="text-base font-semibold m-0 truncate">
                    {contactDetail.contact.full_name ||
                      contactDetail.contact.push_name ||
                      contactDetail.contact.phone ||
                      "Contact"}
                  </h3>
                  {contactDetail.contact.push_name &&
                    contactDetail.contact.push_name !== contactDetail.contact.full_name && (
                      <p className="text-xs text-[var(--pc-text-muted)] m-0">
                        ~{contactDetail.contact.push_name}
                      </p>
                    )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={
                    contactDetail.contact.refresh_path ||
                    buildOpenWaHref("contact", contactDetail.contact.id)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                  title="Open in WhatsApp Web and queue an automatic mirror refresh"
                >
                  <ExternalLink size={14} />
                  WhatsApp
                </a>
                {contactDetail.dm_chat_id && (
                  <a
                    href={buildChatHref(contactDetail.dm_chat_id)}
                    className="pc-btn pc-btn--secondary pc-btn--sm no-underline"
                  >
                    <MessagesSquare size={14} />
                    Open chat
                  </a>
                )}
                <button
                  type="button"
                  className="pc-btn pc-btn--ghost pc-btn--icon"
                  onClick={() => navigateHash(buildContactsHref("", contactQuery))}
                  aria-label="Close"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs m-0">
              {contactDetail.contact.phone && (
                <div>
                  <dt className="text-[var(--pc-text-muted)]">Phone</dt>
                  <dd className="font-mono m-0 mt-0.5">{contactDetail.contact.phone}</dd>
                </div>
              )}
              {contactDetail.contact.jid && (
                <div>
                  <dt className="text-[var(--pc-text-muted)]">JID</dt>
                  <dd className="font-mono m-0 mt-0.5">{contactDetail.contact.jid}</dd>
                </div>
              )}
              {contactDetail.contact.about && (
                <div className="sm:col-span-2">
                  <dt className="text-[var(--pc-text-muted)]">About</dt>
                  <dd className="m-0 mt-0.5">{contactDetail.contact.about}</dd>
                </div>
              )}
            </dl>

            <form onSubmit={saveContactNote} className="space-y-2.5">
              <label className="block text-xs font-medium text-[var(--pc-text-muted)]">
                Private note
              </label>
              <textarea
                rows={3}
                value={contactNoteDraft}
                onChange={(e) => setContactNoteDraft(e.target.value)}
                placeholder="Private context about this contact…"
                className="pc-textarea"
              />
              <div className="flex justify-end">
                <button type="submit" disabled={savingNote} className="pc-btn pc-btn--primary pc-btn--sm">
                  {savingNote ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>

            <div className="space-y-2 pt-2 border-t border-[var(--pc-border)]">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)] m-0">
                Recent Messages ({contactDetail.total_messages})
              </h4>
              {contactDetail.messages.length === 0 ? (
                <p className="text-xs text-[var(--pc-text-muted)] m-0">No messages recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {contactDetail.messages.map((m) => (
                    <a
                      key={m.id}
                      href={buildChatHref(m.chat_id, "all", "", m.id)}
                      className="block rounded-lg p-2.5 bg-[var(--pc-surface-subtle)] border border-transparent hover:border-[var(--pc-accent)]/50 transition-colors text-xs space-y-1 no-underline text-inherit"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--pc-text-muted)]">
                        <span className="font-medium text-[var(--pc-accent)]">
                          Open chat ({m.chat_title || "Chat"})
                        </span>
                        <span>{formatDateTime(m.sent_at)}</span>
                      </div>
                      <p className="m-0 whitespace-pre-wrap break-words text-[var(--pc-text)]">
                        {m.body || `[${m.media_type}]`}
                      </p>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
