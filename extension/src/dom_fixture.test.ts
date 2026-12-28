// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectWhatsAppCircuitBreaker } from "./autopilot";
import { extractWhatsAppFromDOM, inspectSidebarRows } from "./dom";
import {
  extractCleanTextWithEmoji,
  parseLocaleNumericDate,
  stripLeakedIconTokens,
} from "./kit";

function loadFixtureDocument(): Document {
  const html = readFileSync(resolve(process.cwd(), "src/__fixtures__/wa_chat.html"), "utf8");
  document.documentElement.innerHTML = html;
  return document;
}

describe("WhatsApp Web sanitized HTML fixture (happy-dom)", () => {
  it("extracts sorted sidebar rows, unread flags, avatars, and active chat messages cleanly", () => {
    const doc = loadFixtureDocument();

    // Circuit breaker stays clear for a signed-in session with #pane-side.
    expect(detectWhatsAppCircuitBreaker(doc)).toBeNull();

    // Sidebar ordering respects translateY (Ada Lovelace at 0px before Project Alpha at 72px).
    const sidebar = inspectSidebarRows(doc);
    expect(sidebar.rows.map((r) => r.title)).toEqual(["Ada Lovelace", "Project Alpha"]);
    expect(sidebar.rows[0].isUnread).toBe(false);
    expect(sidebar.rows[1].isUnread).toBe(true);
    expect(sidebar.rows[0].avatarUrl).toContain("synth-dm-avatar.jpg");

    // Full DOM extraction preserves inline emoji <img> alt text and strips SVG <title> icon tokens.
    const { batch, diagnostics } = extractWhatsAppFromDOM(doc, "https://web.whatsapp.com/");
    expect(diagnostics.sidebarRowsFound).toBe(2);
    expect(batch.messages.length).toBe(3);

    const incoming = batch.messages.find((m) => m.message_uid === "false_393400001234@c.us_SYNTH001");
    expect(incoming).toBeDefined();
    expect(incoming?.body).toContain("Ready for the mirror release");
    expect(incoming?.body).toContain("🚀");
    expect(incoming?.body).not.toContain("tail-in");
    expect(incoming?.is_from_me).toBe(false);

    const reply = batch.messages.find((m) => m.message_uid === "true_393400001234@c.us_SYNTH002");
    expect(reply).toBeDefined();
    expect(reply?.body).toBe("Yes, all checks are green!");
    expect(reply?.is_from_me).toBe(true);
    expect(reply?.body).not.toContain("msg-dblcheck");

    const callMsg = batch.messages.find((m) => m.message_uid === "true_393400001234@c.us_SYNTH003");
    expect(callMsg).toBeDefined();
    expect(callMsg?.media_type).toBe("call");
    expect(callMsg?.body).toContain("Video call");
    expect(callMsg?.body).toContain("12 minutes");
    expect(callMsg?.body).not.toContain("tail-out");
    expect(callMsg?.body).not.toContain("wds-ic-call-video-made-filled");
  });

  it("extractCleanTextWithEmoji, stripLeakedIconTokens, and parseLocaleNumericDate handle real DOM nodes", () => {
    const doc = loadFixtureDocument();
    const firstMsg = doc.querySelector('[data-id="false_393400001234@c.us_SYNTH001"] .selectable-text');
    expect(extractCleanTextWithEmoji(firstMsg)).toBe("Ready for the mirror release 🚀?");

    expect(stripLeakedIconTokens("tail-out · wds-ic-call-video-made-filled · Video call · 12 minutes")).toBe(
      "Video call · 12 minutes",
    );

    const refNow = new Date(2026, 11, 28, 12, 0, 0); // Dec 28, 2026
    const parsedDMY = parseLocaleNumericDate("27/12/2026", "AUTO", refNow);
    expect(parsedDMY?.getFullYear()).toBe(2026);
    expect(parsedDMY?.getMonth()).toBe(11);
    expect(parsedDMY?.getDate()).toBe(27);

    // Future-date guard: 12/07/2026 on Dec 28 -> valid in both, respects MDY hint -> Dec 7.
    const parsedMDY = parseLocaleNumericDate("12/07/2026", "MDY", refNow);
    expect(parsedMDY?.getMonth()).toBe(11);
    expect(parsedMDY?.getDate()).toBe(7);
  });
});
