import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageSender } from "./message-queue.js";
import type { InboundMessageStore } from "./inbound-message-store.js";
import type {
  SupportConversationState,
  SupportConversationStore,
} from "./conversation-store.js";
import type { WhatsAppSelfServiceApi } from "./self-service-client.js";
import {
  buildSupportReply,
  CustomerSupportBot,
  extractSupportMessageText,
  isDirectCustomerJid,
  type SupportInteractiveMessage,
} from "./support-bot.js";

function createBot(options: { failFirstSend?: boolean } = {}) {
  const states = new Map<string, "processing" | "sent" | "failed">();
  const sent: Array<{ jid: string; text: string }> = [];
  let sendAttempts = 0;
  const store: InboundMessageStore = {
    async claim(messageId) {
      const state = states.get(messageId);
      if (state === "sent" || state === "processing") return false;
      states.set(messageId, "processing");
      return true;
    },
    async markSent(messageId) {
      states.set(messageId, "sent");
    },
    async markFailed(messageId) {
      states.set(messageId, "failed");
    },
  };
  const sender: MessageSender = {
    canSend: () => true,
    async sendText(jid, text) {
      sendAttempts += 1;
      if (options.failFirstSend && sendAttempts === 1) {
        throw new Error("temporary send failure");
      }
      sent.push({ jid, text });
      return { messageId: "reply-1" };
    },
  };
  return { bot: new CustomerSupportBot(store, sender), sent, states };
}

test("provides safe, curated FAQ replies in Swahili and English", () => {
  assert.match(buildSupportReply("MENU"), /Michango/);
  assert.match(buildSupportReply("help"), /Contributions/);
  assert.match(buildSupportReply("4"), /Usishiriki|Usitume|Usiushiriki/);
  assert.match(buildSupportReply("forgot password"), /Forgot password/);
  assert.match(buildSupportReply("3", "en"), /cannot approve loans/);
});

test("extracts language choices from WhatsApp native-flow replies", () => {
  for (const id of ["LANGUAGE_SW", "LANGUAGE_EN"]) {
    assert.equal(
      extractSupportMessageText({
        interactiveResponseMessage: {
          nativeFlowResponseMessage: {
            name: "quick_reply",
            paramsJson: JSON.stringify({ display_text: id, id }),
          },
        },
      }),
      id
    );
  }
});

test("only handles direct customer chats and replies to an inbound message once", async () => {
  const { bot, sent } = createBot();
  assert.equal(isDirectCustomerJid("255712345678@s.whatsapp.net"), true);
  assert.equal(isDirectCustomerJid("12345@g.us"), false);

  const message = {
    id: "inbound-1",
    remoteJid: "255712345678@s.whatsapp.net",
    fromMe: false,
    text: "MENU",
  };
  assert.equal(await bot.handle({ ...message, fromMe: true }), "ignored");
  assert.equal(
    await bot.handle({ ...message, remoteJid: "12345@g.us" }),
    "ignored"
  );
  assert.equal(await bot.handle(message), "replied");
  assert.equal(await bot.handle(message), "duplicate");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, message.remoteJid);
  assert.match(sent[0].text, /Karibu VICOBA Kidigitali/);
});

test("allows a failed customer reply to be retried", async () => {
  const { bot, states } = createBot({ failFirstSend: true });
  const message = {
    id: "inbound-failed",
    remoteJid: "255712345678@s.whatsapp.net",
    fromMe: false,
    text: "msaada",
  };

  await assert.rejects(bot.handle(message));
  assert.equal(states.get(message.id), "failed");
  assert.equal(await bot.handle(message), "replied");
  assert.equal(states.get(message.id), "sent");
});

test("sends a text menu when WhatsApp rejects the interactive menu", async () => {
  const states = new Map<string, SupportConversationState>();
  const conversations: SupportConversationStore = {
    async get(jid) {
      const state = states.get(jid);
      return state ? structuredClone(state) : null;
    },
    async save(jid, state) {
      states.set(jid, structuredClone(state));
    },
  };
  const sentTexts: string[] = [];
  const interactiveErrors: unknown[] = [];
  const store: InboundMessageStore = {
    async claim() { return true; },
    async markSent() {},
    async markFailed() {},
  };
  const sender: MessageSender = {
    canSend: () => true,
    async sendText(_jid, text) {
      sentTexts.push(text);
      return {};
    },
    async sendInteractive() {
      throw new Error("interactive message rejected");
    },
  };
  const jid = "255712345678@s.whatsapp.net";
  states.set(jid, {
    language: null,
    screen: "language",
    registered: false,
    accountStatus: null,
    hasAccessPin: null,
    accessToken: null,
    tokenExpiresAt: null,
    selectedGroupId: null,
    pendingAction: null,
  });
  const bot = new CustomerSupportBot(store, sender, {
    conversations,
    onInteractiveError: (error) => interactiveErrors.push(error),
  });

  assert.equal(await bot.handle({
    id: "language-choice-fallback",
    remoteJid: jid,
    fromMe: false,
    text: "LANGUAGE_EN",
  }), "replied");
  assert.equal(interactiveErrors.length, 1);
  assert.match(sentTexts[0], /About the platform/);
});

test("opens the menu for a first-message MENU and routes numbered text choices", async () => {
  const states = new Map<string, SupportConversationState>();
  const conversations: SupportConversationStore = {
    async get(jid) {
      const state = states.get(jid);
      return state ? structuredClone(state) : null;
    },
    async save(jid, state) {
      states.set(jid, structuredClone(state));
    },
  };
  const sentTexts: string[] = [];
  const store: InboundMessageStore = {
    async claim() { return true; },
    async markSent() {},
    async markFailed() {},
  };
  const sender: MessageSender = {
    canSend: () => true,
    async sendText(_jid, text) {
      sentTexts.push(text);
      return {};
    },
    async sendInteractive() {
      throw new Error("interactive messages unavailable");
    },
  };
  const bot = new CustomerSupportBot(store, sender, { conversations });
  const jid = "255712345678@s.whatsapp.net";

  assert.equal(await bot.handle({
    id: "first-menu",
    remoteJid: jid,
    fromMe: false,
    text: "MENU",
  }), "replied");
  assert.match(sentTexts[0], /1\. Kuhusu mfumo/);
  assert.equal(states.get(jid)?.screen, "guest_menu");

  assert.equal(await bot.handle({
    id: "first-menu-choice",
    remoteJid: jid,
    fromMe: false,
    text: "1",
  }), "replied");
  assert.match(sentTexts[1], /Kuhusu VICOBA Kidigitali/);

  const languageJid = "255712345679@s.whatsapp.net";
  assert.equal(await bot.handle({
    id: "language-greeting",
    remoteJid: languageJid,
    fromMe: false,
    text: "hello",
  }), "replied");
  assert.match(sentTexts[2], /1\. Kiswahili/);
  assert.equal(await bot.handle({
    id: "language-number-choice",
    remoteJid: languageJid,
    fromMe: false,
    text: "2",
  }), "replied");
  assert.match(sentTexts[3], /1\. About the platform/);
});

test("requires a WhatsApp PIN before requesting and returning member data", async () => {
  const inbound = new Map<string, "processing" | "sent" | "failed">();
  const conversationsByJid = new Map<string, SupportConversationState>();
  const conversations: SupportConversationStore = {
    async get(jid) {
      const state = conversationsByJid.get(jid);
      return state ? structuredClone(state) : null;
    },
    async save(jid, state) {
      conversationsByJid.set(jid, structuredClone(state));
    },
  };
  const messages: Array<{ jid: string; text?: string; interactive?: SupportInteractiveMessage }> = [];
  const memberDataCalls: Array<{ accessToken: string; action: string }> = [];
  const supportReportCalls: Array<{ description: string; consentToSubmit: true }> = [];
  const groups = Array.from({ length: 11 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    name: `Group ${index + 1}`,
    status: "active",
    role: "member",
    membership_status: "active",
  }));
  const service: WhatsAppSelfServiceApi = {
    async identify() {
      return {
        registered: true,
        accountStatus: "active",
        hasAccessPin: true,
      };
    },
    async verifyPin(_phone, pin) {
      assert.equal(pin, "1234");
      return {
        accessToken: "short-lived-test-grant",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sessionSeconds: 60,
      };
    },
    async memberData<T>(accessToken: string, action: string): Promise<T> {
      memberDataCalls.push({ accessToken, action });
      if (action === "groups") return groups as T;
      const profile: unknown = { fullName: "Asha Member", phoneLast4: "5678" };
      return profile as T;
    },
    async submitSupportReport(input) {
      supportReportCalls.push({
        description: input.description,
        consentToSubmit: input.consentToSubmit,
      });
      return { reportId: "report-test", status: "received" };
    },
  };
  const store: InboundMessageStore = {
    async claim(id) {
      if (inbound.has(id)) return false;
      inbound.set(id, "processing");
      return true;
    },
    async markSent(id) {
      inbound.set(id, "sent");
    },
    async markFailed(id) {
      inbound.set(id, "failed");
    },
  };
  const sender: MessageSender = {
    canSend: () => true,
    async sendText(jid, text) {
      messages.push({ jid, text });
      return {};
    },
    async sendInteractive(jid, interactive) {
      messages.push({ jid, interactive });
      return {};
    },
  };
  let bot = new CustomerSupportBot(store, sender, { conversations, selfService: service });
  const jid = "255712345678@s.whatsapp.net";
  let id = 0;
  const send = (text: string) =>
    bot.handle({
      id: `self-service-${++id}`,
      remoteJid: jid,
      fromMe: false,
      text,
    });

  await send("hello");
  assert.ok(messages[0].interactive && "replyButtons" in messages[0].interactive);
  await send("LANGUAGE_EN");
  assert.ok(messages[1].interactive && "list" in messages[1].interactive);
  assert.equal(messages[1].interactive.list.title, "Member services");
  assert.ok(messages[1].interactive.list.sections[0].rows.every(
    (row) => row.title.length <= 24
  ));
  assert.equal(JSON.stringify(messages[1]).includes("Asha Member"), false);
  bot = new CustomerSupportBot(store, sender, { conversations, selfService: service });
  await send("MENU");
  assert.ok(messages[2].interactive && "list" in messages[2].interactive);
  assert.equal(messages[2].interactive.list.sections[0].rows[0].title, "Verify WhatsApp PIN");
  assert.equal(memberDataCalls.length, 0);
  await send("DATA_PROFILE");
  assert.equal(memberDataCalls.length, 0);
  assert.match(messages[messages.length - 1].text ?? "", /Verify your PIN/i);

  await send("1234");
  assert.ok(messages.some((entry) => entry.text?.includes("PIN verified")));
  assert.equal(messages.some((entry) => entry.text?.includes("short-lived-test-grant")), false);
  assert.deepEqual(memberDataCalls, [{
    accessToken: "short-lived-test-grant",
    action: "profile",
  }]);
  assert.match(
    JSON.stringify(messages[messages.length - 1]),
    /Asha Member/
  );

  await send("LANGUAGE_SW");
  const swahiliMenu = messages[messages.length - 1].interactive;
  assert.ok(swahiliMenu && "list" in swahiliMenu);
  assert.equal(swahiliMenu.list.title, "Huduma za mwanachama");
  assert.ok(swahiliMenu.list.sections[0].rows.every(
    (row) => row.title.length <= 24
  ));

  await send("GROUP_MENU");
  await send("SWITCH_GROUP");
  const firstGroupPage = messages.slice().reverse().find((entry) =>
    entry.interactive && "list" in entry.interactive &&
    entry.interactive.list.title === "Chagua kikundi"
  )?.interactive;
  assert.ok(firstGroupPage && "list" in firstGroupPage);
  if (!firstGroupPage || !("list" in firstGroupPage)) {
    throw new Error("Expected the first group page list.");
  }
  assert.equal(firstGroupPage.list.sections[0].rows.length, 10);
  await send("GROUPS_NEXT_PAGE");
  const finalGroupPage = messages.slice().reverse().find((entry) =>
    entry.interactive && "list" in entry.interactive &&
    entry.interactive.list.title === "Chagua kikundi"
  )?.interactive;
  assert.ok(finalGroupPage && "list" in finalGroupPage);
  if (!finalGroupPage || !("list" in finalGroupPage)) {
    throw new Error("Expected the final group page list.");
  }
  assert.equal(finalGroupPage.list.sections[0].rows.length, 1);
  await send(groups[10].id);
  const selectedGroupMenu = messages[messages.length - 1].interactive;
  assert.ok(selectedGroupMenu && "list" in selectedGroupMenu);
  if (!selectedGroupMenu || !("list" in selectedGroupMenu)) {
    throw new Error("Expected the selected group menu.");
  }
  assert.equal(selectedGroupMenu.list.title, "Vikundi vyangu");

  await send("MENU");
  await send("SUPPORT_START");
  await send("SUPPORT_TOPIC_NYINGINE");
  await send("The menu is not loading");
  assert.equal(supportReportCalls.length, 0);
  await send("SUPPORT_CONFIRM");
  assert.deepEqual(supportReportCalls, [{
    description: "The menu is not loading",
    consentToSubmit: true,
  }]);
  assert.match(messages[messages.length - 1].text ?? "", /report-test/);
});
