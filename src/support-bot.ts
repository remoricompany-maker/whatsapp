import type { WAMessage } from "@whiskeysockets/baileys";
import type { MessageSender } from "./message-queue.js";
import type { InboundMessageStore } from "./inbound-message-store.js";

export type SupportLanguage = "sw" | "en";

export type IncomingSupportMessage = {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  text: string | null;
};

const menu: Record<SupportLanguage, string> = {
  sw: [
    "👋 Karibu VICOBA Kidigitali! Mimi ni msaidizi wa huduma.",
    "",
    "Chagua mada kwa kujibu namba:",
    "1️⃣ Michango",
    "2️⃣ Hisa",
    "3️⃣ Mikopo",
    "4️⃣ Akaunti na nenosiri",
    "5️⃣ Msaada wa kikundi",
    "",
    "Andika MENU kuona machaguo tena.",
    "🔒 Usitume PIN, OTP au nenosiri lako hapa.",
  ].join("\n"),
  en: [
    "👋 Welcome to VICOBA Kidigitali! I’m your service assistant.",
    "",
    "Reply with a number to choose a topic:",
    "1️⃣ Contributions",
    "2️⃣ Shares",
    "3️⃣ Loans",
    "4️⃣ Account and password",
    "5️⃣ Group support",
    "",
    "Type MENU to see these options again.",
    "🔒 Never send your PIN, OTP, or password here.",
  ].join("\n"),
};

const replies: Record<SupportLanguage, Record<"contributions" | "shares" | "loans" | "account" | "group", string>> = {
  sw: {
    contributions:
      "💰 *Michango*\nFungua app ya VICOBA Kidigitali, chagua kikundi chako na sehemu ya Michango ili kuona rekodi. Kiasi na muda wa malipo hutegemea kanuni za kikundi. Kwa rekodi isiyo sahihi, wasiliana na msimamizi wa kikundi.\n\nAndika MENU kwa mada nyingine.",
    shares:
      "📊 *Hisa*\nTaarifa za hisa hupatikana kwenye kikundi chako ndani ya app. Bei na masharti huamuliwa na kanuni za kikundi; wasiliana na msimamizi kwa maelezo rasmi.\n\nAndika MENU kwa mada nyingine.",
    loans:
      "📄 *Mikopo*\nMasharti na ustahiki wa mkopo hutegemea kanuni za kikundi. Tumia app kuangalia ombi lako au wasiliana na msimamizi wa kikundi. Msaidizi huyu hauidhinishi mikopo.\n\nAndika MENU kwa mada nyingine.",
    account:
      "🔐 *Akaunti na nenosiri*\nTumia sehemu ya “Umesahau nenosiri?” kwenye app kupata msimbo wa mara moja. Msimbo huisha baada ya dakika 10. Usiushiriki na mtu yeyote; hatuombi PIN au nenosiri lako kwa WhatsApp.\n\nAndika MENU kwa mada nyingine.",
    group:
      "👥 *Msaada wa kikundi*\nKwa maamuzi, kanuni au taarifa za kikundi chako, wasiliana na mwenyekiti au msimamizi wa kikundi kupitia app. Usitume taarifa za siri hapa.\n\nAndika MENU kwa mada nyingine.",
  },
  en: {
    contributions:
      "💰 *Contributions*\nOpen the VICOBA Kidigitali app, choose your group, then open Contributions to review your records. Payment amounts and schedules depend on your group rules. Contact your group administrator if a record looks incorrect.\n\nType MENU for another topic.",
    shares:
      "📊 *Shares*\nYour share details are available under your group in the app. Prices and terms are set by your group rules; contact your administrator for official details.\n\nType MENU for another topic.",
    loans:
      "📄 *Loans*\nLoan terms and eligibility depend on your group rules. Use the app to check your application or contact your group administrator. This assistant cannot approve loans.\n\nType MENU for another topic.",
    account:
      "🔐 *Account and password*\nUse “Forgot password?” in the app to request a one-time code. It expires after 10 minutes. Never share it; we will never ask for your PIN or password on WhatsApp.\n\nType MENU for another topic.",
    group:
      "👥 *Group support*\nFor group decisions, rules, or group-specific information, contact your chairperson or group administrator through the app. Do not send sensitive information here.\n\nType MENU for another topic.",
  },
};

function isMenuRequest(text: string): boolean {
  return /^(menu|help|start|msaada|habari|hello|hi|hey)[!.?]*$/i.test(text);
}

function isEnglish(text: string): boolean {
  return /\b(hello|hi|help|contribution|contributions|shares|loan|loans|password|account|support|group)\b/i.test(
    text
  );
}

function isSwahili(text: string): boolean {
  return /\b(habari|msaada|mchango|michango|hisa|mkopo|mikopo|nenosiri|akaunti|kikundi)\b/i.test(
    text
  );
}

export function buildSupportReply(
  input: string | null,
  preferredLanguage: SupportLanguage = "sw"
): string {
  const text = input?.trim() ?? "";
  const language = isEnglish(text)
    ? "en"
    : isSwahili(text)
      ? "sw"
      : preferredLanguage;
  if (!text) {
    return language === "sw"
      ? "📩 Kwa sasa naweza kusaidia kwa ujumbe wa maandishi tu. Andika MENU kuona machaguo."
      : "📩 I can help with text messages for now. Type MENU to see the options.";
  }
  if (isMenuRequest(text) || /^(0|menu)$/i.test(text)) return menu[language];

  const choice = text.match(/^(1|2|3|4|5)(?:\D.*)?$/)?.[1];
  const topic =
    choice === "1" || /\b(contribution|contributions|mchango|michango|deposit)\b/i.test(text)
      ? "contributions"
      : choice === "2" || /\b(shares|hisa)\b/i.test(text)
        ? "shares"
        : choice === "3" || /\b(loan|loans|mkopo|mikopo)\b/i.test(text)
          ? "loans"
          : choice === "4" || /\b(account|password|nenosiri|akaunti|otp|pin)\b/i.test(text)
            ? "account"
            : choice === "5" || /\b(group|kikundi|administrator|msimamizi)\b/i.test(text)
              ? "group"
              : null;
  if (topic) return replies[language][topic];
  return language === "sw"
    ? "Samahani, sijaelewa ombi hilo. Jibu 1–5 au andika MENU. Kwa taarifa za siri, tumia app rasmi."
    : "Sorry, I didn’t understand. Reply 1–5 or type MENU. Use the official app for private account information.";
}

export function extractSupportMessageText(
  message: WAMessage["message"]
): string | null {
  const content =
    message?.ephemeralMessage?.message ??
    message?.viewOnceMessage?.message ??
    message?.viewOnceMessageV2?.message ??
    message?.documentWithCaptionMessage?.message ??
    message;
  const text =
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    content?.documentMessage?.caption ??
    content?.buttonsResponseMessage?.selectedButtonId ??
    content?.listResponseMessage?.singleSelectReply?.selectedRowId;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

export function isDirectCustomerJid(remoteJid: string): boolean {
  return remoteJid.endsWith("@s.whatsapp.net") || remoteJid.endsWith("@lid");
}

export class CustomerSupportBot {
  private readonly senderLanguages = new Map<
    string,
    { language: SupportLanguage; updatedAt: number }
  >();

  constructor(
    private readonly store: InboundMessageStore,
    private readonly sender: MessageSender
  ) {}

  async handle(message: IncomingSupportMessage): Promise<"ignored" | "duplicate" | "replied"> {
    if (
      message.fromMe ||
      !message.id ||
      !isDirectCustomerJid(message.remoteJid) ||
      !this.sender.canSend()
    ) {
      return "ignored";
    }

    const claimed = await this.store.claim(message.id);
    if (!claimed) return "duplicate";

    try {
      await this.sender.sendText(
        message.remoteJid,
        buildSupportReply(
          message.text,
          this.preferredLanguage(message.remoteJid, message.text)
        )
      );
    } catch (error) {
      await this.store.markFailed(message.id);
      throw error;
    }

    await this.store.markSent(message.id);
    return "replied";
  }

  private preferredLanguage(
    remoteJid: string,
    text: string | null
  ): SupportLanguage {
    const now = Date.now();
    const current = this.senderLanguages.get(remoteJid);
    if (current && now - current.updatedAt < 24 * 60 * 60_000) {
      const language = isEnglish(text ?? "")
        ? "en"
        : isSwahili(text ?? "")
          ? "sw"
          : current.language;
      this.senderLanguages.set(remoteJid, { language, updatedAt: now });
      return language;
    }

    if (this.senderLanguages.size >= 5_000) this.senderLanguages.clear();
    const language = isEnglish(text ?? "") ? "en" : "sw";
    this.senderLanguages.set(remoteJid, { language, updatedAt: now });
    return language;
  }
}
