import { describe, expect, it } from "vitest";
import {
  extractAvatarUrl,
  extractWhatsAppFromDOM,
  findArchivedDrawer,
  findArchivedEntryButton,
  findInlineMediaDownloadButtons,
  findOlderMessagesTrigger,
  parseDataId,
  parsePrePlainText,
  parseSidebarTimestamp,
  type DocumentLike,
  type ElementLike,
} from "./dom";

interface MockNodeInit {
  tag: string;
  id?: string;
  classes?: string[];
  attrs?: Record<string, string>;
  text?: string;
  children?: MockNode[];
}

class MockNode implements ElementLike {
  tag: string;
  id: string;
  classes: string[];
  attrs: Record<string, string>;
  ownText: string;
  children: MockNode[];
  parent: MockNode | null = null;

  constructor(init: MockNodeInit) {
    this.tag = init.tag.toLowerCase();
    this.id = init.id || "";
    this.classes = init.classes || [];
    this.attrs = { ...(init.attrs || {}) };
    if (this.id) this.attrs["id"] = this.id;
    if (this.classes.length > 0 && !this.attrs["class"]) {
      this.attrs["class"] = this.classes.join(" ");
    }
    this.ownText = init.text || "";
    this.children = init.children || [];
    for (const c of this.children) c.parent = this;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return [this.ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ");
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }

  contains(other: ElementLike | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  closest(selector: string): ElementLike | null {
    let cur: MockNode | null = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parent;
    }
    return null;
  }

  querySelector(selector: string): ElementLike | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): ElementLike[] {
    const groups = selector.split(",").map((s) => s.trim()).filter(Boolean);
    const results: MockNode[] = [];
    const seen = new Set<MockNode>();

    const walk = (node: MockNode) => {
      for (const child of node.children) {
        if (groups.some((g) => matchesSelectorChain(child, g, this))) {
          if (!seen.has(child)) {
            seen.add(child);
            results.push(child);
          }
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

function matchesSimpleSelector(node: MockNode, sel: string): boolean {
  let rem = sel.trim();
  if (!rem) return false;

  // Tag prefix
  const tagMatch = /^([a-z0-9]+)/i.exec(rem);
  if (tagMatch) {
    if (node.tag !== tagMatch[1].toLowerCase()) return false;
    rem = rem.slice(tagMatch[1].length);
  }

  // #id
  const idMatch = /#([a-zA-Z0-9_-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = idMatch.exec(rem))) {
    if (node.id !== m[1]) return false;
  }
  rem = rem.replace(/#[a-zA-Z0-9_-]+/g, "");

  // [attr="val"], [attr*="val"], [attr]
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)")?\]/g;
  while ((m = attrRe.exec(rem))) {
    const attrName = m[1];
    const op = m[2];
    const val = m[3];
    const got = node.getAttribute(attrName);
    if (got === null) return false;
    if (op === "=" && got !== val) return false;
    if (op === "*=" && !got.includes(val)) return false;
  }
  rem = rem.replace(/\[[^\]]+\]/g, "");

  // .class
  const clsRe = /\.([a-zA-Z0-9_-]+)/g;
  while ((m = clsRe.exec(rem))) {
    if (!node.classes.includes(m[1])) return false;
  }
  return true;
}

function matchesSelectorChain(node: MockNode, chain: string, root: MockNode): boolean {
  if (chain.includes("+")) return false;
  const parts = chain.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesSimpleSelector(node, parts[parts.length - 1])) return false;

  let idx = parts.length - 2;
  let cur = node.parent;
  while (idx >= 0 && cur && cur !== root.parent) {
    if (matchesSimpleSelector(cur, parts[idx])) {
      idx--;
    }
    cur = cur.parent;
  }
  return idx < 0;
}

function h(
  tag: string,
  opts: Omit<MockNodeInit, "tag"> = {},
  children: MockNode[] = [],
): MockNode {
  return new MockNode({ tag, ...opts, children });
}

describe("parseDataId", () => {
  it("parses direct incoming and outgoing message IDs", () => {
    const out = parseDataId("true_393401234567@c.us_3EB0ABC123");
    expect(out).toEqual({
      isFromMe: true,
      chatJid: "393401234567@c.us",
      messageUid: "true_393401234567@c.us_3EB0ABC123",
      senderJid: undefined,
    });

    const grp = parseDataId("false_120363012345678@g.us_3EB0XYZ_393409999999@c.us");
    expect(grp).toEqual({
      isFromMe: false,
      chatJid: "120363012345678@g.us",
      messageUid: "false_120363012345678@g.us_3EB0XYZ_393409999999@c.us",
      senderJid: "393409999999@c.us",
    });

    const lid = parseDataId("true_123456789012345@lid_3EB0ABC123_out");
    expect(lid).toEqual({
      isFromMe: true,
      chatJid: "123456789012345@lid",
      messageUid: "true_123456789012345@lid_3EB0ABC123_out",
      senderJid: undefined,
    });
  });
});

describe("extractWhatsAppFromDOM modern WhatsApp Web fallbacks", () => {
  it("extracts messages from .message-in/.message-out and header span[dir='auto'] without title attr or data-id", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [
          h("div", { attrs: { role: "button" } }, [
            h("span", { attrs: { dir: "auto" }, text: "Maximilian" }),
            h("span", { attrs: { dir: "auto" }, text: "last seen today at 17:40" }),
          ]),
        ]),
        h("div", { classes: ["message-in"] }, [
          h("div", { classes: ["copyable-text"], attrs: { "data-pre-plain-text": "[17:51, 27/12/2026] Maximilian: " } }, [
            h("span", { attrs: { dir: "ltr" }, text: "Yes" }),
            h("span", { attrs: { dir: "auto" }, text: "17:51" }),
          ]),
        ]),
        h("div", { classes: ["message-out"] }, [
          h("div", { classes: ["copyable-text"], attrs: { "data-pre-plain-text": "[17:52, 27/12/2026] Alberto: " } }, [
            h("span", { attrs: { dir: "ltr" }, text: "Awesome, see you soon!" }),
          ]),
        ]),
      ]),
    ]);

    const { batch, diagnostics } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(diagnostics.mainHeaderHasTitle).toBe(true);
    expect(diagnostics.messagesExtracted).toBe(2);
    expect(batch.chats[0]).toMatchObject({ title: "Maximilian", chat_type: "dm" });
    const iso1751 = new Date(2026, 11, 27, 17, 51, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z");
    const iso1752 = new Date(2026, 11, 27, 17, 52, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z");
    expect(batch.messages[0]).toMatchObject({
      chat_title: "Maximilian",
      sender_name: "Maximilian",
      body: "Yes",
      is_from_me: false,
      sent_at: iso1751,
    });
    expect(batch.messages[1]).toMatchObject({
      chat_title: "Maximilian",
      sender_name: "Alberto",
      body: "Awesome, see you soon!",
      is_from_me: true,
      sent_at: iso1752,
    });
  });

  it("extracts date-divider timestamps, outgoing checkmarks, and blob photo thumbnails for media/emoji messages", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { attrs: { dir: "auto" }, text: "Ada Montemagno" })]),
        // Photo 1 above "Yesterday" divider, outgoing (detected via msg-dblcheck)
        h("div", { attrs: { role: "row" } }, [
          h("div", { attrs: { "data-testid": "msg-container" } }, [
            h("img", { attrs: { src: "blob:https://web.whatsapp.com/photo-1", "aria-label": "Open picture" } }),
            h("div", { attrs: { "data-testid": "msg-meta" } }, [
              h("span", { text: "14:06" }),
              h("span", { attrs: { "data-icon": "msg-dblcheck" } }),
            ]),
          ]),
        ]),
        // Date divider: Yesterday
        h("div", { attrs: { role: "row" } }, [h("span", { text: "Yesterday" })]),
        // Incoming PDF at 14:47 (no data-pre-plain-text)
        h("div", { attrs: { role: "row" } }, [
          h("div", { attrs: { "data-testid": "msg-container" } }, [
            h("span", { attrs: { "data-icon": "document" } }),
            h("span", { classes: ["selectable-text"], text: "Fplo 2026_21 - Gesamtfahrplan HP.pdf" }),
            h("div", { attrs: { "data-testid": "msg-meta" } }, [h("span", { text: "14:47" })]),
          ]),
        ]),
        // Date divider: Today
        h("div", { attrs: { role: "row" } }, [h("span", { text: "Today" })]),
        // Outgoing Photo 2 at 14:54 with blob thumbnail
        h("div", { attrs: { role: "row" } }, [
          h("div", { attrs: { "data-testid": "msg-container" } }, [
            h("img", { attrs: { src: "blob:https://web.whatsapp.com/photo-2", "aria-label": "Open picture" } }),
            h("div", { attrs: { "data-testid": "msg-meta" } }, [
              h("span", { text: "14:54" }),
              h("span", { attrs: { "data-icon": "msg-dblcheck" } }),
            ]),
          ]),
        ]),
        // Incoming standalone heart emoji at 15:02
        h("div", { attrs: { role: "row" } }, [
          h("div", { attrs: { "data-testid": "msg-container" } }, [
            h("span", { classes: ["selectable-text"] }, [
              h("img", { classes: ["emoji"], attrs: { src: "https://web.whatsapp.com/emoji.png", alt: "❤️" } }),
            ]),
            h("div", { attrs: { "data-testid": "msg-meta" } }, [h("span", { text: "15:02" })]),
          ]),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(batch.messages.length).toBe(4);
    expect(batch.messages[0]).toMatchObject({
      is_from_me: true,
      media_type: "photo",
      media_thumb_url: "blob:https://web.whatsapp.com/photo-1",
      sent_precision: "minute",
    });
    expect(batch.messages[1]).toMatchObject({
      is_from_me: false,
      media_type: "document",
      body: "Fplo 2026_21 - Gesamtfahrplan HP.pdf",
      sent_precision: "minute",
    });
    expect(batch.messages[2]).toMatchObject({
      is_from_me: true,
      media_type: "photo",
      media_thumb_url: "blob:https://web.whatsapp.com/photo-2",
      sent_precision: "minute",
    });
    expect(batch.messages[3]).toMatchObject({
      is_from_me: false,
      body: "❤️",
      sent_precision: "minute",
    });
    // Verify strictly increasing chronological timestamps across all 4 messages!
    const ts = batch.messages.map((m) => Date.parse(m.sent_at || ""));
    expect(ts[0]).toBeLessThan(ts[1]);
    expect(ts[1]).toBeLessThan(ts[2]);
    expect(ts[2]).toBeLessThan(ts[3]);
  });

  it("detects Archived folder button, reads open Archived drawer, and tags archived chats & messages", () => {
    const mainDoc = h("div", {}, [
      h("div", { id: "side" }, [
        h("button", {}, [h("span", { text: "Archived" }), h("span", { text: "11" })]),
        h("div", { id: "pane-side" }, [
          h("div", { attrs: { role: "listitem" } }, [
            h("span", { attrs: { title: "Archived" }, text: "Archived" }),
          ]),
          h("div", { attrs: { role: "listitem" } }, [
            h("span", { attrs: { title: "Ada Montemagno" }, text: "Ada Montemagno" }),
          ]),
        ]),
      ]),
    ]);
    expect(findArchivedEntryButton(mainDoc as unknown as DocumentLike)).not.toBeNull();
    expect(findArchivedDrawer(mainDoc as unknown as DocumentLike)).toBeNull();
    const mainRes = extractWhatsAppFromDOM(mainDoc as unknown as DocumentLike, "https://web.whatsapp.com/");
    expect(mainRes.diagnostics.hasArchivedButton).toBe(true);
    expect(mainRes.diagnostics.inArchivedView).toBe(false);
    expect(mainRes.batch.chats[0]).toMatchObject({
      title: "Ada Montemagno",
      is_archived: false,
      list_order: 2,
    });

    const archivedDoc = h("div", {}, [
      h("div", { attrs: { "data-testid": "drawer-left" } }, [
        h("header", {}, [
          h("button", { attrs: { "aria-label": "Back" } }),
          h("h1", { text: "Archived" }),
        ]),
        h("div", { attrs: { role: "listitem" } }, [
          h("span", { attrs: { title: "Old Colleague" }, text: "Old Colleague" }),
          h("span", { attrs: { title: "See you next year" }, text: "See you next year" }),
        ]),
      ]),
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { attrs: { dir: "auto" }, text: "Old Colleague" })]),
        h("div", { attrs: { "data-id": "false_393409998877@c.us_ARCH1" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[10:00, 01/12/2026] Old Colleague: " } }, [
            h("span", { classes: ["selectable-text"], text: "See you next year" }),
          ]),
        ]),
      ]),
    ]);
    expect(findArchivedDrawer(archivedDoc as unknown as DocumentLike)).not.toBeNull();
    const archRes = extractWhatsAppFromDOM(archivedDoc as unknown as DocumentLike, "https://web.whatsapp.com/");
    expect(archRes.diagnostics.inArchivedView).toBe(true);
    expect(archRes.batch.surface).toBe("archived_chat");
    expect(archRes.batch.chats[0]).toMatchObject({ title: "Old Colleague", is_archived: true });
    expect(archRes.batch.chats[1]).toMatchObject({
      jid: "393409998877@c.us",
      title: "Old Colleague",
      is_archived: true,
    });
    expect(archRes.batch.messages[0]).toMatchObject({
      chat_title: "Old Colleague",
      chat_is_archived: true,
      body: "See you next year",
    });
  });

  it("sorts virtualized sidebar rows by translateY, parses sidebar timestamps, and extracts avatars while skipping emojis", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "pane-side" }, [
        // Intentionally out of visual order in DOM (like WhatsApp Web's virtualized list!)
        h("div", { attrs: { role: "listitem", style: "transform: translateY(144px);" } }, [
          h("img", { attrs: { src: "https://pps.whatsapp.net/v/t61.24694-24/mamma.jpg" } }),
          h("span", { attrs: { title: "Mamma TRE" }, text: "Mamma TRE" }),
          h("span", { attrs: { "data-testid": "cell-frame-secondary" }, text: "12/16/2026" }),
          h("span", { attrs: { title: "Video call" }, text: "Video call" }),
        ]),
        h("div", { attrs: { role: "listitem", style: "transform: translateY(0px);" } }, [
          h("img", { attrs: { src: "https://pps.whatsapp.net/v/t61.24694-24/ada.jpg" } }),
          h("span", { attrs: { title: "Ada Montemagno" }, text: "Ada Montemagno" }),
          h("span", { attrs: { "data-testid": "cell-frame-secondary" }, text: "12/17/2026" }),
          h("span", { attrs: { "data-testid": "last-msg-text" } }, [
            h("img", { classes: ["emoji"], attrs: { src: "https://web.whatsapp.com/emoji.png", alt: "❤️" } }),
          ]),
        ]),
        h("div", { attrs: { role: "listitem", style: "transform: translateY(72px);" } }, [
          h("img", { classes: ["emoji"], attrs: { src: "https://pps.whatsapp.net/emoji.png", alt: "🙂" } }),
          h("span", { attrs: { title: "Conni KITA" }, text: "Conni KITA" }),
          h("span", { attrs: { title: "Danke! You too." }, text: "Danke! You too." }),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(batch.chats.map((c) => [c.title, c.list_order, c.avatar_url])).toEqual([
      ["Ada Montemagno", 1, "https://pps.whatsapp.net/v/t61.24694-24/ada.jpg"],
      ["Conni KITA", 73, undefined],
      ["Mamma TRE", 145, "https://pps.whatsapp.net/v/t61.24694-24/mamma.jpg"],
    ]);
    expect(batch.chats[0].last_message_preview).toBe("❤️");
    expect(batch.chats[0].last_message_at).toBe(
      new Date(2026, 11, 17, 12, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
    );
    expect(batch.chats[2].last_message_at).toBe(
      new Date(2026, 11, 16, 12, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
    );

    const refNow = new Date(2026, 11, 27, 18, 0, 0); // Sun Dec 27 2026
    expect(parseSidebarTimestamp("Friday", refNow)).toContain("2026-12-25");
    expect(parseSidebarTimestamp("Yesterday", refNow)).toContain("2026-12-26");
    expect(extractAvatarUrl(docRoot.querySelector("#pane-side"))).toBe("https://pps.whatsapp.net/v/t61.24694-24/mamma.jpg");
  });

  it("auto-detects US MDY date order from unambiguous sidebar dates even with 24h clock", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "pane-side" }, [
        h("div", { attrs: { role: "listitem", style: "transform: translateY(0px);" } }, [
          h("span", { attrs: { title: "Aspiring founders" }, text: "Aspiring founders" }),
          h("span", { attrs: { "data-testid": "cell-frame-secondary" }, text: "12/19/2026" }),
        ]),
      ]),
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { attrs: { dir: "auto" }, text: "Aspiring founders" })]),
        h("div", { attrs: { "data-id": "false_120363012345678@g.us_DEC7_491523@c.us" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[21:44, 12/07/2026] +49 1523: " } }, [
            h("span", { classes: ["selectable-text"], text: "Date 09. December" }),
          ]),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    const expectedDec7 = new Date(2026, 11, 7, 21, 44, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z");
    expect(batch.messages[0].sent_at).toBe(expectedDec7);
  });

  it("anchors audio/emoji messages from non-role-row date dividers and neighboring text messages without inventing Today", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { attrs: { dir: "auto" }, text: "Zio #blackberry" })]),
        // Non-[role="row"] date divider pill (modern WhatsApp Web)
        h("div", { attrs: { tabindex: "-1" } }, [h("span", { attrs: { dir: "auto" }, text: "10/30/2026" })]),
        // Outgoing audio without data-pre-plain-text right after Oct 30 divider
        h("div", { attrs: { "data-id": "true_393401234567@c.us_AUD1" } }, [
          h("span", { attrs: { "data-icon": "audio-play" } }),
          h("div", { attrs: { "data-testid": "msg-meta" } }, [h("span", { text: "20:26" })]),
        ]),
        // Text message on Dec 10 (MDY)
        h("div", { attrs: { "data-id": "false_393401234567@c.us_TXT1" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[11:17, 12/10/2026] Zio #blackberry: " } }, [
            h("span", { classes: ["selectable-text"], text: "Allora Albert." }),
          ]),
        ]),
        // Emoji-only message right after Dec 10 text (no divider between them -> must inherit Dec 10, NOT Today!)
        h("div", { attrs: { "data-id": "false_393401234567@c.us_EMO1" } }, [
          h("span", { classes: ["selectable-text"] }, [
            h("img", { classes: ["emoji"], attrs: { src: "https://web.whatsapp.com/e.png", alt: "😳" } }),
          ]),
          h("div", { attrs: { "data-testid": "msg-meta" } }, [h("span", { text: "16:41" })]),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(batch.messages.length).toBe(3);
    expect(batch.messages[0].sent_at).toBe(
      new Date(2026, 9, 30, 20, 26, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
    );
    expect(batch.messages[1].sent_at).toBe(
      new Date(2026, 11, 10, 11, 17, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
    );
    expect(batch.messages[2].sent_at).toBe(
      new Date(2026, 11, 10, 16, 41, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
    );
  });

  it("extracts group members with avatars, push names, phones, bios, and admin roles from Group Info drawer", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [
          h("span", { attrs: { title: "Full Day with Aemal at NLND" }, text: "Full Day with Aemal at NLND" }),
          h("span", { attrs: { title: "~ Adeel, ~ Aemal Sayer, You" }, text: "~ Adeel, ~ Aemal Sayer, You" }),
        ]),
        h("div", { attrs: { "data-id": "false_120363012345678@g.us_M1_491751112233@c.us" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[09:58, 12/16/2026] Aemal Sayer: " } }, [
            h("span", { classes: ["selectable-text"], text: "Welcome!" }),
          ]),
        ]),
      ]),
      h("aside", { attrs: { "data-testid": "drawer-right" } }, [
        h("div", { attrs: { "data-testid": "group-info-description" }, text: "Berlin AI founder day" }),
        h("div", { attrs: { role: "listitem" } }, [
          h("img", { attrs: { src: "https://pps.whatsapp.net/v/aemal.jpg" } }),
          h("span", { attrs: { title: "+49 175 1112233" }, text: "+49 175 1112233" }),
          h("span", { attrs: { dir: "auto" }, text: "~ Aemal Sayer" }),
          h("span", { attrs: { dir: "auto" }, text: "Group admin" }),
          h("span", { attrs: { dir: "auto" }, text: "Building AI communities" }),
        ]),
        h("div", { attrs: { role: "listitem" } }, [
          h("span", { attrs: { title: "Add member" }, text: "Add member" }),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(batch.members).toEqual([
      {
        chat_jid: "120363012345678@g.us",
        chat_title: "Full Day with Aemal at NLND",
        display_name: "+49 175 1112233",
        push_name: "Aemal Sayer",
        phone: "+49 175 1112233",
        role: "admin",
        about: "Building AI communities",
        avatar_url: "https://pps.whatsapp.net/v/aemal.jpg",
        is_self: undefined,
      },
    ]);
  });

  it("extracts WhatsApp Web video/voice call bubbles with duration and date-divider timestamp", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { attrs: { dir: "auto" }, text: "Mamma TRE" })]),
        h("div", { attrs: { tabindex: "-1" } }, [h("span", { text: "Yesterday" })]),
        h("div", { classes: ["message-out"], attrs: { "data-id": "true_393401112233@c.us_CALL1" } }, [
          h("span", { attrs: { "data-icon": "tail-out" } }, [h("svg", {}, [h("title", { text: "tail-out" })])]),
          h("span", { attrs: { "data-icon": "video-call" } }, [
            h("svg", {}, [h("title", { text: "wds-ic-call-video-made-filled" })]),
          ]),
          h("div", {}, [
            h("span", { text: "Video call" }),
            h("span", { text: "19 minutes" }),
          ]),
          h("div", { attrs: { "data-testid": "msg-meta" } }, [h("span", { text: "21:41" })]),
        ]),
      ]),
    ]);

    const { batch } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(batch.messages.length).toBe(1);
    expect(batch.messages[0]).toMatchObject({
      chat_title: "Mamma TRE",
      media_type: "call",
      body: "Video call · 19 minutes",
      is_from_me: true,
      sent_precision: "minute",
    });
  });

  it("finds 'get older messages from your phone' pill and inline photo download pills while skipping PDFs and forward buttons", () => {
    const olderBtn = h("button", {}, [
      h("span", { attrs: { dir: "auto" }, text: "Click here to get older messages from your phone." }),
    ]);
    const photoDownloadBtn = h("button", {}, [
      h("span", { attrs: { "data-icon": "media-download" } }),
      h("span", { text: "177 kB" }),
    ]);
    const forwardBtn = h("button", { attrs: { "aria-label": "Forward message" } }, [
      h("span", { attrs: { "data-icon": "forward" } }),
    ]);
    const pdfDownloadBtn = h("button", { attrs: { "aria-label": "Download" } }, [
      h("span", { attrs: { "data-icon": "download" } }),
    ]);

    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [h("span", { text: "Mamma TRE" })]),
        olderBtn,
        // Undownloaded photo bubble
        h("div", { attrs: { "data-id": "false_393401112233@c.us_PHOTO1" } }, [
          photoDownloadBtn,
          forwardBtn,
        ]),
        // PDF document bubble (must NEVER be clicked!)
        h("div", { attrs: { "data-id": "false_393401112233@c.us_PDF1" } }, [
          h("span", { attrs: { "data-icon": "document" } }),
          h("span", { text: "Report.pdf" }),
          pdfDownloadBtn,
        ]),
      ]),
    ]);

    expect(findOlderMessagesTrigger(docRoot as unknown as DocumentLike)).toBe(olderBtn);
    const mediaBtns = findInlineMediaDownloadButtons(docRoot as unknown as DocumentLike);
    expect(mediaBtns).toEqual([photoDownloadBtn]);
  });
});

describe("parsePrePlainText", () => {
  it("parses EU/IT 24h and US 12h formats cleanly in local timezone", () => {
    const expectedIso = new Date(2026, 11, 27, 14, 22, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z");
    const eu = parsePrePlainText("[14:22, 27/12/2026] Ada Lovelace: ");
    expect(eu).toEqual({
      sentAt: expectedIso,
      sentPrecision: "minute",
      senderName: "Ada Lovelace",
    });

    const us = parsePrePlainText("[2:22\u202fPM, 12/27/2026] Grace Hopper: ");
    expect(us).toEqual({
      sentAt: expectedIso,
      sentPrecision: "minute",
      senderName: "Grace Hopper",
    });
  });
});

describe("extractWhatsAppFromDOM", () => {
  it("extracts sidebar chats, active group messages with quoted replies & media, and right drawer contact info", () => {
    const docRoot = h("div", {}, [
      // Sidebar
      h("div", { id: "pane-side" }, [
        h("div", { attrs: { role: "listitem" } }, [
          h("span", { attrs: { title: "Ada Lovelace" }, text: "Ada Lovelace" }),
          h("span", { attrs: { title: "See you tomorrow!" }, text: "See you tomorrow!" }),
        ]),
        h("div", { attrs: { role: "listitem" } }, [
          h("span", { attrs: { title: "Founders Group" }, text: "Founders Group" }),
          h("span", { attrs: { title: "Let's ship Echo" }, text: "Let's ship Echo" }),
        ]),
      ]),
      // Active chat (#main)
      h("div", { id: "main" }, [
        h("header", {}, [
          h("span", {
            attrs: { "data-testid": "conversation-info-header-chat-title", title: "Ada Lovelace" },
            text: "Ada Lovelace",
          }),
        ]),
        h("div", { attrs: { "data-id": "false_393401234567@c.us_MSG1" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[14:22, 27/12/2026] Ada Lovelace: " } }, [
            h("div", { attrs: { "data-testid": "quoted-message" } }, [
              h("span", { attrs: { dir: "auto" }, text: "You" }),
              h("span", { attrs: { dir: "auto" }, text: "Are we still on for 8pm?" }),
            ]),
            h("span", { classes: ["selectable-text"], text: "Yes, see you at 8pm!" }),
          ]),
        ]),
        h("div", { attrs: { "data-id": "true_393401234567@c.us_MSG2" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[14:25, 27/12/2026] Alberto: " } }, [
            h("div", { attrs: { "aria-label": "Open picture" } }),
            h("span", { classes: ["selectable-text"], text: "Here is the venue map" }),
          ]),
        ]),
      ]),
      // Right-hand Contact Info drawer
      h("aside", { attrs: { "data-testid": "drawer-right" } }, [
        h("span", { text: "+39 340 123 4567" }),
        h("div", { attrs: { "data-testid": "contact-info-about" }, text: "Building the Analytical Engine" }),
      ]),
    ]);

    const { batch, diagnostics } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );

    expect(diagnostics.hasPaneSide).toBe(true);
    expect(diagnostics.hasMain).toBe(true);
    expect(diagnostics.hasRightDrawer).toBe(true);
    expect(diagnostics.sidebarRowsFound).toBe(2);
    expect(diagnostics.messagesExtracted).toBe(2);

    // Sidebar + active chat
    expect(batch.chats.length).toBe(3);
    expect(batch.chats[0]).toMatchObject({ title: "Ada Lovelace", is_archived: false, list_order: 1, last_message_preview: "See you tomorrow!" });
    expect(batch.chats[2]).toMatchObject({ jid: "393401234567@c.us", title: "Ada Lovelace", chat_type: "dm" });

    // Messages
    expect(batch.messages[0]).toMatchObject({
      chat_jid: "393401234567@c.us",
      message_uid: "false_393401234567@c.us_MSG1",
      sender_name: "Ada Lovelace",
      body: "Yes, see you at 8pm!",
      quoted_sender: "You",
      quoted_body: "Are we still on for 8pm?",
      sent_at: new Date(2026, 11, 27, 14, 22, 0, 0).toISOString().replace(/\.\d{3}Z$/, "Z"),
      is_from_me: false,
    });
    expect(batch.messages[1]).toMatchObject({
      message_uid: "true_393401234567@c.us_MSG2",
      sender_name: "Alberto",
      body: "Here is the venue map",
      media_type: "photo",
      is_from_me: true,
    });

    // Right drawer contact enrichment
    expect(batch.contacts).toEqual([
      {
        jid: "393401234567@c.us",
        phone: "+39 340 123 4567",
        full_name: "Ada Lovelace",
        about: "Building the Analytical Engine",
      },
    ]);
  });

  it("detects group chats from comma-separated header subtitle and @g.us JID", () => {
    const docRoot = h("div", {}, [
      h("div", { id: "main" }, [
        h("header", {}, [
          h("span", { attrs: { title: "Founders Group" }, text: "Founders Group" }),
          h("span", { attrs: { title: "Ada, Grace, You" }, text: "Ada, Grace, You" }),
        ]),
        h("div", { attrs: { "data-id": "false_120363012345678@g.us_G1_393401234567@c.us" } }, [
          h("div", { attrs: { "data-pre-plain-text": "[09:15, 27/12/2026] Ada: " } }, [
            h("span", { classes: ["selectable-text"], text: "Morning team!" }),
          ]),
        ]),
      ]),
    ]);

    const { batch, diagnostics } = extractWhatsAppFromDOM(
      docRoot as unknown as DocumentLike,
      "https://web.whatsapp.com/",
    );
    expect(diagnostics.activeChatIsGroup).toBe(true);
    expect(batch.chats[0]).toMatchObject({
      jid: "120363012345678@g.us",
      title: "Founders Group",
      chat_type: "group",
      participant_names: "Ada, Grace, You",
    });
    expect(batch.messages[0]).toMatchObject({
      chat_type: "group",
      sender_jid: "393401234567@c.us",
      sender_name: "Ada",
      body: "Morning team!",
    });
  });
});
