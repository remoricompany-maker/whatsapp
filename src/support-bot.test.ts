import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateWAMessageContent,
  getBizNodeForMessage,
  type WAMessage,
} from "@whiskeysockets/baileys";
import type { MessageSender } from "./message-queue.js";
import type { InboundMessageStore } from "./inbound-message-store.js";
import type {
  SupportConversationState,
  SupportConversationStore,
} from "./conversation-store.js";
import {
  SelfServiceError,
  type MemberIdentity,
  type MemberDataOptions,
  type SupportGroup,
  type WhatsAppGrant,
  type WhatsAppSelfServiceApi,
} from "./self-service-client.js";
import {
  buildSupportReply,
  CustomerSupportBot,
  extractSupportMessageText,
  isDirectCustomerJid,
  type SupportInteractiveMessage,
} from "./support-bot.js";

type SentEntry = { jid: string; text?: string; interactive?: SupportInteractiveMessage };

function listInfo(interactive: SupportInteractiveMessage | undefined) {
  if (interactive && "replyButtons" in interactive) {
    return {
      body: interactive.replyButtons.body,
      rows: interactive.replyButtons.buttons.map((button) => ({
        id: button.id,
        title: button.text,
      })),
      button: { title: "Quick replies" },
      message: interactive,
    };
  }
  if (interactive && "interactive" in interactive) {
    const button = interactive.interactive.nativeFlow.buttons[0];
    if (button?.type === "single_select") {
      return {
        body: interactive.interactive.body,
        rows: button.sections.flatMap((section) => section.rows),
        button,
        message: interactive,
      };
    }
  }
  if (interactive && "list" in interactive) {
    return {
      body: interactive.list.body,
      rows: interactive.list.sections.flatMap((section) => section.rows),
      button: { title: interactive.list.buttonText },
      message: interactive,
    };
  }
  return null;
}

function lastList(entries: SentEntry[]) {
  return listInfo([...entries].reverse().find((entry) => entry.interactive)?.interactive);
}

function findList(entries: SentEntry[], title: string) {
  return listInfo(
    [...entries].reverse().find((entry) => {
      const info = listInfo(entry.interactive);
      return info?.body.includes(title) ?? false;
    })?.interactive
  );
}

function nativeReply(
  message: WAMessage["message"]
): { id?: string; text?: string } {
  const text = extractSupportMessageText(message);
  assert.ok(text, "expected an interactive selection to be extracted");
  return { text };
}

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
  assert.equal(
    extractSupportMessageText({
      templateButtonReplyMessage: {
        selectedDisplayText: "Savings Group",
        selectedId: "group-savings",
      },
    }),
    "group-savings"
  );
});

test("sends list options as supported native quick replies", async () => {
  const harness = createHarness({ identity: activeMember });
  await harness.send("hello");
  await harness.send("LANGUAGE_EN");

  const menu = listInfo(harness.lastInteractive());
  assert.ok(menu);
  assert.ok("replyButtons" in menu.message);
  assert.ok(menu.rows.length > 0 && menu.rows.length <= 10);

  const generated = await generateWAMessageContent(menu.message, {});
  const nativeFlowButtons = generated.interactiveMessage?.nativeFlowMessage?.buttons;
  assert.equal(nativeFlowButtons?.length, menu.rows.length);
  assert.ok(nativeFlowButtons?.every((button) => button.name === "quick_reply"));
  assert.ok(getBizNodeForMessage(generated));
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
  assert.match(sent[0].text, /Chagua lugha|Choose language/);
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

test("asks for language on first contact and routes numbered text choices", async () => {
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
    id: "first-message-menu",
    remoteJid: jid,
    fromMe: false,
    text: "MENU",
  }), "replied");
  assert.match(sentTexts[0], /1\. Kiswahili/);
  assert.equal(states.get(jid)?.screen, "language");

  assert.equal(await bot.handle({
    id: "first-language-choice",
    remoteJid: jid,
    fromMe: false,
    text: "1",
  }), "replied");
  assert.match(sentTexts[1], /1\. Kuhusu mfumo/);
  assert.equal(states.get(jid)?.screen, "guest_menu");

  assert.equal(await bot.handle({
    id: "guest-topic-choice",
    remoteJid: jid,
    fromMe: false,
    text: "1",
  }), "replied");
  assert.match(sentTexts[2], /Kuhusu VICOBA Kidigitali/);

  const languageJid = "255712345679@s.whatsapp.net";
  assert.equal(await bot.handle({
    id: "language-greeting",
    remoteJid: languageJid,
    fromMe: false,
    text: "hello",
  }), "replied");
  assert.match(sentTexts[3], /1\. Kiswahili/);
  assert.equal(await bot.handle({
    id: "language-number-choice",
    remoteJid: languageJid,
    fromMe: false,
    text: "2",
  }), "replied");
  assert.match(sentTexts[4], /1\. About the platform/);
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
  const memberMenu = lastList(messages);
  assert.ok(memberMenu);
  assert.match(memberMenu.body, /Member services/);
  assert.ok(memberMenu.rows.every((row) => row.title.length <= 24));
  assert.equal(JSON.stringify(messages).includes("Asha Member"), false);
  assert.equal(messages.some((entry) => entry.text?.includes("Verify WhatsApp PIN")), false);
  bot = new CustomerSupportBot(store, sender, { conversations, selfService: service });
  await send("MENU");
  const refreshedMenu = lastList(messages);
  assert.ok(refreshedMenu);
  assert.equal(refreshedMenu.rows[0].title, "Verify WhatsApp PIN");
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
  const swahiliMenu = lastList(messages);
  assert.ok(swahiliMenu);
  assert.match(swahiliMenu.body, /Huduma za mwanachama/);
  assert.ok(swahiliMenu.rows.every((row) => row.title.length <= 24));

  await send("GROUP_MENU");
  await send("SWITCH_GROUP");
  const firstGroupPage = findList(messages, "Chagua kikundi");
  assert.ok(firstGroupPage, "Expected the first group page list.");
  assert.equal(firstGroupPage.rows.length, 10);
  assert.ok("replyButtons" in firstGroupPage.message);
  const generatedGroupPage = await generateWAMessageContent(firstGroupPage.message, {});
  const groupButtons = generatedGroupPage.interactiveMessage?.nativeFlowMessage?.buttons;
  assert.equal(groupButtons?.length, 10);
  assert.ok(groupButtons?.every((button) => button.name === "quick_reply"));
  await send("GROUPS_NEXT_PAGE");
  const finalGroupPage = findList(messages, "Chagua kikundi");
  assert.ok(finalGroupPage, "Expected the final group page list.");
  assert.equal(finalGroupPage.rows.length, 1);
  await send(nativeReply({
    templateButtonReplyMessage: {
      selectedDisplayText: groups[10].name,
      selectedId: groups[10].id,
    },
  }).text!);
  const selectedGroupMenu = lastList(messages);
  assert.ok(selectedGroupMenu, "Expected the selected group menu.");
  assert.match(selectedGroupMenu.body, /Vikundi vyangu/);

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

type HarnessConfig = {
  jid?: string;
  identity?: MemberIdentity;
  identifyError?: SelfServiceError;
  verifyGrant?: WhatsAppGrant;
  verifyError?: SelfServiceError;
  groups?: SupportGroup[];
  memberData?: (
    action: string,
    groupId?: string,
    options?: MemberDataOptions
  ) => unknown | Promise<unknown>;
  supportError?: boolean;
};

function createHarness(config: HarnessConfig = {}) {
  const jid = config.jid ?? "255712345678@s.whatsapp.net";
  const inbound = new Map<string, "processing" | "sent" | "failed">();
  const states = new Map<string, SupportConversationState>();
  const messages: Array<{
    jid: string;
    text?: string;
    interactive?: SupportInteractiveMessage;
  }> = [];
  const memberDataCalls: Array<{
    token: string;
    action: string;
    groupId?: string;
    options?: MemberDataOptions;
  }> = [];
  const pinCalls: string[] = [];
  const supportCalls: Array<{ description: string; consentToSubmit: true }> = [];

  const service: WhatsAppSelfServiceApi = {
    async identify() {
      if (config.identifyError) throw config.identifyError;
      return structuredClone(config.identity ?? { registered: false });
    },
    async verifyPin(_phone, pin) {
      pinCalls.push(pin);
      if (config.verifyError) throw config.verifyError;
      return config.verifyGrant ?? {
        accessToken: `grant-${pinCalls.length}`,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        sessionSeconds: 15 * 60,
      };
    },
    async memberData<T>(
      accessToken: string,
      action: string,
      groupId?: string,
      options: MemberDataOptions = {}
    ): Promise<T> {
      memberDataCalls.push({ token: accessToken, action, groupId, options });
      const result = await config.memberData?.(action, groupId, options);
      if (result !== undefined) return result as T;
      if (action === "groups") return (config.groups ?? []) as T;
      if (action === "profile") {
        return { fullName: "Asha Member", phoneLast4: "5678" } as T;
      }
      return {} as T;
    },
    async submitSupportReport(input) {
      supportCalls.push({
        description: input.description,
        consentToSubmit: input.consentToSubmit,
      });
      if (config.supportError) {
        throw new SelfServiceError("SUPPORT_UNAVAILABLE", 503);
      }
      return { reportId: "support-123", status: "received" };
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
    async sendText(targetJid, text) {
      messages.push({ jid: targetJid, text });
      return {};
    },
    async sendInteractive(targetJid, interactive) {
      messages.push({ jid: targetJid, interactive });
      return {};
    },
  };
  const conversations: SupportConversationStore = {
    async get(targetJid) {
      const state = states.get(targetJid);
      return state ? structuredClone(state) : null;
    },
    async save(targetJid, state) {
      states.set(targetJid, structuredClone(state));
    },
  };
  const makeBot = () =>
    new CustomerSupportBot(store, sender, { conversations, selfService: service });
  let bot = makeBot();
  let sequence = 0;

  return {
    jid,
    messages,
    memberDataCalls,
    pinCalls,
    supportCalls,
    service,
    state() {
      const state = states.get(jid);
      return state ? structuredClone(state) : null;
    },
    saveState(state: SupportConversationState) {
      states.set(jid, structuredClone(state));
    },
    restart() {
      bot = new CustomerSupportBot(store, sender, {
        conversations,
        selfService: service,
      });
    },
    send(text: string, options: { fromMe?: boolean; id?: string } = {}) {
      return bot.handle({
        id: options.id ?? `harness-${++sequence}`,
        remoteJid: jid,
        fromMe: options.fromMe ?? false,
        text,
      });
    },
    allText() {
      return messages
        .map((entry) => entry.text ?? JSON.stringify(entry.interactive ?? {}))
        .join("\n");
    },
    lastInteractive() {
      return [...messages].reverse().find((entry) => entry.interactive)?.interactive;
    },
    messageCount() {
      return messages.length;
    },
  };
}

const groupA: SupportGroup = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Savings Group",
  status: "active",
  role: "member",
  membership_status: "active",
};
const groupB: SupportGroup = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Emergency Group",
  status: "active",
  role: "treasurer",
  membership_status: "active",
};
const activeMember: MemberIdentity = {
  registered: true,
  accountStatus: "active",
  fullName: "Asha Member",
  hasAccessPin: true,
};

test("greets an identified member, persists language across a restart, and restricts inactive accounts", async () => {
  const harness = createHarness({ identity: activeMember });
  await harness.send("hello");
  await harness.send("LANGUAGE_EN");
  assert.match(harness.allText(), /Welcome back, Asha Member/);
  assert.equal(harness.state()?.language, "en");

  harness.restart();
  await harness.send("MENU");
  assert.match(harness.allText(), /Welcome back, Asha Member/);
  assert.match(harness.allText(), /Member services/);

  const inactive = createHarness({
    jid: "255712345679@s.whatsapp.net",
    identity: {
      registered: true,
      accountStatus: "suspended",
      fullName: "Inactive Member",
      hasAccessPin: true,
    },
  });
  await inactive.send("MENU");
  await inactive.send("LANGUAGE_SW");
  assert.equal(inactive.state()?.screen, "account_restricted");
  assert.match(inactive.allText(), /imesitishwa|suspended/i);
  assert.doesNotMatch(inactive.allText(), /Member services/);
  await inactive.send("DATA_PROFILE");
  assert.equal(inactive.memberDataCalls.length, 0);
});

test("handles no-group, one-group and multiple-group navigation with safe switching", async () => {
  const none = createHarness({ identity: activeMember, groups: [] });
  await none.send("MENU");
  await none.send("LANGUAGE_EN");
  await none.send("GROUP_MENU");
  await none.send("1234");
  assert.equal(none.state()?.screen, "group_menu");
  assert.match(none.allText(), /no active group memberships/i);

  const one = createHarness({ identity: activeMember, groups: [groupA] });
  await one.send("MENU");
  await one.send("LANGUAGE_EN");
  await one.send("GROUP_MENU");
  await one.send("1234");
  assert.equal(one.state()?.selectedGroupId, groupA.id);
  assert.match(one.allText(), /Selected group: Savings Group/);
  await one.send("DATA_GROUP_OVERVIEW");
  assert.ok(one.memberDataCalls.some((call) =>
    call.action === "group_overview" && call.groupId === groupA.id
  ));

  const many = createHarness({ identity: activeMember, groups: [groupA, groupB] });
  await many.send("MENU");
  await many.send("LANGUAGE_EN");
  await many.send("GROUP_MENU");
  await many.send("1234");
  assert.equal(many.state()?.screen, "selecting_group");
  await many.send(groupB.id);
  assert.equal(many.state()?.selectedGroupId, groupB.id);
  await many.send("SWITCH_GROUP");
  assert.equal(many.state()?.screen, "selecting_group");
  const picker = listInfo(many.lastInteractive());
  assert.ok(picker);
  assert.equal(picker.rows.length, 2);
  await many.send("1");
  assert.equal(many.state()?.selectedGroupId, groupA.id);
  await many.send("SWITCH_GROUP");
  await many.send("00000000-0000-4000-8000-999999999999");
  assert.match(many.allText(), /no longer an active membership/i);
  assert.notEqual(many.state()?.selectedGroupId, "00000000-0000-4000-8000-999999999999");
});

test("prompts for a new PIN after expiry and clears access to an unauthorised group", async () => {
  const harness = createHarness({
    identity: activeMember,
    groups: [groupA],
    memberData(action) {
      if (action === "group_overview") {
        throw new SelfServiceError("GROUP_ACCESS_DENIED", 403);
      }
      return undefined;
    },
  });
  await harness.send("MENU");
  await harness.send("LANGUAGE_EN");
  await harness.send("GROUP_MENU");
  await harness.send("1234");
  await harness.send("DATA_GROUP_OVERVIEW");
  assert.match(harness.allText(), /cannot view that group/i);
  assert.equal(harness.state()?.selectedGroupId, null);

  const state = harness.state();
  assert.ok(state);
  harness.saveState({
    ...state!,
    tokenExpiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  const callsBeforeExpiry = harness.memberDataCalls.length;
  await harness.send("DATA_CONTRIBUTIONS");
  assert.equal(harness.memberDataCalls.length, callsBeforeExpiry);
  assert.equal(harness.state()?.screen, "awaiting_pin");
  assert.match(harness.allText(), /Verify your PIN/i);
});

test("formats authoritative record dates and currency and reports service failures honestly", async () => {
  const financial = createHarness({
    identity: activeMember,
    groups: [groupA],
    memberData(action) {
      if (action === "contributions") {
        return {
          currency: "USD",
          totals: [{ recorded_total: "150", pending_total: "0" }],
          records: [{
            category: "savings",
            amount: "150",
            status: "recorded",
            createdAt: "2026-01-05T10:30:00.000Z",
          }],
        };
      }
      return undefined;
    },
  });
  await financial.send("MENU");
  await financial.send("LANGUAGE_EN");
  await financial.send("START_PIN");
  await financial.send("1234");
  await financial.send("DATA_CONTRIBUTIONS");
  assert.match(financial.allText(), /2026-01-05/);
  assert.match(financial.allText(), /150 USD/);

  const notifications = createHarness({
    identity: activeMember,
    groups: [groupA],
    memberData(action) {
      if (action === "notifications") {
        throw new SelfServiceError("NOTIFICATIONS_UNAVAILABLE", 503);
      }
      return undefined;
    },
  });
  await notifications.send("MENU");
  await notifications.send("LANGUAGE_EN");
  await notifications.send("START_PIN");
  await notifications.send("1234");
  await notifications.send("DATA_NOTIFICATIONS");
  assert.match(notifications.allText(), /temporarily unavailable/i);

  const support = createHarness({ identity: activeMember, supportError: true });
  await support.send("MENU");
  await support.send("LANGUAGE_EN");
  await support.send("SUPPORT_START");
  await support.send("SUPPORT_TOPIC_NYINGINE");
  await support.send("The menu is not loading");
  await support.send("SUPPORT_CONFIRM");
  assert.equal(support.supportCalls.length, 1);
  assert.match(support.allText(), /no ticket was created/i);
  assert.equal(support.state()?.screen, "awaiting_support_confirmation");
});

test("handles invalid menu choices and ignores sent/OTP messages without changing context", async () => {
  const harness = createHarness();
  await harness.send("MENU");
  await harness.send("LANGUAGE_EN");
  assert.equal(harness.state()?.screen, "guest_menu");
  assert.equal(harness.state()?.language, "en");
  const beforeInvalid = harness.messageCount();
  await harness.send("99");
  assert.ok(harness.messageCount() > beforeInvalid);
  assert.match(harness.allText(), /not on this menu/i);
  assert.equal(harness.state()?.screen, "guest_menu");

  const beforeSent = harness.messageCount();
  assert.equal(await harness.send("MENU", { fromMe: true }), "ignored");
  assert.equal(harness.messageCount(), beforeSent);

  await harness.send("GUEST_ABOUT");
  assert.equal(harness.state()?.screen, "guest_page");
  assert.deepEqual(harness.state()?.menuOptions, []);
  await harness.send("1");
  assert.equal(harness.state()?.screen, "guest_menu");
  await harness.send("BACK");
  assert.equal(harness.state()?.screen, "guest_menu");
});

test("every first inbound message asks the guest to choose a language", async () => {
  const firstMessages = ["MENU", "START", "hello", "habari", "1", "random question"];
  for (const [index, text] of firstMessages.entries()) {
    const harness = createHarness({ jid: `2557123456${String(70 + index)}@s.whatsapp.net` });
    await harness.send(text);
    const picker = harness.lastInteractive();
    assert.ok(picker && "replyButtons" in picker, `expected a language picker for ${text}`);
    assert.match(harness.allText(), /Chagua lugha|Choose language/);
    assert.equal(harness.state()?.screen, "language");
  }
});

test("keeps the language picker when the backend lookup fails", async () => {
  const harness = createHarness({
    identifyError: new SelfServiceError("BACKEND_UNAVAILABLE", 503),
  });
  await harness.send("hello");
  assert.match(harness.allText(), /Chagua lugha|Choose language/);
  assert.equal(harness.state()?.screen, "language");
});

test("unrecognised text returns the current menu instead of static FAQ text", async () => {
  const harness = createHarness({ identity: activeMember });
  await harness.send("LANGUAGE_EN");
  await harness.send("random question");
  assert.match(harness.allText(), /recognise that choice/i);
  const menu = listInfo(harness.lastInteractive());
  assert.ok(menu);
  assert.match(menu.body, /Member services/);
  assert.equal(harness.state()?.screen, "member_menu");
});

test("does not show group data rows before PIN verification and group selection", async () => {
  const harness = createHarness({
    identity: activeMember,
    groups: [groupA, groupB],
  });
  await harness.send("LANGUAGE_EN");
  harness.saveState({
    ...harness.state()!,
    screen: "group_menu",
    selectedGroupId: null,
    selectedGroupName: null,
    accessToken: null,
    tokenExpiresAt: null,
    menuOptions: [{ id: "DATA_GROUP_OVERVIEW", title: "Group overview" }],
  });
  await harness.send("99");
  assert.match(harness.allText(), /Verify your PIN/i);
  assert.doesNotMatch(harness.allText(), /Group overview/i);
  assert.equal(harness.state()?.screen, "awaiting_pin");
  assert.equal(harness.memberDataCalls.length, 0);
});

test("guest member commands redirect to official registration instead of prompting for a PIN", async () => {
  const harness = createHarness();
  await harness.send("LANGUAGE_EN");
  await harness.send("DATA_PROFILE");
  assert.match(harness.allText(), /Registration is completed in the official/i);
  assert.doesNotMatch(harness.allText(), /Verify your PIN/i);
  assert.equal(harness.memberDataCalls.length, 0);
  assert.equal(harness.pinCalls.length, 0);
});

test("BACK exits the PIN prompt without treating it as a PIN attempt", async () => {
  const harness = createHarness({ identity: activeMember });
  await harness.send("LANGUAGE_EN");
  await harness.send("START_PIN");
  assert.equal(harness.state()?.screen, "awaiting_pin");
  await harness.send("BACK");
  assert.equal(harness.state()?.screen, "member_menu");
  assert.equal(harness.pinCalls.length, 0);
  assert.match(harness.allText(), /Member services/i);
});
