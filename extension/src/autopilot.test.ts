import { describe, expect, it } from "vitest";
import {
  DEFAULT_ATTEMPTED_TTL_MS,
  defaultAutopilotConfig,
  defaultAutopilotState,
  detectWhatsAppCircuitBreaker,
  hashChatTitle,
  normalizeTitleForHash,
  pruneAttempted,
  reconcileBlockedAutopilotState,
  sanitizeAutopilotConfig,
  sha256Hex,
  shouldSkipUnchangedChat,
  tabsMatchOrigin,
  type TrackedChatEntry,
} from "./autopilot";
import { inspectSidebarRows, type DocumentLike, type ElementLike } from "./dom";

function makeMockDoc(opts: {
  hasPaneSide?: boolean;
  hasQR?: boolean;
  dialogs?: string[];
  bodyText?: string;
}): DocumentLike {
  const dialogEls: ElementLike[] = (opts.dialogs || []).map((text) => ({
    textContent: text,
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  }));
  return {
    querySelector(selector: string): ElementLike | null {
      if (selector === "#pane-side") {
        return opts.hasPaneSide
          ? { textContent: "", getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [] }
          : null;
      }
      if (selector.includes("qrcode") || selector.includes("Scan") || selector.includes("QR") || selector === "[data-ref]") {
        return opts.hasQR
          ? { textContent: "", getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [] }
          : null;
      }
      if (selector === "body") {
        return {
          textContent: opts.bodyText || "",
          getAttribute: () => null,
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      }
      return null;
    },
    querySelectorAll(selector: string): ElementLike[] {
      if (selector.includes("dialog")) return dialogEls;
      return [];
    },
  };
}

describe("sha256Hex & hashChatTitle", () => {
  it("matches Web Crypto / Go crypto/sha256 exactly across ASCII and UTF-8", async () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    for (const sample of ["", "ada lovelace", "Founders Group 🚀", "Caffè & Cornetto"]) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sample));
      const expected = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it("normalizes invisible chars, whitespace, and case identically to Go TitleHash", () => {
    expect(normalizeTitleForHash("  Ada\u200e   Lovelace\u00a0 ")).toBe("ada lovelace");
    expect(hashChatTitle("  Ada\u200e   Lovelace\u00a0 ")).toBe(hashChatTitle("ada lovelace"));
    expect(hashChatTitle("")).toBe("");
  });
});

describe("detectWhatsAppCircuitBreaker", () => {
  it("trips on QR login screen when #pane-side is absent", () => {
    const reason = detectWhatsAppCircuitBreaker(makeMockDoc({ hasPaneSide: false, hasQR: true }));
    expect(reason).toContain("QR login");
  });

  it("trips on another-window modal even when #pane-side exists", () => {
    const reason = detectWhatsAppCircuitBreaker(
      makeMockDoc({ hasPaneSide: true, dialogs: ['WhatsApp is open in another window. Click "Use Here" to use WhatsApp in this window.'] }),
    );
    expect(reason).toContain("another window");
  });

  it("returns null on normal signed-in WhatsApp Web session", () => {
    expect(detectWhatsAppCircuitBreaker(makeMockDoc({ hasPaneSide: true }))).toBeNull();
  });
});

describe("reconcileBlockedAutopilotState", () => {
  it("clears stale blocked state when live WhatsApp tab is signed in with no circuit breaker", () => {
    const blocked = {
      ...defaultAutopilotState("2027-01-01"),
      status: "blocked" as const,
      blockedReason: "Circuit breaker: WhatsApp Web is active in another window.",
      lastMessage: "Circuit breaker: WhatsApp Web is active in another window.",
    };
    const next = reconcileBlockedAutopilotState(
      blocked,
      { ok: true, hasPaneSide: true, circuitBreaker: null },
      "2027-01-01T08:20:00.000Z",
    );
    expect(next).not.toBeNull();
    expect(next?.status).toBe("idle");
    expect(next?.blockedReason).toBe("");
    expect(next?.lastActionAt).toBe("2027-01-01T08:20:00.000Z");
  });

  it("keeps blocked state when circuit breaker is still active or tab is not ready", () => {
    const blocked = {
      ...defaultAutopilotState("2027-01-01"),
      status: "blocked" as const,
      blockedReason: "Circuit breaker: WhatsApp Web is active in another window.",
    };
    expect(
      reconcileBlockedAutopilotState(blocked, {
        ok: true,
        hasPaneSide: true,
        circuitBreaker: "Circuit breaker: WhatsApp Web is active in another window.",
      }),
    ).toBeNull();
    expect(
      reconcileBlockedAutopilotState(blocked, { ok: true, hasPaneSide: false, circuitBreaker: null }),
    ).toBeNull();
    expect(reconcileBlockedAutopilotState(blocked, { ok: false, hasPaneSide: true, circuitBreaker: null })).toBeNull();
    expect(reconcileBlockedAutopilotState(blocked, null)).toBeNull();
  });

  it("ignores non-blocked states", () => {
    const idle = defaultAutopilotState("2027-01-01");
    const running = { ...idle, status: "running" as const };
    expect(reconcileBlockedAutopilotState(idle, { ok: true, hasPaneSide: true, circuitBreaker: null })).toBeNull();
    expect(reconcileBlockedAutopilotState(running, { ok: true, hasPaneSide: true, circuitBreaker: null })).toBeNull();
  });
});

describe("Autopilot config & attempted TTL", () => {
  it("clamps invalid config values and preserves defaults", () => {
    const base = defaultAutopilotConfig();
    const sanitized = sanitizeAutopilotConfig(
      { settleMs: 100, scrollSteps: 99, skipUnread: false },
      base,
    );
    expect(sanitized.settleMs).toBe(800);
    expect(sanitized.scrollSteps).toBe(30);
    expect(sanitized.skipUnread).toBe(false);
  });

  it("prunes attempted hashes older than 7-day TTL", () => {
    const now = 1_700_000_000_000;
    const pruned = pruneAttempted(
      {
        fresh: now - 1000,
        expired: now - DEFAULT_ATTEMPTED_TTL_MS - 1000,
      },
      now,
    );
    expect(Object.keys(pruned)).toEqual(["fresh"]);
  });
});

describe("inspectSidebarRows unread detection", () => {
  it("flags unread rows across English and Italian aria labels", () => {
    const makeRow = (title: string, unreadAria?: string): ElementLike => ({
      textContent: title,
      getAttribute: () => null,
      querySelector(sel: string) {
        if (sel.includes("span[title]")) {
          return { textContent: title, getAttribute: (n) => (n === "title" ? title : null), querySelector: () => null, querySelectorAll: () => [] };
        }
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "[aria-label]" && unreadAria) {
          return [{ textContent: "2", getAttribute: (n) => (n === "aria-label" ? unreadAria : null), querySelector: () => null, querySelectorAll: () => [] }];
        }
        return [];
      },
    });

    const rows = [
      makeRow("Ada Lovelace"),
      makeRow("Grace Hopper", "2 unread messages"),
      makeRow("Marco Rossi", "1 messaggio non letto"),
    ];
    const doc: DocumentLike = {
      querySelector: (sel) =>
        sel === "#pane-side"
          ? { textContent: "", getAttribute: () => null, querySelector: () => null, querySelectorAll: () => rows }
          : null,
      querySelectorAll: () => [],
    };
    const res = inspectSidebarRows(doc);
    expect(res.rows.map((r) => [r.title, r.isUnread])).toEqual([
      ["Ada Lovelace", false],
      ["Grace Hopper", true],
      ["Marco Rossi", true],
    ]);
  });
});

describe("shouldSkipUnchangedChat", () => {
  const baseTracked: TrackedChatEntry = {
    dayKey: "2026-12-27",
    clock: "15:02",
    preview: "See you tomorrow!",
    isArchived: false,
    isGroup: false,
    hadHistory: true,
    hadInfo: true,
    syncedAt: 1_798_380_000_000,
  };
  const allOpts = { wantsHistory: true, wantsContacts: true, wantsGroups: true };

  it("skips when timestamp, preview, archive state, and captured facets all match", () => {
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "  See you tomorrow!  ", isArchived: false },
        baseTracked,
        allOpts,
      ),
    ).toBe(true);
  });

  it("stays skipped across midnight rollover (15:02 today -> Yesterday with same dayKey & empty clock)", () => {
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "", preview: "See you tomorrow!", isArchived: false },
        baseTracked,
        allOpts,
      ),
    ).toBe(true);
  });

  it("does not skip when untracked, new same-day clock arrives, preview changes, day advances, or archive flips", () => {
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: false },
        undefined,
        allOpts,
      ),
    ).toBe(false);

    // Newer clock on same day (even with identical preview like "❤️" or "[photo]")
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "16:05", preview: "See you tomorrow!", isArchived: false },
        baseTracked,
        allOpts,
      ),
    ).toBe(false);

    // Preview changed
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "Actually let's do 6pm", isArchived: false },
        baseTracked,
        allOpts,
      ),
    ).toBe(false);

    // Day changed
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-28", clock: "09:10", preview: "See you tomorrow!", isArchived: false },
        baseTracked,
        allOpts,
      ),
    ).toBe(false);

    // Archive status changed
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: true },
        baseTracked,
        allOpts,
      ),
    ).toBe(false);

    // Previously older day (no clock), now has a clock -> new message today
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "10:00", preview: "See you tomorrow!", isArchived: false },
        { ...baseTracked, clock: "" },
        allOpts,
      ),
    ).toBe(false);
  });

  it("re-syncs when user enables History or Contacts/Groups that were not captured before", () => {
    const withoutHistory: TrackedChatEntry = { ...baseTracked, hadHistory: false };
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: false },
        withoutHistory,
        { wantsHistory: true, wantsContacts: true, wantsGroups: true },
      ),
    ).toBe(false);
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: false },
        withoutHistory,
        { wantsHistory: false, wantsContacts: true, wantsGroups: true },
      ),
    ).toBe(true);

    // Group tracked without info: skipped when only Contacts is checked, re-synced when Groups is checked
    const groupNoInfo: TrackedChatEntry = { ...baseTracked, isGroup: true, hadInfo: false };
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: false },
        groupNoInfo,
        { wantsHistory: true, wantsContacts: true, wantsGroups: false },
      ),
    ).toBe(true);
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "2026-12-27", clock: "15:02", preview: "See you tomorrow!", isArchived: false },
        groupNoInfo,
        { wantsHistory: true, wantsContacts: false, wantsGroups: true },
      ),
    ).toBe(false);
  });

  it("never falsely skips when sidebar row lacks both timestamp and preview signals", () => {
    expect(
      shouldSkipUnchangedChat(
        { dayKey: "", clock: "", preview: "", isArchived: false },
        { ...baseTracked, dayKey: "", clock: "", preview: "" },
        allOpts,
      ),
    ).toBe(false);
  });
});

describe("tabsMatchOrigin", () => {
  it("matches open or loading tabs sharing the Echo server origin", () => {
    expect(
      tabsMatchOrigin(
        [
          { url: "https://web.whatsapp.com/" },
          { url: "https://echo.pocketcontext.store/#/chats/abc" },
        ],
        "https://echo.pocketcontext.store",
      ),
    ).toBe(true);

    expect(
      tabsMatchOrigin(
        [{ pendingUrl: "http://127.0.0.1:8110/#/open-wa/chat/123" }],
        "http://127.0.0.1:8110/",
      ),
    ).toBe(true);
  });

  it("returns false when only unrelated tabs are open or serverUrl is invalid", () => {
    expect(
      tabsMatchOrigin(
        [
          { url: "https://web.whatsapp.com/" },
          { url: "chrome://extensions/" },
          { url: "https://other.pocketcontext.store/" },
          {},
        ],
        "https://echo.pocketcontext.store",
      ),
    ).toBe(false);

    expect(tabsMatchOrigin([{ url: "https://echo.pocketcontext.store/" }], "")).toBe(false);
    expect(tabsMatchOrigin([{ url: "https://echo.pocketcontext.store/" }], "not-a-url")).toBe(false);
  });
});
