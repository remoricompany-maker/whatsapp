import { getInteractiveResponse, type WAMessage } from "@whiskeysockets/baileys";
import type { MessageSender } from "./message-queue.js";
import type { InboundMessageStore } from "./inbound-message-store.js";
import type {
  SupportConversationState,
  SupportConversationStore,
} from "./conversation-store.js";
import {
  SelfServiceError,
  type MemberDataAction,
  type SupportGroup,
  type WhatsAppSelfServiceApi,
} from "./self-service-client.js";

export type SupportLanguage = "sw" | "en";

export type IncomingSupportMessage = {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  text: string | null;
};

export type SupportInteractiveMessage =
  | {
      replyButtons: {
        body: string;
        footer?: string;
        buttons: Array<{ id: string; text: string }>;
      };
    }
  | {
      list: {
        body: string;
        buttonText: string;
        title?: string;
        footer?: string;
        sections: Array<{
          title?: string;
          rows: Array<{ id: string; title: string; description?: string }>;
        }>;
      };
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
  const interactive = getInteractiveResponse(message);
  if (interactive?.id) return interactive.id;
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
  constructor(
    private readonly store: InboundMessageStore,
    private readonly sender: MessageSender,
    private readonly options: {
      conversations?: SupportConversationStore;
      selfService?: WhatsAppSelfServiceApi;
      onServiceError?: (code: string, status: number) => void;
      onInteractiveError?: (error: unknown) => void;
    } = {}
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
      await this.reply(message);
    } catch (error) {
      await this.store.markFailed(message.id);
      throw error;
    }

    await this.store.markSent(message.id);
    return "replied";
  }

  private async reply(message: IncomingSupportMessage): Promise<void> {
    const text = message.text?.trim() ?? "";
    const conversations = this.options.conversations;
    let state = conversations
      ? await conversations.get(message.remoteJid)
      : null;

    if (!state) {
      if (!conversations) {
        await this.sender.sendText(
          message.remoteJid,
          buildSupportReply(
            text,
            isEnglish(text) ? "en" : "sw"
          )
        );
        return;
      }
      try {
        state = await this.startConversation(message.remoteJid);
      } catch (error) {
        if (!(error instanceof SelfServiceError)) throw error;
        this.options.onServiceError?.(error.code, error.status);
        state = this.emptyState(null);
        await conversations.save(message.remoteJid, state);
        await this.sender.sendText(
          message.remoteJid,
          "⚠️ Member services are temporarily unavailable. Try again later; public help remains available with MENU."
        );
        return;
      }
      if (conversations) await conversations.save(message.remoteJid, state);
      await this.sendLanguagePicker(message.remoteJid);
      return;
    }

    if (text === "LANGUAGE_SW" || text === "LANGUAGE_EN") {
      state.language = text === "LANGUAGE_EN" ? "en" : "sw";
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
      await this.saveAndReply(message.remoteJid, state, () =>
        this.isActiveMember(state)
          ? this.sendMemberMenu(message.remoteJid, state)
          : this.sendGuestMenu(message.remoteJid, state)
      );
      return;
    }

    if (this.isLanguageRequest(text)) {
      state.screen = "language";
      await this.saveAndReply(message.remoteJid, state, () =>
        this.sendLanguagePicker(message.remoteJid)
      );
      return;
    }

    if (state.screen === "awaiting_pin") {
      await this.handlePin(message.remoteJid, text, state);
      return;
    }
    if (state.screen === "group_menu" && state.pendingAction) {
      await this.handleGroupSelection(message.remoteJid, text, state);
      return;
    }

    if (this.isMenuRequest(text) || text === "MAIN_MENU") {
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
      await this.saveAndReply(message.remoteJid, state, () =>
        this.isActiveMember(state)
          ? this.sendMemberMenu(message.remoteJid, state)
          : this.sendGuestMenu(message.remoteJid, state)
      );
      return;
    }

    if (text === "SET_ACCESS_PIN") {
      const language = this.language(state);
      await this.sender.sendText(
        message.remoteJid,
        language === "sw"
          ? "🔐 Weka au badilisha PIN ya WhatsApp kwenye programu: Mipangilio → Usalama → PIN ya huduma ya WhatsApp. Usitume nenosiri lako hapa."
          : "🔐 Set or change your WhatsApp PIN in the app: Settings → Security → WhatsApp service PIN. Never send your password here."
      );
      return;
    }

    if (text === "START_PIN") {
      await this.promptForPin(message.remoteJid, state);
      return;
    }

    if (text === "REGISTER_APP") {
      const language = this.language(state);
      await this.sender.sendText(
        message.remoteJid,
        language === "sw"
          ? "📲 Ili kujisajili, fungua programu rasmi ya VICOBA Kidigitali na uchague “Jisajili”. Usitume nenosiri lako kwa WhatsApp."
          : "📲 To register, open the official VICOBA Kidigitali app and choose “Sign up”. Do not send your password on WhatsApp."
      );
      return;
    }

    if (text.startsWith("DATA_")) {
      await this.handleMemberAction(message.remoteJid, text, state);
      return;
    }

    if (this.isUuid(text) && state.screen === "group_menu") {
      await this.handleGroupSelection(message.remoteJid, text, state);
      return;
    }

    const language = this.language(state);
    const faqText = this.faqChoice(text);
    const reply = state.registered && state.accountStatus !== "active"
      ? language === "sw"
        ? "⚠️ Akaunti yako bado haijaanza kutumika. Kamilisha hatua za uthibitishaji kwenye programu au wasiliana na msaada."
        : "⚠️ Your account is not active yet. Complete verification in the app or contact support."
      : buildSupportReply(faqText, language);
    await this.sender.sendText(message.remoteJid, reply);
  }

  private async startConversation(remoteJid: string): Promise<SupportConversationState> {
    const language: SupportLanguage | null = null;
    const phone = this.phoneFromJid(remoteJid);
    if (!this.options.selfService || !phone) {
      return this.emptyState(language);
    }
    try {
      const identity = await this.options.selfService.identify(phone);
      if (!identity.registered) {
        return { ...this.emptyState(language), registered: false };
      }
      return {
        ...this.emptyState(language),
        registered: true,
        accountStatus: identity.accountStatus,
        hasAccessPin: identity.hasAccessPin,
      };
    } catch (error) {
      if (error instanceof SelfServiceError) throw error;
      throw new Error("Could not identify WhatsApp contact.", { cause: error });
    }
  }

  private emptyState(language: SupportLanguage | null): SupportConversationState {
    return {
      language,
      screen: "language",
      registered: null,
      accountStatus: null,
      hasAccessPin: null,
      accessToken: null,
      tokenExpiresAt: null,
      selectedGroupId: null,
      pendingAction: null,
    };
  }

  private async sendLanguagePicker(remoteJid: string): Promise<void> {
    await this.sendInteractive(
      remoteJid,
      {
        replyButtons: {
          body: "👋 Karibu VICOBA Kidigitali / Welcome!\nChagua lugha / Choose a language:",
          footer: "🔒 Never share your password or OTP.",
          buttons: [
            { id: "LANGUAGE_SW", text: "Kiswahili" },
            { id: "LANGUAGE_EN", text: "English" },
          ],
        },
      },
      "Chagua lugha / Choose language: LANGUAGE_SW · LANGUAGE_EN"
    );
  }

  private async sendGuestMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    await this.sendInteractive(
      remoteJid,
      {
        list: {
          title: sw ? "Huduma za mteja" : "Customer service",
          body: sw
            ? "Chagua unachohitaji. Usitume PIN, OTP au nenosiri."
            : "Choose what you need. Never send your PIN, OTP, or password.",
          buttonText: sw ? "Fungua menyu" : "Open menu",
          footer: "VICOBA Kidigitali",
          sections: [{
            rows: [
              { id: "FAQ_CONTRIBUTIONS", title: sw ? "Michango" : "Contributions" },
              { id: "FAQ_SHARES", title: sw ? "Hisa" : "Shares" },
              { id: "FAQ_LOANS", title: sw ? "Mikopo" : "Loans" },
              { id: "FAQ_ACCOUNT", title: sw ? "Akaunti na nenosiri" : "Account and password" },
              { id: "FAQ_GROUP", title: sw ? "Msaada wa kikundi" : "Group support" },
              { id: "REGISTER_APP", title: sw ? "Jisajili kwenye app" : "Register in app" },
              { id: "LANGUAGE", title: sw ? "Badilisha lugha" : "Change language" },
            ],
          }],
        },
      },
      sw
        ? "Chagua: Michango · Hisa · Mikopo · Akaunti · Kikundi · Jisajili"
        : "Choose: Contributions · Shares · Loans · Account · Group · Register"
    );
  }

  private async sendMemberMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const greeting = sw
      ? "👋 Karibu kwenye huduma ya mwanachama."
      : "👋 Welcome to member services.";
    const rows = [
      { id: "START_PIN", title: sw ? "Thibitisha PIN" : "Verify WhatsApp PIN" },
      { id: "DATA_PROFILE", title: sw ? "Taarifa za akaunti" : "Account profile" },
      { id: "DATA_GROUPS", title: sw ? "Vikundi vyangu" : "My groups" },
      { id: "DATA_SHARES", title: sw ? "Hisa zangu" : "My shares" },
      { id: "DATA_CONTRIBUTIONS", title: sw ? "Michango yangu" : "My contributions" },
      { id: "DATA_LOANS", title: sw ? "Mikopo yangu" : "My loans" },
      { id: "DATA_REPAYMENTS", title: sw ? "Marejesho yangu" : "My repayments" },
      { id: "FAQ_ACCOUNT", title: sw ? "Msaada wa nenosiri" : "Password support" },
    ];
    if (state.hasAccessPin === false) {
      rows.unshift({
        id: "SET_ACCESS_PIN",
        title: sw ? "Weka PIN kwenye app" : "Set WhatsApp PIN",
      });
    }
    await this.sendInteractive(
      remoteJid,
      {
        list: {
          title: sw ? "Huduma za mwanachama" : "Member services",
          body: `${greeting}\n${sw ? "Thibitisha PIN kabla ya kuona taarifa binafsi." : "Verify your PIN before viewing private information."}`,
          buttonText: sw ? "Chagua huduma" : "Choose service",
          footer: "🔒 Never share your password or OTP.",
          sections: [{ rows }],
        },
      },
      `${greeting}\n${rows.map((row) => row.title).join(" · ")}`
    );
  }

  private async promptForPin(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const phone = this.phoneFromJid(remoteJid);
    if (phone && this.options.selfService) {
      try {
        const identity = await this.options.selfService.identify(phone);
        state.registered = identity.registered;
        state.accountStatus = identity.registered
          ? identity.accountStatus
          : null;
        state.hasAccessPin = identity.registered
          ? identity.hasAccessPin
          : false;
        await this.options.conversations?.save(remoteJid, state);
      } catch (error) {
        if (!(error instanceof SelfServiceError)) throw error;
        this.options.onServiceError?.(error.code, error.status);
        await this.sendTemporaryError(remoteJid, state);
        return;
      }
    }
    if (!state.registered || state.accountStatus !== "active") {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠️ Akaunti hii haijaanza kutumika. Kamilisha uthibitishaji kwenye programu."
          : "⚠️ This account is not active yet. Complete verification in the app."
      );
      return;
    }
    if (!state.hasAccessPin) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "🔐 Hujawahi kuweka PIN ya WhatsApp. Iweke kwanza kwenye programu: Mipangilio → Usalama → PIN ya huduma ya WhatsApp."
          : "🔐 You have not set a WhatsApp PIN yet. Set it in the app: Settings → Security → WhatsApp service PIN."
      );
      return;
    }
    state.screen = "awaiting_pin";
    state.accessToken = null;
    state.tokenExpiresAt = null;
    await this.options.conversations?.save(remoteJid, state);
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "🔒 Tuma PIN yako ya WhatsApp ya tarakimu 4 pekee ili kuendelea. Usitume nenosiri au OTP. Andika GHAIRI kusitisha."
        : "🔒 Send only your 4-digit WhatsApp PIN to continue. Never send your password or OTP. Type CANCEL to stop."
    );
  }

  private async handlePin(
    remoteJid: string,
    text: string,
    state: SupportConversationState
  ): Promise<void> {
    if (/^(ghairi|cancel|menu)$/i.test(text)) {
      state.screen = "member_menu";
      await this.saveAndReply(remoteJid, state, () =>
        this.sendMemberMenu(remoteJid, state)
      );
      return;
    }
    if (!/^\d{4}$/.test(text)) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠️ Ingiza PIN ya WhatsApp ya tarakimu 4 pekee. Nenosiri na OTP havihitajiki hapa."
          : "⚠️ Enter only the 4-digit WhatsApp PIN. Your password and OTP are never needed here."
      );
      return;
    }
    const phone = this.phoneFromJid(remoteJid);
    if (!phone || !this.options.selfService) {
      throw new SelfServiceError("BACKEND_UNAVAILABLE", 0);
    }
    try {
      const grant = await this.options.selfService.verifyPin(phone, text);
      state.accessToken = grant.accessToken;
      state.tokenExpiresAt = grant.expiresAt;
      state.screen = "member_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "✅ Umefanikiwa kuthibitisha PIN. Kipindi hiki cha kusoma taarifa kitaisha baada ya dakika 15."
          : "✅ PIN verified. This read-only session expires after 15 minutes."
      );
      await this.sendMemberMenu(remoteJid, state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "PIN_NOT_CONFIGURED") {
        state.hasAccessPin = false;
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
      }
      const sw = this.language(state) === "sw";
      const message = error.code === "PIN_NOT_CONFIGURED"
        ? (sw ? "🔐 Weka kwanza PIN ya WhatsApp kwenye programu: Mipangilio → Usalama → PIN ya huduma ya WhatsApp." : "🔐 Set your WhatsApp PIN in the app: Settings → Security → WhatsApp service PIN.")
        : error.code === "PIN_LOCKED"
          ? (sw ? "⏳ PIN imefungwa kwa muda baada ya majaribio mengi. Jaribu tena baada ya dakika 15." : "⏳ Too many attempts. Try again in 15 minutes.")
          : error.code === "PIN_INVALID"
            ? (sw ? "❌ PIN si sahihi. Jaribu tena au andika GHAIRI." : "❌ That PIN is incorrect. Try again or type CANCEL.")
            : (sw ? "⚠️ Huduma ya uthibitishaji haipatikani kwa sasa. Jaribu tena baadaye." : "⚠️ PIN verification is temporarily unavailable. Please try again later.");
      await this.sender.sendText(remoteJid, message);
    }
  }

  private async handleMemberAction(
    remoteJid: string,
    command: string,
    state: SupportConversationState
  ): Promise<void> {
    const action = this.memberAction(command);
    if (!action) {
      await this.sendMemberMenu(remoteJid, state);
      return;
    }
    if (!this.validGrant(state)) {
      state.screen = "member_menu";
      state.accessToken = null;
      state.tokenExpiresAt = null;
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "🔒 Kipindi kimeisha. Thibitisha PIN yako tena kwa kuchagua “Thibitisha PIN ya WhatsApp”."
          : "🔒 Your session has expired. Verify your PIN again to continue."
      );
      return;
    }
    if (action === "groups") {
      let groups: SupportGroup[];
      try {
        groups = await this.getGroups(state);
      } catch (error) {
        if (!(error instanceof SelfServiceError)) throw error;
        this.options.onServiceError?.(error.code, error.status);
        if (error.code === "SESSION_EXPIRED") {
          state.accessToken = null;
          state.tokenExpiresAt = null;
          await this.options.conversations?.save(remoteJid, state);
        }
        await this.sendTemporaryError(remoteJid, state);
        return;
      }
      if (!groups.length) {
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "👥 Akaunti hii haijaunganishwa kwenye kikundi kinachotumika."
            : "👥 This account has no active group membership."
        );
        return;
      }
      state.pendingAction = null;
      state.screen = "group_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.sendGroupPicker(remoteJid, groups, state);
      return;
    }
    if (action === "profile") {
      await this.sendMemberData(remoteJid, state, action);
      return;
    }
    if (state.selectedGroupId) {
      await this.sendMemberData(remoteJid, state, action, state.selectedGroupId);
      return;
    }
    let groups: SupportGroup[];
    try {
      groups = await this.getGroups(state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        await this.options.conversations?.save(remoteJid, state);
      }
      await this.sendTemporaryError(remoteJid, state);
      return;
    }
    if (groups.length === 0) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "👥 Akaunti hii haijaunganishwa kwenye kikundi kinachotumika."
          : "👥 This account has no active group membership."
      );
      return;
    }
    if (groups.length === 1) {
      state.selectedGroupId = groups[0].id;
      await this.options.conversations?.save(remoteJid, state);
      await this.sendMemberData(remoteJid, state, action, groups[0].id);
      return;
    }
    state.pendingAction = action;
    state.screen = "group_menu";
    await this.options.conversations?.save(remoteJid, state);
    await this.sendGroupPicker(remoteJid, groups, state);
  }

  private async handleGroupSelection(
    remoteJid: string,
    groupId: string,
    state: SupportConversationState
  ): Promise<void> {
    if (!this.isUuid(groupId)) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "Chagua kikundi kupitia menyu iliyoonyeshwa."
          : "Please select a group from the displayed menu."
      );
      return;
    }
    const pendingAction = state.pendingAction;
    state.selectedGroupId = groupId;
    state.pendingAction = null;
    state.screen = "member_menu";
    await this.options.conversations?.save(remoteJid, state);
    if (pendingAction) {
      await this.sendMemberData(remoteJid, state, pendingAction, groupId);
    } else {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "✅ Kikundi kimechaguliwa. Chagua taarifa unayotaka kwenye menyu kuu."
          : "✅ Group selected. Choose the information you need from the main menu."
      );
      await this.sendMemberMenu(remoteJid, state);
    }
  }

  private async getGroups(state: SupportConversationState): Promise<SupportGroup[]> {
    if (!this.validGrant(state) || !this.options.selfService) {
      throw new SelfServiceError("SESSION_EXPIRED", 401);
    }
    return this.options.selfService.memberData<SupportGroup[]>(
      state.accessToken!,
      "groups"
    );
  }

  private async sendGroupPicker(
    remoteJid: string,
    groups: SupportGroup[],
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const title = sw ? "Chagua kikundi" : "Choose a group";
    await this.sendInteractive(
      remoteJid,
      {
        list: {
          title,
          body: sw ? "Taarifa zitaombwa kwa kikundi hiki pekee." : "Data will be requested only for the selected group.",
          buttonText: sw ? "Vikundi" : "Groups",
          sections: [{
            rows: groups.map((group) => ({
              id: group.id,
              title: group.name.slice(0, 24),
              description: this.roleLabel(group.role, sw),
            })),
          }],
        },
      },
      `${title}:\n${groups.map((group) => `${group.name}: ${group.id}`).join("\n")}`
    );
  }

  private async sendMemberData(
    remoteJid: string,
    state: SupportConversationState,
    action: MemberDataAction,
    groupId?: string
  ): Promise<void> {
    if (!this.validGrant(state) || !this.options.selfService) {
      state.accessToken = null;
      state.tokenExpiresAt = null;
      state.screen = "member_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "🔒 Kipindi kimeisha. Thibitisha PIN yako tena kabla ya kuomba taarifa."
          : "🔒 Your session expired. Verify your PIN again before requesting information."
      );
      return;
    }
    try {
      const result = await this.options.selfService.memberData<Record<string, unknown>>(
        state.accessToken!,
        action,
        groupId
      );
      await this.sender.sendText(remoteJid, this.formatMemberData(action, result, state));
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "🔒 Kipindi kimeisha. Thibitisha PIN yako tena."
            : "🔒 Your session expired. Please verify your PIN again."
        );
        return;
      }
      if (error.code === "GROUP_ACCESS_DENIED") {
        state.selectedGroupId = null;
        await this.options.conversations?.save(remoteJid, state);
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "⚠️ Huwezi kuona taarifa za kikundi hicho. Chagua kikundi chako kutoka kwenye menyu tena."
            : "⚠️ You cannot view that group. Please select one of your groups from the menu."
        );
        return;
      }
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠️ Taarifa hazipatikani kwa sasa. Jaribu tena baada ya muda."
          : "⚠️ This information is temporarily unavailable. Please try again later."
      );
    }
  }

  private formatMemberData(
    action: MemberDataAction,
    data: Record<string, unknown>,
    state: SupportConversationState
  ): string {
    const sw = this.language(state) === "sw";
    if (action === "profile") {
      return sw
        ? `👤 *Akaunti yako*\nJina: ${String(data.fullName ?? "—")}\nNamba inayoishia: ${String(data.phoneLast4 ?? "—")}`
        : `👤 *Your account*\nName: ${String(data.fullName ?? "—")}\nPhone ending: ${String(data.phoneLast4 ?? "—")}`;
    }
    if (action === "groups") {
      const groups = Array.isArray(data) ? data as SupportGroup[] : [];
      return groups.length
        ? `${sw ? "👥 *Vikundi vyako*" : "👥 *Your groups*"}\n${groups.map((group) => `• ${group.name} — ${this.roleLabel(group.role, sw)}`).join("\n")}`
        : (sw ? "👥 Huna uanachama wa kikundi unaotumika." : "👥 You have no active group memberships.");
    }
    if (action === "contributions") {
      const totals = data.totals && typeof data.totals === "object"
        ? data.totals as Record<string, unknown>
        : {};
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      const recorded = this.formatCurrency(totals.recorded_total);
      const pending = this.formatCurrency(totals.pending_total);
      return sw
        ? `💰 *Michango yako*\nImethibitishwa: ${recorded} TZS\nInasubiri: ${pending} TZS\n\n${records.length ? records.map((entry) => `• ${this.categoryLabel(entry.category, true)}: ${this.formatCurrency(entry.amount)} TZS · ${this.statusLabel(entry.status, true)}`).join("\n") : "Hakuna rekodi za michango."}`
        : `💰 *Your contributions*\nRecorded: ${recorded} TZS\nPending verification: ${pending} TZS\n\n${records.length ? records.map((entry) => `• ${this.categoryLabel(entry.category, false)}: ${this.formatCurrency(entry.amount)} TZS · ${this.statusLabel(entry.status, false)}`).join("\n") : "No contribution records."}`;
    }
    if (action === "shares") {
      const totals = data.totals && typeof data.totals === "object"
        ? data.totals as Record<string, unknown>
        : {};
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      return sw
        ? `📊 *Hisa zako*\nHisa zilizothibitishwa: ${this.formatCurrency(totals.recorded_shares)}\nHisa zinazosubiri: ${this.formatCurrency(totals.pending_shares)}\nThamani iliyothibitishwa: ${this.formatCurrency(totals.recorded_total)} TZS\n\n${records.length ? records.map((entry) => `• ${this.formatCurrency(entry.shares)} hisa · ${this.formatCurrency(entry.total)} TZS · ${this.statusLabel(entry.status, true)}`).join("\n") : "Hakuna rekodi za hisa."}`
        : `📊 *Your shares*\nRecorded shares: ${this.formatCurrency(totals.recorded_shares)}\nPending shares: ${this.formatCurrency(totals.pending_shares)}\nRecorded value: ${this.formatCurrency(totals.recorded_total)} TZS\n\n${records.length ? records.map((entry) => `• ${this.formatCurrency(entry.shares)} shares · ${this.formatCurrency(entry.total)} TZS · ${this.statusLabel(entry.status, false)}`).join("\n") : "No share records."}`;
    }
    if (action === "loans") {
      const loans = Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
      return `${sw ? "📄 *Mikopo yako*" : "📄 *Your loans*"}\n${loans.length
        ? loans.map((loan) => `• ${this.formatCurrency(loan.amount)} TZS · ${this.statusLabel(loan.status, sw)}${loan.remaining_balance !== null && loan.remaining_balance !== undefined ? ` · ${sw ? "Salio" : "Balance"} ${this.formatCurrency(loan.remaining_balance)} TZS` : ""}`).join("\n")
        : (sw ? "Hakuna maombi ya mkopo." : "No loan applications.")}`;
    }
    const repayments = Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
    return `${sw ? "🧾 *Marejesho yako*" : "🧾 *Your repayments*"}\n${repayments.length
      ? repayments.map((repayment) => `• ${this.formatCurrency(repayment.amount)} TZS · ${this.statusLabel(repayment.status, sw)}`).join("\n")
      : (sw ? "Hakuna marejesho yaliyorekodiwa." : "No repayments have been recorded.")}`;
  }

  private async sendInteractive(
    remoteJid: string,
    message: SupportInteractiveMessage,
    fallbackText: string
  ): Promise<void> {
    if (this.sender.sendInteractive) {
      try {
        await this.sender.sendInteractive(remoteJid, message);
        return;
      } catch (error) {
        this.options.onInteractiveError?.(error);
      }
    }
    await this.sender.sendText(remoteJid, fallbackText);
  }

  private async saveAndReply(
    remoteJid: string,
    state: SupportConversationState,
    send: () => Promise<void>
  ): Promise<void> {
    await this.options.conversations?.save(remoteJid, state);
    await send();
  }

  private phoneFromJid(remoteJid: string): string | null {
    if (!remoteJid.endsWith("@s.whatsapp.net")) return null;
    const digits = remoteJid.slice(0, -"@s.whatsapp.net".length);
    if (!/^\d{10,15}$/.test(digits)) return null;
    return `+${digits}`;
  }

  private language(state: SupportConversationState): SupportLanguage {
    return state.language ?? "sw";
  }

  private validGrant(state: SupportConversationState): boolean {
    return Boolean(
      state.accessToken &&
      state.tokenExpiresAt &&
      Date.parse(state.tokenExpiresAt) > Date.now()
    );
  }

  private isMenuRequest(text: string): boolean {
    return isMenuRequest(text) || text === "MAIN_MENU";
  }

  private isLanguageRequest(text: string): boolean {
    return text === "LANGUAGE" || /^(lugha|language)$/i.test(text);
  }

  private isActiveMember(state: SupportConversationState): boolean {
    return state.registered === true && state.accountStatus === "active";
  }

  private faqChoice(text: string): string {
    const choices: Record<string, string> = {
      FAQ_CONTRIBUTIONS: "1",
      FAQ_SHARES: "2",
      FAQ_LOANS: "3",
      FAQ_ACCOUNT: "4",
      FAQ_GROUP: "5",
    };
    return choices[text] ?? text;
  }

  private async sendTemporaryError(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "⚠️ Huduma ya taarifa haipatikani kwa sasa. Taarifa zako za faragha hazijaonyeshwa. Jaribu tena baadaye."
        : "⚠️ Member services are temporarily unavailable. No private information was shown. Please try again later."
    );
  }

  private memberAction(command: string): MemberDataAction | null {
    const actions: Record<string, MemberDataAction> = {
      DATA_PROFILE: "profile",
      DATA_GROUPS: "groups",
      DATA_SHARES: "shares",
      DATA_CONTRIBUTIONS: "contributions",
      DATA_LOANS: "loans",
      DATA_REPAYMENTS: "repayments",
    };
    return actions[command] ?? null;
  }

  private formatCurrency(value: unknown): string {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "0";
    return new Intl.NumberFormat("sw-TZ", { maximumFractionDigits: 2 }).format(amount);
  }

  private statusLabel(value: unknown, sw: boolean): string {
    const labels: Record<string, [string, string]> = {
      pending_verification: ["Inasubiri uthibitisho", "Pending verification"],
      recorded: ["Imerekodiwa", "Recorded"],
      reversed: ["Imeondolewa", "Reversed"],
      submitted: ["Imewasilishwa", "Submitted"],
      under_review: ["Inakaguliwa", "Under review"],
      approved: ["Imekubaliwa", "Approved"],
      rejected: ["Imekataliwa", "Rejected"],
      awaiting_disbursement: ["Inasubiri kutolewa", "Awaiting disbursement"],
      active: ["Inaendelea", "Active"],
      partially_repaid: ["Imelipwa kwa sehemu", "Partially repaid"],
      overdue: ["Imechelewa", "Overdue"],
      settled: ["Imelipwa yote", "Settled"],
      written_off: ["Imeondolewa kwenye hesabu", "Written off"],
    };
    const label = typeof value === "string" ? labels[value] : undefined;
    return label ? label[sw ? 0 : 1] : (sw ? "Taarifa" : "Status");
  }

  private categoryLabel(value: unknown, sw: boolean): string {
    const labels: Record<string, [string, string]> = {
      savings: ["Akiba", "Savings"],
      social: ["Jamii", "Social"],
      emergency: ["Dharura", "Emergency"],
      other: ["Nyingine", "Other"],
    };
    const label = typeof value === "string" ? labels[value] : undefined;
    return label ? label[sw ? 0 : 1] : (sw ? "Mchango" : "Contribution");
  }

  private roleLabel(value: string, sw: boolean): string {
    const labels: Record<string, [string, string]> = {
      member: ["Mwanachama", "Member"],
      group_leader: ["Mwenyekiti", "Group leader"],
      treasurer: ["Mweka hazina", "Treasurer"],
    };
    const label = labels[value];
    return label ? label[sw ? 0 : 1] : (sw ? "Mwanachama" : "Member");
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    );
  }
}
