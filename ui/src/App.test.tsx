import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import ExtensionSetupCard from "./ExtensionSetupCard";
import GlobalSearchView, { HighlightedText } from "./GlobalSearchView";
import Help from "./Help";
import { api, type GlobalSearchResponse } from "./api";
import { helpContent, type HelpTopic } from "./helpContent";
import { BlobUrlCache, dataUriToBlobUrl } from "./kit";

const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PocketContext Echo UI production invariants", () => {
  it("converts data:image/* URIs into blob: ObjectURLs without leaking raw data: into img[src]", () => {
    const cache = new BlobUrlCache(16);
    const resolved = cache.resolve(SAMPLE_PNG_DATA_URI);
    expect(resolved.startsWith("blob:")).toBe(true);
    expect(resolved.startsWith("data:")).toBe(false);

    // Rejects non-image or SVG/script data URIs cleanly.
    expect(cache.resolve("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe("");
    expect(cache.resolve("javascript:alert(1)")).toBe("");

    // Default helper also resolves safely when passed to an <img>.
    const url = dataUriToBlobUrl(SAMPLE_PNG_DATA_URI);
    const { container } = render(<img alt="avatar" src={url} />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")?.startsWith("blob:")).toBe(true);
    expect(img?.getAttribute("src")?.startsWith("data:")).toBe(false);

    cache.clear();
  });

  it("ui/index.html contains zero inline <script> tags (Drop CSP script-src 'self' safe)", () => {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    const inlineScriptRe = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i;
    expect(inlineScriptRe.test(html)).toBe(false);
  });

  it("Help component renders complete documentation without broken tokens", () => {
    const topics = Object.keys(helpContent) as HelpTopic[];
    expect(topics.length).toBeGreaterThan(0);

    for (const topic of topics) {
      const entry = helpContent[topic];
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.question.trim().length).toBeGreaterThan(0);
      expect(entry.what.trim().length).toBeGreaterThan(0);
      expect(entry.action.trim().length).toBeGreaterThan(0);
      expect(entry.what).not.toMatch(/TODO|FIXME|undefined|\{\{/);
    }

    render(<Help topic="overview" />);
    const btn = screen.getByRole("button", { name: helpContent.overview.question });
    fireEvent.click(btn);
    expect(screen.getByText(helpContent.overview.name)).toBeTruthy();
    expect(screen.getByText(helpContent.overview.what)).toBeTruthy();
    expect(screen.getByText("Learn more in Guide")).toBeTruthy();
  });

  it("renders signed-in App shell with Stock Apps collapsible left <aside> sidebar", async () => {
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    vi.spyOn(api, "refreshAuth").mockResolvedValue(true);
    vi.spyOn(api, "onAuthChange").mockReturnValue(() => {});
    vi.spyOn(api, "read").mockImplementation(async (op: string) => {
      if (op === "workspace.info") {
        return {
          app: "pocketcontext-echo",
          display_name: "PocketContext Echo",
          version: "0.7.0",
          extension: {
            app_version: "0.7.0",
            download_path: "/api/echo/extension.zip",
            embedded_available: true,
            embedded_sha256: "abc123",
            github_zip_url:
              "https://github.com/pocketcontext-labs/pocketcontext-echo/releases/download/v0.7.0/pocketcontext-echo-extension-v0.7.0.zip",
            last_seen_version: "0.6.0",
            update_available: true,
          },
        } as never;
      }
      if (op === "stats.overview") {
        return {
          contacts: 2,
          chats: 1,
          dm_chats: 1,
          group_chats: 0,
          archived_chats: 0,
          messages: 5,
          ingest_runs: 1,
          active_tokens: 1,
          recent_runs: [],
        } as never;
      }
      if (op === "chats.list") return { items: [], total: 0 } as never;
      if (op === "contacts.list") return { items: [], total: 0 } as never;
      if (op === "messages.list") return { items: [], total: 0 } as never;
      if (op === "token.list") return { items: [] } as never;
      if (op === "settings.mcp_redirects.get") return { allowed_redirects: [] } as never;
      return {} as never;
    });

    const { container } = render(<App />);
    await waitFor(() => {
      expect(container.querySelector("aside")).not.toBeNull();
    });
    expect(screen.getAllByText("Echo").length).toBeGreaterThan(0);

    // Verify Search nav item appears right after Overview in primary navigation.
    const navLinks = Array.from(container.querySelectorAll('nav[aria-label="Primary navigation"] a')).map((a) =>
      a.textContent?.trim(),
    );
    expect(navLinks[0]).toBe("Overview");
    expect(navLinks[1]).toBe("Search");
    await waitFor(() => {
      expect(screen.getByTitle("Chrome extension update available")).toBeTruthy();
    });

    // Verify topbar Search ⌘K button and Open in WhatsApp link are present.
    const searchBtn = screen.getByRole("button", { name: "Global Search" });
    expect(searchBtn.textContent).toContain("⌘K");
    expect(screen.getByText("Open in WhatsApp")).toBeTruthy();

    // Clicking sidebar Backup opens the unified Backup & Restore modal with Download & Restore controls.
    const restoreSpy = vi.spyOn(api, "restorePortableBackup").mockResolvedValue({
      ok: true,
      app: "echo",
      version: "0.4.1",
      format: "drop-backup/v1",
      created_at: "2026-12-28T10:00:00Z",
      total_rows: 42,
      tables: { chats: 4, contacts: 8, messages: 30 },
    });
    const backupBtn = screen.getByRole("button", { name: "Backup" });
    fireEvent.click(backupBtn);

    const dialog = screen.getByRole("dialog", { name: "Backup & Restore" });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download Portable Backup" })).toBeTruthy();
    const restoreBtn = screen.getByRole("button", { name: "Restore Backup" }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);

    const fileInput = screen.getByLabelText("Backup ZIP archive") as HTMLInputElement;
    const mockFile = new File(["PK\x03\x04"], "echo-backup.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [mockFile] } });
    expect(restoreBtn.disabled).toBe(false);

    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledWith(mockFile);
      expect(screen.getByText(/Restored 42 rows/)).toBeTruthy();
    });
  });

  it("GlobalSearchView renders highlighted <mark> excerpts, facets, and CSP-safe blob avatars", async () => {
    vi.spyOn(api, "isSignedIn").mockReturnValue(true);
    const mockResp: GlobalSearchResponse = {
      query: "Zurich",
      took_ms: 4,
      total: 2,
      has_more: false,
      highlight_terms: ["zurich"],
      hits: [
        {
          type: "message",
          id: "msg_1",
          title: "Ada Lovelace",
          subtitle: "Ada Lovelace",
          snippet: "Let's finalize the Zurich flight itinerary",
          timestamp: "2026-12-27T14:00:00Z",
          score: 120,
          matched_fields: ["body"],
          echo_href: "#/chats/chat_1?msg=msg_1",
          refresh_path: "#/open-wa/message/msg_1",
          chat_id: "chat_1",
          chat_title: "Ada Lovelace",
          sender_name: "Ada Lovelace",
          has_media: true,
          media_type: "image",
          is_from_me: false,
          has_note: false,
          is_archived: false,
          message_count: 0,
        },
        {
          type: "chat",
          id: "chat_1",
          title: "Zurich Trip",
          subtitle: "Group · 12 messages",
          snippet: "VIP Zurich itinerary partner",
          timestamp: "2026-12-27T14:00:00Z",
          score: 110,
          matched_fields: ["title", "notes"],
          echo_href: "#/chats/chat_1",
          refresh_path: "#/open-wa/chat/chat_1",
          avatar_data: SAMPLE_PNG_DATA_URI,
          chat_id: "chat_1",
          chat_title: "Zurich Trip",
          chat_type: "group",
          has_media: false,
          is_from_me: false,
          has_note: true,
          is_archived: false,
          message_count: 12,
        },
      ],
      facets: {
        types: [
          { value: "message", label: "Messages", count: 1 },
          { value: "chat", label: "Chats", count: 1 },
          { value: "contact", label: "Contacts", count: 0 },
        ],
        dates: [
          { value: "7d", label: "Last 7 days", count: 2 },
          { value: "30d", label: "Last 30 days", count: 2 },
          { value: "90d", label: "Last 90 days", count: 2 },
          { value: "365d", label: "Last year", count: 2 },
        ],
        attributes: {
          with_notes: 1,
          with_media: 1,
          from_me: 0,
          archived: 0,
        },
      },
    };
    const readSpy = vi.spyOn(api, "read").mockResolvedValue(mockResp as never);

    // Direct unit check on HighlightedText.
    const { container: hlContainer } = render(
      <HighlightedText text="Confirming Zurich hotel" terms={["zurich"]} />,
    );
    const hlMark = hlContainer.querySelector("mark");
    expect(hlMark?.textContent).toBe("Zurich");

    const onNavigate = vi.fn();
    const { container } = render(
      <GlobalSearchView hash="#/search?q=Zurich" onNavigateHash={onNavigate} />,
    );

    await waitFor(() => {
      expect(readSpy).toHaveBeenCalledWith(
        "search.global",
        expect.objectContaining({ query: "Zurich" }),
      );
      expect(container.querySelectorAll("mark").length).toBeGreaterThan(0);
    });

    // Verify CSP-safe blob: avatar (never raw data: URI).
    const avatarImg = container.querySelector('img[alt="Zurich Trip"]');
    expect(avatarImg?.getAttribute("src")?.startsWith("blob:")).toBe(true);
    expect(avatarImg?.getAttribute("src")?.startsWith("data:")).toBe(false);

    // Verify direct jump links and facet labels.
    expect(screen.getByText("Jump to Message")).toBeTruthy();
    expect(screen.getByText("Open Chat")).toBeTruthy();
    expect(screen.getByText("With notes")).toBeTruthy();
    expect(screen.getByText("With media")).toBeTruthy();
  });

  it("ExtensionSetupCard renders pinned GitHub release download, server fallback, update banner, and embedded-only mode", async () => {
    const dlSpy = vi.spyOn(api, "downloadExtensionZip").mockResolvedValue();

    const { rerender } = render(
      <ExtensionSetupCard
        origin="https://echo.example.com"
        info={{
          app_version: "0.7.0",
          download_path: "/api/echo/extension.zip",
          embedded_available: true,
          embedded_sha256: "deadbeef".repeat(8),
          github_release_tag: "v0.7.0",
          github_zip_url:
            "https://github.com/pocketcontext-labs/pocketcontext-echo/releases/download/v0.7.0/pocketcontext-echo-extension-v0.7.0.zip",
          github_sha256_url:
            "https://github.com/pocketcontext-labs/pocketcontext-echo/releases/download/v0.7.0/pocketcontext-echo-extension-v0.7.0.zip.sha256",
          install_dir: "~/.pocketcontext/extensions/pocketcontext-echo",
          last_seen_version: "0.6.1",
          update_available: true,
        }}
      />,
    );

    expect(screen.getByText("v0.7.0")).toBeTruthy();
    expect(screen.getByText(/Update available: extension v0\.6\.1 → v0\.7\.0/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy Agent Prompt" })).toBeTruthy();
    const ghLink = screen.getByRole("link", { name: "Download .zip" }) as HTMLAnchorElement;
    expect(ghLink.href).toContain("pocketcontext-echo-extension-v0.7.0.zip");
    const serverFallback = screen.getByRole("button", { name: "or download from this server" });
    fireEvent.click(serverFallback);
    await waitFor(() => {
      expect(dlSpy).toHaveBeenCalledWith("pocketcontext-echo-extension-v0.7.0.zip");
    });

    // Dev / private build without GitHub release URL falls back to authenticated server download button.
    rerender(
      <ExtensionSetupCard
        origin="http://127.0.0.1:8110"
        info={{
          app_version: "dev",
          download_path: "/api/echo/extension.zip",
          embedded_available: true,
          embedded_sha256: "cafebabe".repeat(8),
          install_dir: "~/.pocketcontext/extensions/pocketcontext-echo",
          update_available: false,
        }}
      />,
    );
    expect(screen.getByText("dev")).toBeTruthy();
    const embeddedBtn = screen.getByRole("button", { name: "Download .zip" });
    fireEvent.click(embeddedBtn);
    await waitFor(() => {
      expect(dlSpy).toHaveBeenCalledWith("pocketcontext-echo-extension-dev.zip");
    });
  });
});
