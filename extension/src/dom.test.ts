import { describe, expect, it } from "vitest";
import {
  extractWhatsAppFromDOM,
  parseDataId,
  parsePrePlainText,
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
  });
});

describe("parsePrePlainText", () => {
  it("parses EU/IT 24h and US 12h formats cleanly", () => {
    const eu = parsePrePlainText("[14:22, 27/12/2026] Ada Lovelace: ");
    expect(eu).toEqual({
      sentAt: "2026-12-27T14:22:00Z",
      sentPrecision: "minute",
      senderName: "Ada Lovelace",
    });

    const us = parsePrePlainText("[2:22\u202fPM, 12/27/2026] Grace Hopper: ");
    expect(us).toEqual({
      sentAt: "2026-12-27T14:22:00Z",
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
    expect(batch.chats[0]).toEqual({ title: "Ada Lovelace", last_message_preview: "See you tomorrow!" });
    expect(batch.chats[2]).toEqual({ jid: "393401234567@c.us", title: "Ada Lovelace", chat_type: "dm", participant_names: undefined });

    // Messages
    expect(batch.messages[0]).toMatchObject({
      chat_jid: "393401234567@c.us",
      message_uid: "false_393401234567@c.us_MSG1",
      sender_name: "Ada Lovelace",
      body: "Yes, see you at 8pm!",
      quoted_sender: "You",
      quoted_body: "Are we still on for 8pm?",
      sent_at: "2026-12-27T14:22:00Z",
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
