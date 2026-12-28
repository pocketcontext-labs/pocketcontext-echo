import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import Help from "./Help";
import { api } from "./api";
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
  });
});
