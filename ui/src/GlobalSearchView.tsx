import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Calendar,
  Check,
  Clock,
  ExternalLink,
  Filter,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  MessagesSquare,
  Search,
  StickyNote,
  Users,
  X,
} from "lucide-react";
import {
  api,
  errorMessage,
  type GlobalSearchHit,
  type GlobalSearchResponse,
} from "./api";
import { helpIds, PageExplainer } from "./HideHelp";
import {
  clearRecentSearches,
  dataUriToBlobUrl,
  loadRecentSearches,
  saveRecentSearch,
  splitHighlightSegments,
} from "./kit";

const RECENT_SEARCHES_KEY = "echo_recent_global_searches";

export function HighlightedText({
  text,
  terms,
  className = "",
}: {
  text?: string;
  terms: string[];
  className?: string;
}) {
  const src = text || "";
  if (!src) return null;
  const segments = splitHighlightSegments(src, terms);
  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark
            key={idx}
            className="bg-amber-200/80 dark:bg-amber-400/30 text-[var(--pc-text)] rounded px-0.5 font-semibold"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

function formatSearchTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function typeLabel(t: string): string {
  switch (t) {
    case "message":
      return "Message";
    case "chat":
      return "Chat";
    case "contact":
      return "Contact";
    default:
      return t;
  }
}

function TypeIcon({ type }: { type: string }) {
  const cls = "h-4 w-4 text-[var(--pc-accent)]";
  switch (type) {
    case "message":
      return <MessageSquare className={cls} />;
    case "chat":
      return <MessagesSquare className={cls} />;
    case "contact":
      return <Users className={cls} />;
    default:
      return <Search className={cls} />;
  }
}

function initialsOf(name: string): string {
  const clean = (name || "?").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || "?").slice(0, 2).toUpperCase();
}

function HitAvatar({ hit }: { hit: GlobalSearchHit }) {
  const [failed, setFailed] = useState(false);
  const blobUrl = useMemo(() => dataUriToBlobUrl(hit.avatar_data), [hit.avatar_data]);
  useEffect(() => {
    setFailed(false);
  }, [blobUrl]);

  if (blobUrl && !failed) {
    return (
      <img
        src={blobUrl}
        alt={hit.title}
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-10 w-10 rounded-full object-cover border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]"
      />
    );
  }
  if (hit.type === "chat" || hit.type === "contact") {
    return (
      <div className="h-10 w-10 rounded-full bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] flex items-center justify-center text-xs font-bold border border-[var(--pc-border)]">
        {initialsOf(hit.title)}
      </div>
    );
  }
  return (
    <div className="h-10 w-10 rounded-full bg-[var(--pc-surface-subtle)] border border-[var(--pc-border)] flex items-center justify-center">
      <TypeIcon type={hit.type} />
    </div>
  );
}

interface ParsedSearchHash {
  q: string;
  type: string;
  sort: string;
  date: string;
  withNotes: boolean;
  withMedia: boolean;
  fromMe: boolean;
  archived: boolean;
}

function parseSearchHashParams(hash: string): ParsedSearchHash {
  const idx = hash.indexOf("?");
  const sp = new URLSearchParams(idx >= 0 ? hash.slice(idx + 1) : "");
  const dateRaw = (sp.get("date") || "all").toLowerCase();
  return {
    q: sp.get("q") || "",
    type: sp.get("type") || "",
    sort: sp.get("sort") === "newest" ? "newest" : "relevance",
    date: dateRaw === "7d" || dateRaw === "30d" || dateRaw === "90d" || dateRaw === "365d" ? dateRaw : "all",
    withNotes: sp.get("notes") === "1",
    withMedia: sp.get("media") === "1",
    fromMe: sp.get("mine") === "1",
    archived: sp.get("archived") === "1",
  };
}

export interface GlobalSearchViewProps {
  hash: string;
  focusSeq?: number;
  onNavigateHash: (hash: string) => void;
}

export default function GlobalSearchView({
  hash,
  focusSeq = 0,
  onNavigateHash,
}: GlobalSearchViewProps) {
  const initial = parseSearchHashParams(hash);
  const [queryInput, setQueryInput] = useState(initial.q);
  const [typeFilter, setTypeFilter] = useState(initial.type);
  const [sortBy, setSortBy] = useState(initial.sort);
  const [dateRange, setDateRange] = useState(initial.date);
  const [withNotes, setWithNotes] = useState(initial.withNotes);
  const [withMedia, setWithMedia] = useState(initial.withMedia);
  const [fromMe, setFromMe] = useState(initial.fromMe);
  const [archivedOnly, setArchivedOnly] = useState(initial.archived);

  const [data, setData] = useState<GlobalSearchResponse | null>(null);
  const [hits, setHits] = useState<GlobalSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    loadRecentSearches(RECENT_SEARCHES_KEY),
  );
  const [mobileFacetsOpen, setMobileFacetsOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  // Sync URL hash into state when navigating externally (e.g. from Overview or Back/Forward).
  useEffect(() => {
    const p = parseSearchHashParams(hash);
    setQueryInput(p.q);
    setTypeFilter(p.type);
    setSortBy(p.sort);
    setDateRange(p.date);
    setWithNotes(p.withNotes);
    setWithMedia(p.withMedia);
    setFromMe(p.fromMe);
    setArchivedOnly(p.archived);
  }, [hash]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  const buildHashForState = useCallback(
    (overrides?: Partial<ParsedSearchHash>) => {
      const q = overrides?.q !== undefined ? overrides.q : queryInput;
      const type = overrides?.type !== undefined ? overrides.type : typeFilter;
      const sort = overrides?.sort !== undefined ? overrides.sort : sortBy;
      const date = overrides?.date !== undefined ? overrides.date : dateRange;
      const notes = overrides?.withNotes !== undefined ? overrides.withNotes : withNotes;
      const media = overrides?.withMedia !== undefined ? overrides.withMedia : withMedia;
      const mine = overrides?.fromMe !== undefined ? overrides.fromMe : fromMe;
      const archived = overrides?.archived !== undefined ? overrides.archived : archivedOnly;

      const sp = new URLSearchParams();
      if (q.trim()) sp.set("q", q.trim());
      if (type) sp.set("type", type);
      if (sort && sort !== "relevance") sp.set("sort", sort);
      if (date && date !== "all") sp.set("date", date);
      if (notes) sp.set("notes", "1");
      if (media) sp.set("media", "1");
      if (mine) sp.set("mine", "1");
      if (archived) sp.set("archived", "1");
      const qs = sp.toString();
      return qs ? `#/search?${qs}` : "#/search";
    },
    [queryInput, typeFilter, sortBy, dateRange, withNotes, withMedia, fromMe, archivedOnly],
  );

  const hasAnyActiveFilter = Boolean(
    queryInput.trim() ||
      typeFilter ||
      (dateRange && dateRange !== "all") ||
      withNotes ||
      withMedia ||
      fromMe ||
      archivedOnly,
  );

  const executeSearch = useCallback(
    async (offsetVal = 0, append = false) => {
      if (!api.isSignedIn()) return;
      if (!hasAnyActiveFilter) {
        setData(null);
        setHits([]);
        setLoading(false);
        return;
      }
      const seq = ++seqRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setErr("");
      try {
        const res = await api.read<GlobalSearchResponse>("search.global", {
          query: queryInput.trim(),
          types: typeFilter ? [typeFilter] : [],
          date: dateRange,
          with_notes: withNotes,
          with_media: withMedia,
          from_me: fromMe,
          archived: archivedOnly,
          sort: sortBy,
          limit: 30,
          offset: offsetVal,
        });
        if (seq !== seqRef.current) return;
        setData(res);
        setHits((prev) => (append ? [...prev, ...(res.hits || [])] : res.hits || []));
        if (!append && queryInput.trim().length >= 2) {
          setRecentSearches(saveRecentSearch(RECENT_SEARCHES_KEY, queryInput.trim()));
        }
      } catch (e) {
        if (seq !== seqRef.current) return;
        setErr(errorMessage(e));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      hasAnyActiveFilter,
      queryInput,
      typeFilter,
      dateRange,
      withNotes,
      withMedia,
      fromMe,
      archivedOnly,
      sortBy,
    ],
  );

  // Live 180ms debounced search + URL hash sync.
  useEffect(() => {
    const nextHash = buildHashForState();
    if (typeof window !== "undefined" && window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash);
    }
    const t = setTimeout(() => {
      void executeSearch(0, false);
    }, 180);
    return () => clearTimeout(t);
  }, [buildHashForState, executeSearch]);

  const clearAllFilters = () => {
    setTypeFilter("");
    setDateRange("all");
    setWithNotes(false);
    setWithMedia(false);
    setFromMe(false);
    setArchivedOnly(false);
    setSortBy("relevance");
  };

  const hitHref = (hit: GlobalSearchHit): string => {
    if (hit.type === "message" && hit.chat_id) {
      return `#/chats/${encodeURIComponent(hit.chat_id)}?msg=${encodeURIComponent(hit.id)}`;
    }
    if (hit.type === "chat") {
      return `#/chats/${encodeURIComponent(hit.id)}`;
    }
    if (hit.type === "contact") {
      return `#/contacts/${encodeURIComponent(hit.id)}`;
    }
    return hit.echo_href || "#/search";
  };

  const openHitPrimary = (hit: GlobalSearchHit) => {
    onNavigateHash(hitHref(hit));
  };

  const insertOperator = (snippet: string) => {
    const trimmed = queryInput.trim();
    const next = trimmed ? `${trimmed} ${snippet}` : snippet;
    setQueryInput(next);
    inputRef.current?.focus();
  };

  const copySearchLink = async () => {
    try {
      const abs = `${window.location.origin}${window.location.pathname}${buildHashForState()}`;
      await navigator.clipboard.writeText(abs);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const facets = data?.facets;
  const totalAcrossTypes = (facets?.types || []).reduce((acc, b) => acc + b.count, 0);
  const highlightTerms = data?.highlight_terms || [];

  const dateCountByVal = useMemo(() => {
    const m: Record<string, number> = {};
    for (const d of facets?.dates || []) {
      m[d.value] = d.count;
    }
    return m;
  }, [facets]);

  const activeChips: Array<{ label: string; onClear: () => void }> = [];
  if (typeFilter) activeChips.push({ label: `Type: ${typeLabel(typeFilter)}`, onClear: () => setTypeFilter("") });
  if (dateRange && dateRange !== "all") {
    const dl: Record<string, string> = {
      "7d": "Last 7 days",
      "30d": "Last 30 days",
      "90d": "Last 90 days",
      "365d": "Last year",
    };
    activeChips.push({ label: `Date: ${dl[dateRange] || dateRange}`, onClear: () => setDateRange("all") });
  }
  if (withNotes) activeChips.push({ label: "With notes", onClear: () => setWithNotes(false) });
  if (withMedia) activeChips.push({ label: "With media", onClear: () => setWithMedia(false) });
  if (fromMe) activeChips.push({ label: "Sent by me", onClear: () => setFromMe(false) });
  if (archivedOnly) activeChips.push({ label: "Archived", onClear: () => setArchivedOnly(false) });

  return (
    <div className="space-y-4">
      <PageExplainer id={helpIds.page("search")} topic="search" />

      {/* Main Search Bar + Operator Chips */}
      <div className="pc-card p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(0, false);
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[var(--pc-text-muted)] pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={inputRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder='Search messages, chats, contacts… e.g. "flight itinerary" from:Ada has:media -spam'
              aria-label="Global search"
              className="pc-input !pl-9 !pr-9 w-full text-sm"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => setQueryInput("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] bg-transparent border-0 p-0 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort results"
              className="pc-select text-xs h-9"
            >
              <option value="relevance">Sort: Relevance</option>
              <option value="newest">Sort: Newest</option>
            </select>
            <button type="submit" className="pc-btn pc-btn--primary pc-btn--sm h-9 px-4">
              Search
            </button>
            <button
              type="button"
              onClick={() => void copySearchLink()}
              title="Copy shareable Echo link for this search"
              className="pc-btn pc-btn--secondary pc-btn--sm h-9"
            >
              {copiedLink ? (
                <Check className="h-3.5 w-3.5 text-[var(--pc-accent)]" />
              ) : (
                <Link2 className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">{copiedLink ? "Copied" : "Link"}</span>
            </button>
          </div>
        </form>

        {/* Operator chips */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--pc-text-muted)]">
          <span className="font-medium mr-0.5">Operators:</span>
          {[
            { label: '"exact phrase"', insert: '""' },
            { label: "-exclude", insert: "-" },
            { label: "from:", insert: "from:" },
            { label: "type:message", insert: "type:message" },
            { label: "has:note", insert: "has:note" },
            { label: "has:media", insert: "has:media" },
            { label: "is:archived", insert: "is:archived" },
          ].map((op) => (
            <button
              key={op.label}
              type="button"
              onClick={() => insertOperator(op.insert)}
              className="font-mono px-2 py-0.5 rounded-md border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)]/60 hover:border-[var(--pc-accent)] text-[var(--pc-text)] cursor-pointer transition-colors"
            >
              {op.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setMobileFacetsOpen((v) => !v)}
            className="lg:hidden ml-auto pc-btn pc-btn--secondary pc-btn--sm text-xs"
          >
            <Filter className="h-3.5 w-3.5" />
            Facets
          </button>
        </div>

        {/* Entity-Type Facet Bar */}
        {hasAnyActiveFilter && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--pc-border)]">
            <button
              type="button"
              onClick={() => setTypeFilter("")}
              className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                typeFilter === ""
                  ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                  : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
              }`}
            >
              All ({totalAcrossTypes.toLocaleString()})
            </button>
            {(facets?.types || [
              { value: "message", label: "Messages", count: 0 },
              { value: "chat", label: "Chats", count: 0 },
              { value: "contact", label: "Contacts", count: 0 },
            ]).map((b) => {
              const active = typeFilter === b.value;
              return (
                <button
                  key={b.value}
                  type="button"
                  onClick={() => setTypeFilter(active ? "" : b.value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--pc-accent)] text-[var(--pc-accent-text)] border-[var(--pc-accent)]"
                      : b.count === 0
                        ? "bg-[var(--pc-surface)] text-[var(--pc-text-muted)] border-[var(--pc-border)] opacity-60 hover:opacity-100"
                        : "bg-[var(--pc-surface)] text-[var(--pc-text)] border-[var(--pc-border-strong)] hover:bg-[var(--pc-surface-subtle)]"
                  }`}
                >
                  {b.label} ({b.count.toLocaleString()})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Initial empty state: recent searches + starter queries */}
      {!hasAnyActiveFilter && (
        <div className="pc-card p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[var(--pc-text)] m-0">
              Search across your entire WhatsApp archive
            </h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Ranks results across Messages, Chats, and Contacts with live date windows, attribute
              filters, and highlighted excerpts.
            </p>
          </div>
          {recentSearches.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--pc-text-muted)] flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" />
                  Recent searches
                </span>
                <button
                  type="button"
                  onClick={() => {
                    clearRecentSearches(RECENT_SEARCHES_KEY);
                    setRecentSearches([]);
                  }}
                  className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline bg-transparent border-0 cursor-pointer"
                >
                  Clear history
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((rs) => (
                  <button
                    key={rs}
                    type="button"
                    onClick={() => setQueryInput(rs)}
                    className="pc-chip pc-chip--neutral hover:border-[var(--pc-accent)] cursor-pointer text-xs"
                  >
                    {rs}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--pc-text-muted)]">Try searching</div>
            <div className="flex flex-wrap gap-2">
              {[
                "type:message has:media",
                "has:note",
                "is:mine",
                "is:archived",
                "type:contact",
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQueryInput(sample)}
                  className="font-mono text-xs px-2.5 py-1 rounded-lg border border-[var(--pc-border)] hover:border-[var(--pc-accent)] bg-[var(--pc-surface-subtle)]/50 text-[var(--pc-text)] cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {err && <div className="pc-card p-4 text-sm text-[var(--pc-danger)]">{err}</div>}

      {/* Faceted Search Workspace */}
      {hasAnyActiveFilter && (
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          {/* Sticky Left Facets Sidebar */}
          <aside
            className={`${
              mobileFacetsOpen ? "block" : "hidden"
            } lg:block pc-card p-4 space-y-5 lg:sticky lg:top-16`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--pc-text-muted)]">
                Facets
              </span>
              {activeChips.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs text-[var(--pc-accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                >
                  Clear all
                </button>
              )}
            </div>

            {/* Date facet */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--pc-text)] flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-[var(--pc-text-muted)]" />
                Date
              </div>
              <div className="space-y-1">
                {[
                  { id: "all", label: "Any time", count: undefined },
                  { id: "7d", label: "Last 7 days", count: dateCountByVal["7d"] },
                  { id: "30d", label: "Last 30 days", count: dateCountByVal["30d"] },
                  { id: "90d", label: "Last 90 days", count: dateCountByVal["90d"] },
                  { id: "365d", label: "Last year", count: dateCountByVal["365d"] },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDateRange(opt.id)}
                    className={`w-full flex items-center justify-between text-xs px-2 py-1 rounded-md border-0 cursor-pointer transition-colors ${
                      dateRange === opt.id
                        ? "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)] font-semibold"
                        : "bg-transparent text-[var(--pc-text)] hover:bg-[var(--pc-surface-subtle)]"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {typeof opt.count === "number" && (
                      <span className="text-[11px] tabular-nums opacity-75">{opt.count}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Attributes facet */}
            <div className="space-y-1.5 pt-3 border-t border-[var(--pc-border)]">
              <div className="text-xs font-semibold text-[var(--pc-text)]">Attributes</div>
              {[
                {
                  label: "With notes",
                  checked: withNotes,
                  toggle: () => setWithNotes((v) => !v),
                  count: facets?.attributes?.with_notes,
                },
                {
                  label: "With media",
                  checked: withMedia,
                  toggle: () => setWithMedia((v) => !v),
                  count: facets?.attributes?.with_media,
                },
                {
                  label: "Sent by me",
                  checked: fromMe,
                  toggle: () => setFromMe((v) => !v),
                  count: facets?.attributes?.from_me,
                },
                {
                  label: "Archived",
                  checked: archivedOnly,
                  toggle: () => setArchivedOnly((v) => !v),
                  count: facets?.attributes?.archived,
                },
              ].map((attr) => (
                <label
                  key={attr.label}
                  className="flex items-center justify-between gap-2 text-xs text-[var(--pc-text)] py-1 px-1 rounded hover:bg-[var(--pc-surface-subtle)] cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={attr.checked}
                      onChange={attr.toggle}
                      className="accent-[var(--pc-accent)]"
                    />
                    <span className="truncate">{attr.label}</span>
                  </span>
                  {typeof attr.count === "number" && (
                    <span className="text-[11px] text-[var(--pc-text-muted)] tabular-nums">
                      {attr.count}
                    </span>
                  )}
                </label>
              ))}
            </div>
          </aside>

          {/* Right Results Column */}
          <section className="space-y-3 min-w-0">
            {/* Result meta bar + active filter chips */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--pc-text-muted)] px-1">
              <div>
                {loading ? (
                  <span>Searching archive…</span>
                ) : data ? (
                  <span>
                    Found <strong className="text-[var(--pc-text)]">{data.total.toLocaleString()}</strong>{" "}
                    result{data.total === 1 ? "" : "s"} in{" "}
                    <strong className="text-[var(--pc-text)]">{data.took_ms} ms</strong>
                  </span>
                ) : null}
              </div>
              {activeChips.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={chip.onClear}
                      className="pc-chip pc-chip--accent text-[11px] inline-flex items-center gap-1 cursor-pointer border-0"
                    >
                      {chip.label}
                      <X className="h-3 w-3" />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="text-[11px] text-[var(--pc-text-muted)] hover:text-[var(--pc-text)] underline bg-transparent border-0 cursor-pointer ml-1"
                  >
                    Clear all
                  </button>
                </div>
              )}
            </div>

            {/* Results list */}
            <div className="pc-card divide-y divide-[var(--pc-border)] overflow-hidden">
              {hits.map((hit) => {
                const href = hitHref(hit);
                return (
                  <article
                    key={`${hit.type}:${hit.id}`}
                    onClick={() => openHitPrimary(hit)}
                    className="p-4 hover:bg-[var(--pc-surface-subtle)]/45 transition-colors cursor-pointer flex items-start gap-3.5"
                  >
                    <div className="shrink-0 pt-0.5">
                      <HitAvatar hit={hit} />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="pc-chip pc-chip--neutral text-[10px] uppercase tracking-wider">
                          {typeLabel(hit.type)}
                        </span>
                        <a
                          href={href}
                          onClick={(e) => {
                            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              openHitPrimary(hit);
                            }
                          }}
                          className="font-semibold text-sm text-[var(--pc-text)] hover:text-[var(--pc-accent)] hover:underline no-underline"
                        >
                          <HighlightedText text={hit.title} terms={highlightTerms} />
                        </a>
                        {hit.type === "chat" && hit.chat_type === "group" && (
                          <span className="pc-chip pc-chip--info text-[10px]">Group</span>
                        )}
                        {hit.is_from_me && (
                          <span className="pc-chip pc-chip--accent text-[10px]">You</span>
                        )}
                        {hit.has_media && (
                          <span className="pc-chip pc-chip--info text-[10px] inline-flex items-center gap-0.5">
                            <ImageIcon className="h-2.5 w-2.5" />
                            {hit.media_type || "Media"}
                          </span>
                        )}
                        {hit.has_note && (
                          <span className="pc-chip pc-chip--warn text-[10px] inline-flex items-center gap-0.5">
                            <StickyNote className="h-2.5 w-2.5" />
                            Note
                          </span>
                        )}
                        {hit.is_archived && (
                          <span className="pc-chip pc-chip--neutral text-[10px] inline-flex items-center gap-0.5">
                            <Archive className="h-2.5 w-2.5" />
                            Archived
                          </span>
                        )}
                        {hit.timestamp && (
                          <span className="ml-auto text-[11px] text-[var(--pc-text-muted)] shrink-0">
                            {formatSearchTime(hit.timestamp)}
                          </span>
                        )}
                      </div>

                      {hit.subtitle && (
                        <div className="text-xs text-[var(--pc-text-muted)] line-clamp-1">
                          <HighlightedText text={hit.subtitle} terms={highlightTerms} />
                        </div>
                      )}

                      {hit.snippet && hit.snippet !== hit.subtitle && (
                        <p className="text-[13px] text-[var(--pc-text)]/90 leading-relaxed m-0 line-clamp-3">
                          <HighlightedText text={hit.snippet} terms={highlightTerms} />
                        </p>
                      )}

                      <div
                        className="flex flex-wrap items-center gap-2 pt-1.5 text-[11px] text-[var(--pc-text-muted)]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {hit.matched_fields && hit.matched_fields.length > 0 && (
                          <span className="opacity-75">
                            matched: {hit.matched_fields.join(", ")}
                          </span>
                        )}
                        <div className="ml-auto flex flex-wrap items-center gap-1.5">
                          <a
                            href={href}
                            onClick={(e) => {
                              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                                e.preventDefault();
                                openHitPrimary(hit);
                              }
                            }}
                            className="pc-btn pc-btn--secondary pc-btn--sm text-[11px] no-underline"
                          >
                            {hit.type === "message"
                              ? "Jump to Message"
                              : hit.type === "chat"
                                ? "Open Chat"
                                : "View Contact"}
                          </a>
                          {hit.refresh_path && (
                            <a
                              href={hit.refresh_path}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="pc-btn pc-btn--ghost pc-btn--sm text-[11px] no-underline"
                              title="Open in WhatsApp Web and queue an automatic mirror refresh"
                            >
                              WhatsApp <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}

              {!loading && hits.length === 0 && (
                <div className="p-10 text-center space-y-2">
                  <div className="text-sm font-medium text-[var(--pc-text)]">
                    No matching results
                  </div>
                  <p className="text-xs text-[var(--pc-text-muted)] m-0">
                    Try broadening your query, clearing a facet filter, or searching across All
                    types.
                  </p>
                  {activeChips.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="pc-btn pc-btn--secondary pc-btn--sm mt-2"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              )}
            </div>

            {data?.has_more && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void executeSearch(hits.length, true)}
                  className="pc-btn pc-btn--secondary"
                >
                  {loadingMore
                    ? "Loading more…"
                    : `Load more (${Math.max(0, data.total - hits.length).toLocaleString()} remaining)`}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
