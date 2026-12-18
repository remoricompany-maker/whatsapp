import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageSender } from "./message-queue.js";
import type { InboundMessageStore } from "./inbound-message-store.js";
import {
  buildSupportReply,
  CustomerSupportBot,
  isDirectCustomerJid,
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
