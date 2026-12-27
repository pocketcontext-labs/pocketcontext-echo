import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Download,
  FileText,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  MessagesSquare,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Shield,
  StickyNote,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type EchoChat,
  type EchoContact,
  type EchoMessage,
  type EchoTokenMeta,
  type ImportChatResponse,
  type SearchHit,
  type StatsOverview,
} from "./api";
import Brand from "./Brand";
import SignIn from "./SignIn";
import { isSigninHash, oauthTargetFromHash } from "./oauthReturn";
import { useColorScheme } from "./theme";

type TabId = "overview" | "chats" | "contacts" | "messages" | "export" | "connect";

function parseTabFromHash(hash: string): TabId {
  const clean = hash.replace(/^#\/?/, "").split("?")[0].toLowerCase();
  if (clean === "chats") return "chats";
  if (clean === "contacts") return "contacts";
  if (clean === "messages") return "messages";
  if (clean === "export") return "export";
  if (clean === "connect") return "connect";
  return "overview";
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
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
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
  const [tab, setTab] = useState<TabId>(() =>
    typeof window !== "undefined" ? parseTabFromHash(window.location.hash) : "overview",
  );
  const [bannerError, setBannerError] = useState("");

  // Overview state
  const [stats, setStats] = useState<StatsOverview | null>(null);
  const [searchIndex, setSearchIndex] = useState<"messages" | "chats" | "contacts">("messages");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Chats state
  const [chats, setChats] = useState<EchoChat[]>([]);
  const [chatFilterType, setChatFilterType] = useState<"all" | "dm" | "group">("all");
  const [chatQuery, setChatQuery] = useState("");
  const [selectedChatId, setSelectedChatId] = useState<string>("");
  const [selectedChat, setSelectedChat] = useState<EchoChat | null>(null);
  const [chatMessages, setChatMessages] = useState<EchoMessage[]>([]);
  const [loadingChat, setLoadingChat] = useState(false);
  const [editingChatNote, setEditingChatNote] = useState(false);
  const [chatNoteDraft, setChatNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Contacts state
  const [contacts, setContacts] = useState<EchoContact[]>([]);
  const [contactQuery, setContactQuery] = useState("");
  const [contactDetail, setContactDetail] = useState<{
    contact: EchoContact;
    messages: EchoMessage[];
    total_messages: number;
  } | null>(null);
  const [contactNoteDraft, setContactNoteDraft] = useState("");

  // Messages state
  const [messages, setMessages] = useState<EchoMessage[]>([]);
  const [messageQuery, setMessageQuery] = useState("");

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

  const [refreshing, setRefreshing] = useState(false);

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
        window.location.hash = "#/overview";
      }
    }
  }, [signedIn]);

  useEffect(() => {
    const onHash = () => {
      if (!isSigninHash(window.location.hash)) {
        setTab(parseTabFromHash(window.location.hash));
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const switchTab = useCallback((next: TabId) => {
    setTab(next);
    if (typeof window !== "undefined") {
      window.location.hash = `#/${next}`;
    }
  }, []);

  const loadOverview = useCallback(async () => {
    const data = await api.read<StatsOverview>("stats.overview");
    setStats(data);
  }, []);

  const loadChats = useCallback(async () => {
    const data = await api.read<{ chats: EchoChat[] }>("chat.list", {
      query: chatQuery,
      chat_type: chatFilterType === "all" ? "" : chatFilterType,
      limit: 120,
    });
    setChats(data.chats || []);
  }, [chatQuery, chatFilterType]);

  const loadChatDetail = useCallback(async (id: string) => {
    if (!id) {
      setSelectedChat(null);
      setChatMessages([]);
      return;
    }
    setLoadingChat(true);
    try {
      const data = await api.read<{ chat: EchoChat; messages: EchoMessage[] }>("chat.get", {
        id,
        limit: 200,
      });
      setSelectedChat(data.chat);
      setChatMessages(data.messages || []);
      setChatNoteDraft(data.chat.notes || "");
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setLoadingChat(false);
    }
  }, []);

  const loadContacts = useCallback(async () => {
    const data = await api.read<{ contacts: EchoContact[] }>("contact.list", {
      query: contactQuery,
      limit: 120,
    });
    setContacts(data.contacts || []);
  }, [contactQuery]);

  const loadMessages = useCallback(async () => {
    const data = await api.read<{ messages: EchoMessage[] }>("message.list", {
      query: messageQuery,
      limit: 100,
    });
    setMessages(data.messages || []);
  }, [messageQuery]);

  const loadConnect = useCallback(async () => {
    const [tokData, setData] = await Promise.all([
      api.read<{ tokens: EchoTokenMeta[] }>("token.list"),
      api.read<{ mcp_redirect_exceptions: string[] }>("settings.get"),
    ]);
    setTokens(tokData.tokens || []);
    setRedirectExceptionsText((setData.mcp_redirect_exceptions || []).join("\n"));
  }, []);

  const refreshActiveTab = useCallback(async () => {
    if (!signedIn) return;
    setRefreshing(true);
    setBannerError("");
    try {
      if (tab === "overview") await loadOverview();
      else if (tab === "chats") {
        await loadChats();
        if (selectedChatId) await loadChatDetail(selectedChatId);
      } else if (tab === "contacts") await loadContacts();
      else if (tab === "messages") await loadMessages();
      else if (tab === "connect") await loadConnect();
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }, [signedIn, tab, loadOverview, loadChats, selectedChatId, loadChatDetail, loadContacts, loadMessages, loadConnect]);

  useEffect(() => {
    if (!signedIn) return;
    void refreshActiveTab();
  }, [signedIn, tab, refreshActiveTab]);

  useEffect(() => {
    if (!signedIn || tab !== "chats") return;
    const t = setTimeout(() => {
      void loadChats().catch((e) => setBannerError(errorMessage(e)));
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, chatQuery, chatFilterType, loadChats]);

  useEffect(() => {
    if (!signedIn || tab !== "chats") return;
    if (selectedChatId) {
      void loadChatDetail(selectedChatId);
    } else if (chats.length > 0) {
      setSelectedChatId(chats[0].id);
    }
  }, [signedIn, tab, selectedChatId, chats, loadChatDetail]);

  useEffect(() => {
    if (!signedIn || tab !== "contacts") return;
    const t = setTimeout(() => {
      void loadContacts().catch((e) => setBannerError(errorMessage(e)));
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, contactQuery, loadContacts]);

  useEffect(() => {
    if (!signedIn || tab !== "messages") return;
    const t = setTimeout(() => {
      void loadMessages().catch((e) => setBannerError(errorMessage(e)));
    }, 180);
    return () => clearTimeout(t);
  }, [signedIn, tab, messageQuery, loadMessages]);

  const origin = useMemo(
    () => (typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8110"),
    [],
  );

  const onSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    setSearching(true);
    setBannerError("");
    try {
      const res = await api.search(searchIndex, q, 25);
      setSearchHits(res.hits || []);
    } catch (err) {
      setBannerError(errorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const openChatById = (id: string) => {
    setSelectedChatId(id);
    switchTab("chats");
  };

  const openContactById = async (id: string) => {
    try {
      const data = await api.read<{
        contact: EchoContact;
        messages: EchoMessage[];
        total_messages: number;
      }>("contact.get", { id, limit: 50 });
      setContactDetail(data);
      setContactNoteDraft(data.contact.notes || "");
    } catch (err) {
      setBannerError(errorMessage(err));
    }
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
          if (!isSigninHash(h)) setTab(parseTabFromHash(h));
        }}
      />
    );
  }

  const navItems: { id: TabId; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "chats", label: "Chats", icon: MessagesSquare },
    { id: "contacts", label: "Contacts", icon: Users },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "export", label: "Chat Export", icon: Upload },
    { id: "connect", label: "Chrome & MCP", icon: KeyRound },
  ];

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--pc-bg)] text-[var(--pc-text)]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--pc-border)] bg-[var(--pc-surface)]">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-4 min-w-0">
            <a
              href="#/overview"
              onClick={(e) => {
                e.preventDefault();
                switchTab("overview");
              }}
              className="no-underline shrink-0"
            >
              <Brand />
            </a>

            <nav className="hidden md:flex items-center gap-1" aria-label="Primary">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => switchTab(item.id)}
                    className={`pc-btn pc-btn--sm ${
                      active ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]" : "pc-btn--ghost"
                    }`}
                  >
                    <Icon size={14} />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              title="Refresh"
              aria-label="Refresh"
              onClick={() => void refreshActiveTab()}
              disabled={refreshing}
            >
              <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              title="Download sanitized portable backup ZIP"
              aria-label="Download backup"
              onClick={() =>
                void api.downloadPortableBackup().catch((err) => setBannerError(errorMessage(err)))
              }
            >
              <Download size={15} />
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              title="Toggle color theme"
              aria-label="Toggle color theme"
              onClick={() => setScheme(scheme === "light" ? "dark" : "light")}
            >
              {scheme === "light" ? <Moon size={15} /> : <Sun size={15} />}
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--ghost pc-btn--icon"
              title="Sign out"
              aria-label="Sign out"
              onClick={() => api.signOut()}
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>

        {/* Mobile nav */}
        <div className="md:hidden border-t border-[var(--pc-border)] px-3 py-2 flex items-center gap-1 overflow-x-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchTab(item.id)}
                className={`pc-btn pc-btn--sm ${
                  active ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]" : "pc-btn--ghost"
                }`}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 space-y-6">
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

        {/* OVERVIEW TAB */}
        {tab === "overview" && (
          <div className="space-y-6">
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="pc-card p-4 space-y-1">
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Messages</p>
                <p className="text-2xl font-semibold tracking-tight m-0">
                  {stats ? stats.messages.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">Deduplicated WhatsApp history</p>
              </div>
              <div className="pc-card p-4 space-y-1">
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Chats</p>
                <p className="text-2xl font-semibold tracking-tight m-0">
                  {stats ? stats.chats.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  {stats ? `${stats.dm_chats} direct · ${stats.group_chats} groups` : "—"}
                </p>
              </div>
              <div className="pc-card p-4 space-y-1">
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Contacts</p>
                <p className="text-2xl font-semibold tracking-tight m-0">
                  {stats ? stats.contacts.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">People &amp; phone records</p>
              </div>
              <div className="pc-card p-4 space-y-1">
                <p className="text-xs font-medium text-[var(--pc-text-muted)] m-0">Ingest Tokens</p>
                <p className="text-2xl font-semibold tracking-tight m-0">
                  {stats ? stats.active_tokens.toLocaleString() : "—"}
                </p>
                <p className="text-xs text-[var(--pc-text-muted)] m-0">
                  {stats ? `${stats.ingest_runs} capture batches` : "—"}
                </p>
              </div>
            </section>

            {/* FTS5 Full-Text Search */}
            <section className="pc-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold m-0">Full-Text Search (FTS5)</h2>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-0.5">
                    Instant local search across captured messages, chats, and contacts.
                  </p>
                </div>
                <div className="pc-seg" role="tablist" aria-label="Search index">
                  {(["messages", "chats", "contacts"] as const).map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      role="tab"
                      aria-selected={searchIndex === idx}
                      className="pc-seg-item capitalize"
                      onClick={() => {
                        setSearchIndex(idx);
                        setSearchHits(null);
                      }}
                    >
                      {idx}
                    </button>
                  ))}
                </div>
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
                    placeholder={`Search ${searchIndex}…`}
                    className="pc-input !pl-9"
                  />
                </div>
                <button type="submit" disabled={searching} className="pc-btn pc-btn--primary">
                  {searching ? "Searching…" : "Search"}
                </button>
              </form>

              {searchHits !== null && (
                <div className="space-y-2 pt-1">
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    {searchHits.length} result{searchHits.length === 1 ? "" : "s"} in{" "}
                    <span className="font-mono">{searchIndex}</span>
                  </p>
                  {searchHits.length === 0 ? (
                    <p className="text-sm text-[var(--pc-text-muted)] py-3 m-0">No matches found.</p>
                  ) : (
                    <div className="divide-y divide-[var(--pc-border)] border border-[var(--pc-border)] rounded-lg overflow-hidden">
                      {searchHits.map((hit) => (
                        <div
                          key={hit.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-[var(--pc-surface)] hover:bg-[var(--pc-surface-subtle)]"
                        >
                          <div className="min-w-0">
                            <p className="text-sm m-0 truncate">{hit.snippet || hit.id}</p>
                            <p className="text-[11px] font-mono text-[var(--pc-text-muted)] m-0 mt-0.5">
                              id: {hit.id}
                            </p>
                          </div>
                          {searchIndex === "chats" && (
                            <button
                              type="button"
                              className="pc-btn pc-btn--secondary pc-btn--sm"
                              onClick={() => openChatById(hit.id)}
                            >
                              Open chat
                            </button>
                          )}
                          {searchIndex === "contacts" && (
                            <button
                              type="button"
                              className="pc-btn pc-btn--secondary pc-btn--sm"
                              onClick={() => void openContactById(hit.id)}
                            >
                              View contact
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Recent Capture Batches */}
            <section className="pc-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold m-0">Recent Capture Batches</h2>
                <button
                  type="button"
                  className="pc-btn pc-btn--secondary pc-btn--sm"
                  onClick={() => switchTab("connect")}
                >
                  Configure Chrome Extension
                </button>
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

        {/* CHATS TAB (Split Master-Detail) */}
        {tab === "chats" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Master List */}
            <aside className="lg:col-span-4 pc-card overflow-hidden flex flex-col max-h-[calc(100dvh-10rem)]">
              <div className="p-3 border-b border-[var(--pc-border)] space-y-2.5">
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
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      role="tab"
                      aria-selected={chatFilterType === val}
                      onClick={() => setChatFilterType(val)}
                      className="pc-seg-item flex-1"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-y-auto divide-y divide-[var(--pc-border)]">
                {chats.length === 0 ? (
                  <p className="p-5 text-sm text-[var(--pc-text-muted)] text-center m-0">
                    No chats match this filter.
                  </p>
                ) : (
                  chats.map((c) => {
                    const active = c.id === selectedChatId;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSelectedChatId(c.id)}
                        className={`w-full text-left px-3.5 py-3 transition-colors border-0 cursor-pointer block ${
                          active
                            ? "bg-[var(--pc-accent-soft)]"
                            : "bg-transparent hover:bg-[var(--pc-surface-subtle)]"
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-medium text-sm truncate text-[var(--pc-text)]">
                            {c.title || "Untitled Chat"}
                          </span>
                          <span className="text-[11px] text-[var(--pc-text-muted)] shrink-0">
                            {formatShortTime(c.last_message_at || c.last_seen_at)}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--pc-text-muted)] truncate m-0 mt-0.5">
                          {c.last_message_preview || "No preview yet"}
                        </p>
                        <div className="flex items-center gap-1.5 mt-1.5">
                          <span
                            className={`pc-chip ${
                              c.chat_type === "group" ? "pc-chip--info" : "pc-chip--neutral"
                            }`}
                          >
                            {c.chat_type === "dm" ? "Direct" : c.chat_type}
                          </span>
                          <span className="text-[11px] text-[var(--pc-text-muted)]">
                            {c.message_count} msg{c.message_count === 1 ? "" : "s"}
                          </span>
                          {c.notes && (
                            <span className="pc-chip pc-chip--warn">
                              <StickyNote size={10} /> Note
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Detail Thread */}
            <section className="lg:col-span-8 pc-card flex flex-col min-h-[420px] max-h-[calc(100dvh-10rem)]">
              {!selectedChat ? (
                <div className="flex-1 grid place-items-center p-8 text-sm text-[var(--pc-text-muted)]">
                  Select a chat to read captured messages.
                </div>
              ) : (
                <>
                  <div className="p-4 border-b border-[var(--pc-border)] flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-base font-semibold m-0 truncate">{selectedChat.title}</h2>
                        <span className="pc-chip pc-chip--accent">
                          {selectedChat.chat_type === "dm" ? "Direct" : selectedChat.chat_type}
                        </span>
                      </div>
                      {selectedChat.jid && (
                        <p className="text-xs font-mono text-[var(--pc-text-muted)] m-0">
                          {selectedChat.jid}
                        </p>
                      )}
                      {selectedChat.participant_names && (
                        <p className="text-xs text-[var(--pc-text-muted)] m-0">
                          Participants: {selectedChat.participant_names}
                        </p>
                      )}
                      {selectedChat.description && (
                        <p className="text-xs text-[var(--pc-text-muted)] m-0">
                          {selectedChat.description}
                        </p>
                      )}
                      {selectedChat.notes && (
                        <p className="text-xs bg-[var(--pc-warn-soft)] text-[var(--pc-warn)] rounded-md px-2.5 py-1.5 m-0 mt-1.5">
                          <strong>Private note:</strong> {selectedChat.notes}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      className="pc-btn pc-btn--secondary pc-btn--sm"
                      onClick={() => {
                        setChatNoteDraft(selectedChat.notes || "");
                        setEditingChatNote(true);
                      }}
                    >
                      <StickyNote size={14} />
                      {selectedChat.notes ? "Edit note" : "Add note"}
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[var(--pc-bg)]">
                    {loadingChat ? (
                      <p className="text-sm text-[var(--pc-text-muted)] text-center py-6 m-0">
                        Loading messages…
                      </p>
                    ) : chatMessages.length === 0 ? (
                      <p className="text-sm text-[var(--pc-text-muted)] text-center py-6 m-0">
                        No messages captured in this chat yet. Open the conversation on WhatsApp Web
                        or import its <code>.txt</code> export.
                      </p>
                    ) : (
                      chatMessages.map((m) => (
                        <div
                          key={m.id}
                          className={`flex ${m.is_from_me ? "justify-end" : "justify-start"}`}
                        >
                          <div
                            className={`max-w-[82%] rounded-xl px-3.5 py-2.5 border text-sm space-y-1 ${
                              m.is_from_me
                                ? "bg-[var(--pc-accent-soft)] border-[var(--pc-accent)]/25"
                                : "bg-[var(--pc-surface)] border-[var(--pc-border)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 text-[11px] text-[var(--pc-text-muted)]">
                              <span className="font-semibold text-[var(--pc-text)]">
                                {m.is_from_me ? m.sender_name || "You" : m.sender_name || "Contact"}
                              </span>
                              <span>{formatDateTime(m.sent_at)}</span>
                            </div>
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
                            {m.media_type && (
                              <span className="pc-chip pc-chip--neutral uppercase">
                                {m.media_type}
                              </span>
                            )}
                            {m.body && (
                              <p className="m-0 whitespace-pre-wrap break-words leading-relaxed">
                                {m.body}
                              </p>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </section>
          </div>
        )}

        {/* CONTACTS TAB */}
        {tab === "contacts" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-semibold m-0">Contacts</h1>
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
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void openContactById(c.id)}
                    className="pc-card p-4 text-left space-y-2 hover:border-[var(--pc-accent)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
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
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MESSAGES TAB */}
        {tab === "messages" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-semibold m-0">Messages</h1>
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
                        <button
                          type="button"
                          onClick={() => openChatById(m.chat_id)}
                          className="pc-chip pc-chip--accent border-0 cursor-pointer"
                        >
                          {m.chat_title || "Chat"}
                        </button>
                        <span className="font-semibold text-[var(--pc-text)]">
                          {m.is_from_me ? m.sender_name || "You" : m.sender_name || "Contact"}
                        </span>
                        {m.is_from_me && <span className="pc-chip pc-chip--neutral">You</span>}
                        {m.media_type && (
                          <span className="pc-chip pc-chip--info uppercase">{m.media_type}</span>
                        )}
                      </div>
                      <span className="text-[var(--pc-text-muted)]">{formatDateTime(m.sent_at)}</span>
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
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <section className="lg:col-span-7 pc-card p-6 space-y-5">
              <div>
                <h1 className="text-lg font-semibold m-0">Import Official WhatsApp Chat Export</h1>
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
                <div className="rounded-lg border border-[var(--pc-accent)]/30 bg-[var(--pc-accent-soft)] p-4 space-y-1.5 text-sm">
                  <div className="font-semibold text-[var(--pc-accent)] flex items-center gap-2">
                    <FileText size={15} />
                    Imported &ldquo;{importResult.chat_title}&rdquo; ({importResult.chat_type})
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
        )}

        {/* CHROME & MCP TAB */}
        {tab === "connect" && (
          <div className="space-y-5">
            {/* MCP Endpoint */}
            <section className="pc-card p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold m-0">Remote MCP Server</h2>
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
                <h2 className="text-base font-semibold m-0">Write-Only Chrome Ingest Tokens</h2>
                <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
                  Tokens (<code>echo_ing_…</code>) can only push passive captures to{" "}
                  <code>/api/ingest/batch</code> and test <code>/api/ingest/ping</code>. They cannot
                  read your archive, run SQL, or appear in backups.
                </p>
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
              <h2 className="text-base font-semibold m-0">Passive Chrome Extension Setup</h2>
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
                  Use <code>https://web.whatsapp.com</code> normally. Echo passively reads only what
                  is already visible in the DOM — zero clicks, zero auto-scrolling, zero DOM edits.
                </li>
              </ol>
            </section>
          </div>
        )}
      </main>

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

      {/* Contact Detail Modal */}
      {contactDetail && (
        <div
          className="pc-dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Contact detail"
          onClick={(e) => {
            if (e.target === e.currentTarget) setContactDetail(null);
          }}
        >
          <div className="pc-dialog-content space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold m-0">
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
              <button
                type="button"
                className="pc-btn pc-btn--ghost pc-btn--icon"
                onClick={() => setContactDetail(null)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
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
                    <div
                      key={m.id}
                      className="rounded-lg p-2.5 bg-[var(--pc-surface-subtle)] text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--pc-text-muted)]">
                        <button
                          type="button"
                          className="font-medium text-[var(--pc-accent)] bg-transparent border-0 p-0 cursor-pointer"
                          onClick={() => {
                            setContactDetail(null);
                            openChatById(m.chat_id);
                          }}
                        >
                          {m.chat_title || "Chat"}
                        </button>
                        <span>{formatDateTime(m.sent_at)}</span>
                      </div>
                      <p className="m-0 whitespace-pre-wrap text-[var(--pc-text)]">
                        {m.body || `[${m.media_type}]`}
                      </p>
                    </div>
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
