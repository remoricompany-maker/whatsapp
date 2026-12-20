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
const GROUP_PAGE_SIZE = 10;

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
    }
  | {
      interactive: {
        body: string;
        footer?: string;
        nativeFlow: {
          buttons: Array<{
            type: "single_select";
            title: string;
            sections: Array<{
              title?: string;
              rows: Array<{
                id: string;
                title: string;
                description?: string;
                header?: string;
              }>;
            }>;
          }>;
        };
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
  return /^(menu|start|habari|hello|hi|hey)[!.?]*$/i.test(text);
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
  if (/^(help|msaada)$/i.test(text)) return menu[language];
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

function unwrapMessageContent(
  message: WAMessage["message"]
): WAMessage["message"] {
  let content = message;
  for (let depth = 0; depth < 5 && content; depth += 1) {
    const inner =
      content.ephemeralMessage?.message ??
      content.viewOnceMessage?.message ??
      content.viewOnceMessageV2?.message ??
      content.viewOnceMessageV2Extension?.message ??
      content.documentWithCaptionMessage?.message ??
      content.deviceSentMessage?.message;
    if (!inner) break;
    content = inner;
  }
  return content;
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function interactiveParams(
  message: WAMessage["message"]
): Record<string, unknown> | null {
  const content = unwrapMessageContent(message);
  const raw = content?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function extractSupportMessageText(
  message: WAMessage["message"]
): string | null {
  const interactive = getInteractiveResponse(message);
  const params = interactiveParams(message);
  const paramsId = params
    ? firstNonEmptyString(
        params.id,
        params.selectedId,
        params.selectedRowId,
        params.rowId
      )
    : null;

  if (interactive) {
    const interactiveId = "id" in interactive ? interactive.id : null;
    const interactiveText = "text" in interactive ? interactive.text : null;
    const interactiveTitle = "title" in interactive ? interactive.title : null;
    // Some phones answer a single_select row with the row title in body.text and
    // no usable params.id. The title is mapped back to the stable row id by the
    // conversation engine.
    if ("name" in interactive && interactive.name === "single_select") {
      const selection = firstNonEmptyString(
        interactiveText,
        interactiveId,
        paramsId
      );
      if (selection) return selection;
    }
    const generalSelection = firstNonEmptyString(
      interactiveId,
      paramsId,
      interactiveText,
      interactiveTitle
    );
    if (generalSelection) return generalSelection;
  }

  const content = unwrapMessageContent(message);
  return firstNonEmptyString(
    content?.conversation,
    content?.extendedTextMessage?.text,
    content?.imageMessage?.caption,
    content?.videoMessage?.caption,
    content?.documentMessage?.caption,
    content?.buttonsResponseMessage?.selectedDisplayText,
    content?.buttonsResponseMessage?.selectedButtonId,
    content?.listResponseMessage?.singleSelectReply?.selectedRowId,
    content?.listResponseMessage?.title,
    content?.templateButtonReplyMessage?.selectedDisplayText,
    content?.templateButtonReplyMessage?.selectedId,
    content?.interactiveResponseMessage?.body?.text
  );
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
    let text = message.text?.trim() ?? "";
    const conversations = this.options.conversations;
    let state = conversations
      ? await conversations.get(message.remoteJid)
      : null;

    if (!state) {
      if (!conversations) {
        await this.sendLanguagePicker(message.remoteJid);
        return;
      }
      let startedState: SupportConversationState;
      try {
        startedState = await this.startConversation(message.remoteJid);
      } catch (error) {
        if (!(error instanceof SelfServiceError)) throw error;
        this.options.onServiceError?.(error.code, error.status);
        startedState = this.emptyState(null);
      }
      state = startedState;
      await conversations.save(message.remoteJid, startedState);
      const initialLanguage = this.languageChoice(text, false);
      if (initialLanguage) {
        startedState.language = initialLanguage;
        await this.saveAndReply(message.remoteJid, startedState, () =>
          this.sendEntryMenu(message.remoteJid, startedState)
        );
        return;
      }
      await this.sendLanguagePicker(message.remoteJid);
      return;
    }

    const languageChoice = this.languageChoice(text, state.screen === "language");
    if (languageChoice) {
      state.language = languageChoice;
      state.pendingAction = null;
      state.returnScreen = null;
      await this.saveAndReply(message.remoteJid, state, () =>
        this.sendEntryMenu(message.remoteJid, state)
      );
      return;
    }

    if (state.screen === "language" && /^\d+$/.test(text)) {
      await this.sendLanguagePicker(message.remoteJid);
      return;
    }

    if (state.screen === "awaiting_login_phone") {
      await this.handleLoginPhone(message.remoteJid, text, state);
      return;
    }
    if (state.screen === "awaiting_pin") {
      await this.handlePin(message.remoteJid, text, state);
      return;
    }
    if (text === "GROUPS_NEXT_PAGE" || text === "GROUPS_PREVIOUS_PAGE" || /^(n|next|p|prev|previous)$/i.test(text) && state.screen === "selecting_group") {
      const dir = (text === "GROUPS_NEXT_PAGE" || /^(n|next)$/i.test(text)) ? 1 : -1;
      await this.changeGroupPage(message.remoteJid, state, dir as 1 | -1);
      return;
    }
    if (
      state.screen === "selecting_group" &&
      state.pendingAction &&
      !this.isMenuRequest(text) &&
      !/^(back|nyuma|cancel|ghairi)$/i.test(text)
    ) {
      await this.handleGroupSelection(
        message.remoteJid,
        this.menuSelection(text, state) ?? text,
        state
      );
      return;
    }
    if (
      state.screen === "awaiting_support_description" ||
      state.screen === "awaiting_support_confirmation"
    ) {
      await this.handleSupportInput(message.remoteJid, text, state);
      return;
    }
    if (state.screen === "support_topics" && /^SUPPORT_TOPIC_/i.test(text)) {
      await this.chooseSupportTopic(message.remoteJid, text, state);
      return;
    }
    if (state.screen === "awaiting_date_filter") {
      await this.handleDateFilter(message.remoteJid, text, state);
      return;
    }

    if (this.isMenuRequest(text) || text === "MAIN_MENU") {
      state.pendingAction = null;
      state.currentAction = null;
      state.returnScreen = null;
      state.page = 1;
      state.dateFrom = null;
      state.dateTo = null;
      await this.saveAndReply(message.remoteJid, state, () =>
        this.sendEntryMenu(message.remoteJid, state)
      );
      return;
    }

    if (text === "BACK" || text === "NYUMA" || text === "CANCEL" || text === "GHAIRI") {
      await this.navigateBack(message.remoteJid, state);
      return;
    }

    if (/^(help|msaada)$/i.test(text)) {
      await this.sendContextualHelp(message.remoteJid, state);
      return;
    }

    const rawText = text;
    const mappedSelection = this.menuSelection(text, state);
    if (!mappedSelection && state.menuOptions?.length && /^\d+$/.test(rawText)) {
      await this.sendInvalidSelection(message.remoteJid, state);
      return;
    }
    text = mappedSelection ?? rawText;

    if (this.isLanguageRequest(text) || text === "LANGUAGE") {
      state.screen = "language";
      await this.saveAndReply(message.remoteJid, state, () =>
        this.sendLanguagePicker(message.remoteJid)
      );
      return;
    }

    if (text === "NEXT_PAGE" || text === "PREVIOUS_PAGE" || ((/^(n|next|p|prev|previous)$/i.test(text)) && state.screen === "data_view")) {
      const dir = (text === "NEXT_PAGE" || /^(n|next)$/i.test(text)) ? 1 : -1;
      await this.changePage(message.remoteJid, state, dir as 1 | -1);
      return;
    }
    if (text === "FILTER_DATES") {
      if (!state.currentAction) {
        state.currentAction = state.screen === "contributions_menu"
          ? "contributions"
          : state.screen === "financial_menu"
            ? "financial_history"
            : state.screen === "group_menu"
              ? "group_ledger"
              : null;
      }
      if (state.screen !== "data_view") {
        state.returnScreen = state.screen;
      }
      state.screen = "awaiting_date_filter";
      await this.saveAndReply(message.remoteJid, state, () =>
        this.sender.sendText(
          message.remoteJid,
          this.language(state) === "sw"
            ? "📅 Tuma tarehe kuanzia na hadi kwa muundo YYYY-MM-DD,YYYY-MM-DD. Mfano: 2026-01-01,2026-01-31. Andika CLEAR_FILTER kuondoa kichujio au BACK kurudi."
            : "📅 Send start and end dates as YYYY-MM-DD,YYYY-MM-DD. Example: 2026-01-01,2026-01-31. Type CLEAR_FILTER to remove the filter or BACK to return."
        ).then(() => undefined)
      );
      return;
    }
    if (text === "CLEAR_FILTER") {
      state.dateFrom = null;
      state.dateTo = null;
      state.page = 1;
      await this.saveAndReply(message.remoteJid, state, () =>
        this.rerunCurrentAction(message.remoteJid, state)
      );
      return;
    }

    if (text === "SET_ACCESS_PIN") {
      if (!(await this.ensureActiveMember(message.remoteJid, state))) return;
      state.pendingAction = null;
      state.screen = "member_menu";
      await this.options.conversations?.save(message.remoteJid, state);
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
      if (!(await this.ensureActiveMember(message.remoteJid, state))) return;
      state.pendingAction = null;
      await this.promptForPin(message.remoteJid, state);
      return;
    }

    if (
      text === "NOTIFICATIONS_ALL" ||
      text === "NOTIFICATIONS_READ" ||
      text === "NOTIFICATIONS_UNREAD"
    ) {
      state.notificationFilter = text === "NOTIFICATIONS_READ"
        ? "read"
        : text === "NOTIFICATIONS_UNREAD"
          ? "unread"
          : "all";
      state.page = 1;
      await this.handleMemberAction(message.remoteJid, "DATA_NOTIFICATIONS", state);
      return;
    }

    if (text === "SWITCH_GROUP" || text === "GROUP_SELECT") {
      if (!(await this.ensureActiveMember(message.remoteJid, state))) return;
      await this.openGroupPicker(message.remoteJid, state);
      return;
    }

    if (text === "NOTIFICATION_SETTINGS") {
      await this.sendPage(
        message.remoteJid,
        state,
        this.language(state) === "sw"
          ? "🔔 Mipangilio ya arifa haipatikani kupitia WhatsApp kwa sasa. Tumia mipangilio ya programu rasmi."
          : "🔔 Notification preferences are not available through WhatsApp yet. Use settings in the official app."
      );
      return;
    }

    if (text === "LOGOUT") {
      await this.handleLogout(message.remoteJid, state);
      return;
    }
    if (this.guestAction(text)) {
      await this.handleGuestAction(message.remoteJid, text, state);
      return;
    }
    if (text === "REGISTER_APP") {
      await this.handleRegistrationRedirect(message.remoteJid, state);
      return;
    }
    if (text === "SUPPORT_START") {
      await this.sendSupportTopics(message.remoteJid, state);
      return;
    }
    if (text.startsWith("SUPPORT_TOPIC_")) {
      await this.chooseSupportTopic(message.remoteJid, text, state);
      return;
    }
    if (this.navigationScreen(text)) {
      await this.openNavigation(message.remoteJid, text, state);
      return;
    }
    if (this.isUuid(text) && state.screen === "selecting_group") {
      await this.handleGroupSelection(message.remoteJid, text, state);
      return;
    }
    if (this.memberAction(text)) {
      await this.handleMemberAction(message.remoteJid, text, state);
      return;
    }

    if (state.registered === true && !this.isActiveMember(state)) {
      await this.sendMemberStatus(message.remoteJid, state);
      return;
    }
    await this.sendUnrecognizedReply(message.remoteJid, state);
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
        memberName: identity.fullName ?? null,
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
      memberName: null,
      hasAccessPin: null,
      accessToken: null,
      tokenExpiresAt: null,
      selectedGroupId: null,
      selectedGroupName: null,
      pendingAction: null,
      currentAction: null,
      returnScreen: null,
      page: 1,
      dateFrom: null,
      dateTo: null,
      notificationFilter: "all",
      supportCategory: null,
      supportDraft: null,
      loginPhone: null,
    };
  }

  private async sendLanguagePicker(remoteJid: string): Promise<void> {
    const message = [
      "✧ *VICOBA KIDIGITALI*",
      "",
      "Karibu / Welcome",
      "",
      "Chagua lugha / Choose language:",
      "◇ 1. Kiswahili",
      "◇ 2. English",
      "",
      "Jibu kwa 1 au 2 / Reply with 1 or 2.",
    ].join("\n");
    await this.sender.sendText(remoteJid, message);
  }

  private async sendEntryMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    if (state.registered === true && !this.isActiveMember(state)) {
      await this.sendMemberStatus(remoteJid, state);
      return;
    }
    if (this.isActiveMember(state)) {
      await this.sendMemberMenu(remoteJid, state);
      return;
    }
    await this.sendGuestMenu(remoteJid, state);
  }

  private async sendMemberStatus(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const status = state.accountStatus ?? "pending_verification";
    const detail = status === "pending_verification"
      ? (sw
          ? "Akaunti yako bado inasubiri uthibitishaji. Kamilisha uthibitishaji kwenye programu rasmi kabla ya kutumia huduma za mwanachama."
          : "Your account is still awaiting verification. Complete verification in the official app before using member services.")
      : status === "suspended"
        ? (sw
            ? "Akaunti yako imesitishwa kwa muda. Huduma za mwanachama hazipatikani hadi akaunti irudishwe."
            : "Your account is temporarily suspended. Member services are unavailable until it is reinstated.")
        : status === "deletion_pending"
          ? (sw
              ? "Akaunti yako iko katika mchakato wa kufutwa. Huduma za mwanachama hazipatikani."
              : "Your account is pending deletion. Member services are unavailable.")
          : (sw
              ? "Akaunti yako haiko tayari kutumia huduma za mwanachama kwa sasa."
              : "Your account is not ready for member services right now.");
    const name = state.memberName?.trim();
    state.screen = "account_restricted";
    state.pendingAction = null;
    state.currentAction = null;
    state.menuOptions = [
      { id: "SUPPORT_START", title: sw ? "Omba msaada" : "Get help" },
      { id: "BACK", title: sw ? "Rudi nyuma" : "Go back" },
      { id: "MAIN_MENU", title: sw ? "Menyu kuu" : "Main menu" },
    ];
    await this.options.conversations?.save(remoteJid, state);
    const body = [
      `? *${sw ? "HALI YA AKAUNTI" : "ACCOUNT STATUS"}*`,
      "",
      `${sw ? "Habari" : "Hello"}${name ? `, ${name}` : ""}.`,
      detail,
      "",
      sw ? "Hakuna taarifa binafsi zilizooneshwa." : "No private information was shown.",
      "",
      "? 1. " + (sw ? "Omba msaada" : "Get help"),
      "? 2. " + (sw ? "Rudi nyuma" : "Go back"),
      "? 3. " + (sw ? "Menyu kuu" : "Main menu"),
      "",
      sw ? "Jibu kwa namba. Usitume PIN, OTP wala nenosiri." : "Reply with a number. Do not send your PIN, OTP, or password.",
    ].join("\n");
    await this.sender.sendText(remoteJid, body);
  }

  private async sendGuestMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.screen = "guest_menu";
    state.loginPhone = null;
    await this.sendListMenu(
      remoteJid,
      state,
      sw ? "Huduma za Mteja" : "Customer Service",
      sw
        ? "Karibu. Chagua huduma unayohitaji hapa chini. Usitume PIN, OTP au nenosiri."
        : "Welcome. Choose the service you need below. Do not send your PIN, OTP, or password.",
      [
        { id: "GUEST_LOGIN", title: sw ? "Ingia kwenye akaunti" : "Log in to account" },
        { id: "GUEST_ABOUT", title: sw ? "Kuhusu mfumo" : "About the platform" },
        { id: "GUEST_SERVICES", title: sw ? "Huduma zetu" : "Our services" },
        { id: "GUEST_HOW", title: sw ? "Jinsi inavyofanya kazi" : "How it works" },
        { id: "GUEST_BENEFITS", title: sw ? "Faida za mfumo" : "Benefits" },
        { id: "GUEST_JOIN", title: sw ? "Jinsi ya kujiunga" : "How to join" },
        { id: "REGISTER_APP", title: sw ? "Jisajili kwenye app" : "Register in app" },
        { id: "GUEST_CONTACT", title: sw ? "Wasiliana nasi" : "Contact us" },
        { id: "GUEST_HELP", title: sw ? "Msaada" : "Help" },
        { id: "LANGUAGE", title: sw ? "Badilisha lugha" : "Change language" },
      ]
    );
  }

  private async sendMemberMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const name = state.memberName?.trim();
    const greeting = name
      ? (sw ? `? Karibu tena, ${name}.` : `? Welcome back, ${name}.`)
      : (sw
          ? "? Karibu kwenye huduma ya mwanachama."
          : "? Welcome to member services.");
    state.screen = "member_menu";
    state.loginPhone = null;
    const rows = [
      { id: "ACCOUNT_MENU", title: sw ? "Akaunti yangu" : "My account" },
      { id: "GROUP_MENU", title: sw ? "Vikundi vyangu" : "My groups" },
      { id: "CONTRIBUTIONS_MENU", title: sw ? "Michango na akiba" : "Contributions & savings" },
      { id: "LOANS_MENU", title: sw ? "Mikopo" : "Loans" },
      { id: "REPAYMENTS_MENU", title: sw ? "Marejesho" : "Repayments" },
      { id: "FINANCIAL_MENU", title: sw ? "Historia ya fedha" : "Financial history" },
      { id: "NOTIFICATIONS_MENU", title: sw ? "Taarifa na arifa" : "Notifications" },
      { id: "SETTINGS_MENU", title: sw ? "Mipangilio" : "Settings" },
      { id: "MEMBER_HELP", title: sw ? "Msaada" : "Help" },
      { id: "LOGOUT", title: sw ? "Toka kwenye akaunti" : "Log out" },
    ];
    if (state.hasAccessPin === false) {
      rows.unshift({
        id: "SET_ACCESS_PIN",
        title: sw ? "Weka PIN kwenye app" : "Set WhatsApp PIN",
      });
    } else if (!this.validGrant(state)) {
      rows.unshift({
        id: "START_PIN",
        title: sw ? "Thibitisha PIN" : "Verify WhatsApp PIN",
      });
    }
    await this.sendListMenu(
      remoteJid,
      state,
      sw ? "Huduma za Mwanachama" : "Member Services",
      `${greeting}\n${sw ? "Chagua huduma. PIN inahitajika kabla ya taarifa binafsi." : "Choose a service. PIN verification is required before private information."}`,
      rows
    );
  }

  private async sendListMenu(
    remoteJid: string,
    state: SupportConversationState,
    title: string,
    body: string,
    rows: Array<{ id: string; title: string; description?: string }>
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const footer = sw
      ? "↩ BACK = rudi | ⌂ MENU = menyu kuu | ✎ HELP = msaada"
      : "↩ BACK = back | ⌂ MENU = main menu | ✎ HELP = help";
    const normalizedRows = rows.map((row) => ({
      ...row,
      title: row.title.trim(),
      ...(row.description ? { description: row.description.trim() } : {}),
    }));
    state.menuOptions = normalizedRows.map(({ id, title: rowTitle }) => ({
      id,
      title: rowTitle,
    }));
    await this.options.conversations?.save(remoteJid, state);
    const lines = normalizedRows.map((row, index) => {
      const desc = row.description ? `\n   ${row.description}` : "";
      return `◇ ${index + 1}. ${row.title}${desc}`;
    });
    const message = [
      `✧ *${title.toUpperCase()}*`,
      "",
      body,
      "",
      ...lines,
      "",
      footer,
      sw ? "Jibu kwa namba au jina la chaguo." : "Reply with the option number or name.",
    ].join("\n");
    await this.sender.sendText(remoteJid, message);
  }

  private async sendPage(
    remoteJid: string,
    state: SupportConversationState,
    body: string
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.menuOptions = [];
    await this.options.conversations?.save(remoteJid, state);
    const footer = sw
      ? "↩ BACK = rudi | ⌂ MENU = menyu kuu"
      : "↩ BACK = back | ⌂ MENU = main menu";
    await this.sender.sendText(remoteJid, `${body}\n\n${footer}`);
  }

  private async sendSubmenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    if (state.screen === "group_menu" && (!this.validGrant(state) || !state.selectedGroupId)) {
      await this.openGroupMenu(remoteJid, state);
      return;
    }
    const sw = this.language(state) === "sw";
    const menus: Partial<Record<SupportConversationState["screen"], {
      title: string;
      body: string;
      rows: Array<{ id: string; title: string }>;
    }>> = {
      account_menu: {
        title: sw ? "Akaunti yangu" : "My account",
        body: sw ? "Chagua taarifa ya akaunti." : "Choose an account service.",
        rows: [
          { id: "DATA_PROFILE", title: sw ? "Taarifa zangu" : "My information" },
          { id: "DATA_ACCOUNT", title: sw ? "Hali ya akaunti" : "Account status" },
          { id: "DATA_GROUPS", title: sw ? "Uanachama wangu" : "My memberships" },
          { id: "DATA_NOTIFICATIONS", title: sw ? "Arifa zangu" : "My notifications" },
          { id: "HELP_REGISTRATION", title: sw ? "Taarifa za usajili" : "Registration help" },
          { id: "HELP_ACCOUNT", title: sw ? "Msaada wa akaunti" : "Account help" },
        ],
      },
      group_menu: {
        title: sw ? "Vikundi vyangu" : "My groups",
        body: state.selectedGroupName
          ? (sw
              ? `Kikundi kilichochaguliwa: ${state.selectedGroupName}. Taarifa zote za kikundi zinahitaji uanachama hai.`
              : `Selected group: ${state.selectedGroupName}. All group data requires active membership.`)
          : (sw
              ? "Taarifa za kikundi zinahitaji PIN na uanachama hai."
              : "Group information requires your PIN and active membership."),
        rows: [
          { id: "SWITCH_GROUP", title: sw ? "Chagua/badili kikundi" : "Select/switch group" },
          { id: "DATA_GROUP_OVERVIEW", title: sw ? "Muhtasari wa kikundi" : "Group overview" },
          { id: "DATA_GROUP_MEMBERS", title: sw ? "Wanachama" : "Group members" },
          { id: "DATA_GROUP_CONTRIBUTIONS", title: sw ? "Michango ya kikundi" : "Group contributions" },
          { id: "DATA_GROUP_SHARES", title: sw ? "Hisa za kikundi" : "Group shares" },
          { id: "DATA_GROUP_LOANS", title: sw ? "Mikopo ya kikundi" : "Group loans" },
          { id: "DATA_GROUP_REPAYMENTS", title: sw ? "Marejesho ya kikundi" : "Group repayments" },
          { id: "DATA_GROUP_LEDGER", title: sw ? "Daftari la fedha" : "Group ledger" },
          { id: "DATA_GROUP_ACTIVITY", title: sw ? "Shughuli za kikundi" : "Group activity" },
          { id: "DATA_GROUP_ROLES", title: sw ? "Viongozi na majukumu" : "Group leadership" },
        ],
      },
      contributions_menu: {
        title: sw ? "Michango na akiba" : "Contributions & savings",
        body: sw ? "Michango, akiba na hisa vinaonyeshwa tofauti." : "Contributions, savings, and shares are shown separately.",
        rows: [
          { id: "DATA_CONTRIBUTIONS", title: sw ? "Muhtasari/michango" : "Contribution history" },
          { id: "DATA_SAVINGS", title: sw ? "Akiba" : "Savings" },
          { id: "DATA_SHARES", title: sw ? "Hisa zangu" : "My shares" },
          { id: "FILTER_DATES", title: sw ? "Chuja kwa tarehe" : "Filter by dates" },
        ],
      },
      loans_menu: {
        title: sw ? "Mikopo" : "Loans",
        body: sw ? "Hali na salio vinafuata rekodi rasmi za kikundi." : "Status and balances come from the group's official records.",
        rows: [
          { id: "DATA_LOANS", title: sw ? "Maombi na mikopo" : "My loan history" },
          { id: "DATA_LOAN_BALANCE", title: sw ? "Salio la mkopo" : "Outstanding balance" },
          { id: "DATA_PENDING_REPAYMENTS", title: sw ? "Marejesho yanayosubiri" : "Pending repayments" },
          { id: "HELP_LOANS", title: sw ? "Msaada wa mikopo" : "Loan help" },
        ],
      },
      repayments_menu: {
        title: sw ? "Marejesho" : "Repayments",
        body: sw ? "Marejesho yaliyorekodiwa pekee ndiyo yanaonyeshwa kama yamelipwa." : "Only backend-recorded repayments are shown as completed.",
        rows: [
          { id: "DATA_REPAYMENTS", title: sw ? "Historia ya marejesho" : "Repayment history" },
          { id: "DATA_PENDING_REPAYMENTS", title: sw ? "Yanayosubiri" : "Pending repayments" },
          { id: "DATA_LOAN_BALANCE", title: sw ? "Salio lililobaki" : "Outstanding balance" },
          { id: "HELP_REPAYMENTS", title: sw ? "Msaada wa marejesho" : "Repayment help" },
        ],
      },
      financial_menu: {
        title: sw ? "Historia ya fedha" : "Financial history",
        body: sw ? "Chagua rekodi. Tumia chujio cha tarehe au ukurasa unaofuata." : "Choose a record type. Use date filters or next page.",
        rows: [
          { id: "DATA_CONTRIBUTIONS", title: sw ? "Historia ya michango" : "Contribution history" },
          { id: "DATA_SHARES", title: sw ? "Historia ya hisa" : "Share history" },
          { id: "DATA_LOANS", title: sw ? "Historia ya mikopo" : "Loan history" },
          { id: "DATA_REPAYMENTS", title: sw ? "Historia ya marejesho" : "Repayment history" },
          { id: "DATA_FINANCIAL_HISTORY", title: sw ? "Historia yote" : "All financial history" },
          { id: "DATA_GROUP_LEDGER", title: sw ? "Daftari la kikundi" : "Group ledger" },
          { id: "FILTER_DATES", title: sw ? "Chuja kwa tarehe" : "Filter by dates" },
        ],
      },
      notifications_menu: {
        title: sw ? "Taarifa na arifa" : "Notifications",
        body: sw ? "Orodha hii ni ya akaunti yako pekee." : "This inbox belongs only to your account.",
        rows: [
          { id: "NOTIFICATIONS_ALL", title: sw ? "Arifa za karibuni" : "Recent notifications" },
          { id: "NOTIFICATIONS_UNREAD", title: sw ? "Zisizosomwa" : "Unread notifications" },
          { id: "NOTIFICATIONS_READ", title: sw ? "Zilizosomwa" : "Read notifications" },
        ],
      },
      settings_menu: {
        title: sw ? "Mipangilio" : "Settings",
        body: sw ? "Badilisha mipangilio ya huduma hii ya WhatsApp." : "Manage this WhatsApp service session.",
        rows: [
          { id: "LANGUAGE", title: sw ? "Badilisha lugha" : "Change language" },
          { id: "SWITCH_GROUP", title: sw ? "Badili kikundi" : "Switch group" },
          { id: "DATA_ACCOUNT", title: sw ? "Taarifa za akaunti" : "Account information" },
          { id: "HELP_ACCOUNT", title: sw ? "Msaada wa akaunti" : "Account help" },
          { id: "LOGOUT", title: sw ? "Toka kwenye akaunti" : "Log out" },
        ],
      },
      member_help: {
        title: sw ? "Msaada wa mwanachama" : "Member help",
        body: sw ? "Chagua mada au tuma ombi la msaada." : "Choose a topic or submit a support request.",
        rows: [
          { id: "HELP_REGISTRATION", title: sw ? "Usajili" : "Registration" },
          { id: "HELP_ACCOUNT", title: sw ? "Akaunti" : "Account" },
          { id: "HELP_GROUP", title: sw ? "Vikundi" : "Groups" },
          { id: "HELP_CONTRIBUTIONS", title: sw ? "Michango" : "Contributions" },
          { id: "HELP_LOANS", title: sw ? "Mikopo" : "Loans" },
          { id: "HELP_REPAYMENTS", title: sw ? "Marejesho" : "Repayments" },
          { id: "HELP_WHATSAPP", title: sw ? "Muunganisho WhatsApp" : "WhatsApp connection" },
          { id: "SUPPORT_START", title: sw ? "Wasiliana na msaada" : "Contact support" },
        ],
      },
    };
    const menu = menus[state.screen];
    if (!menu) {
      await this.sendMemberMenu(remoteJid, state);
      return;
    }
    await this.sendListMenu(remoteJid, state, menu.title, menu.body, menu.rows);
  }

  private async sendGuestPage(
    remoteJid: string,
    state: SupportConversationState,
    action: string
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.returnScreen = state.screen;
    state.screen = "guest_page";
    const pages: Record<string, string> = {
      GUEST_ABOUT: sw
        ? "ℹ️ *Kuhusu VICOBA Kidigitali*\nMfumo unaunganisha akaunti za wanachama, vikundi na rekodi za shughuli za VICOBA. Taarifa zinazoonekana hutegemea uanachama na huduma zilizowezeshwa."
        : "ℹ️ *About VICOBA Kidigitali*\nThe platform connects member accounts, groups, and VICOBA activity records. Available information depends on membership and enabled services.",
      GUEST_SERVICES: sw
        ? "🧰 *Huduma zetu*\n• Usimamizi wa vikundi na mikutano\n• Uanachama na majukumu ya kikundi\n• Rekodi za michango na akiba\n• Hisa\n• Maombi ya mikopo na marejesho\n• Daftari la fedha na rekodi za kikundi\n• Arifa za akaunti\n• Taarifa za akaunti ya mwanachama\nHuduma za kifedha ni za kusoma tu kupitia WhatsApp."
        : "🧰 *Our services*\n• Group profiles and meetings\n• Membership and group roles\n• Contribution and savings records\n• Shares\n• Loan applications and repayments\n• Group ledger and activity records\n• Account notifications\n• Member account information\nWhatsApp financial services are read-only.",
      GUEST_HOW: sw
        ? "🪜 *Jinsi mfumo unavyofanya kazi*\n1. Fungua programu rasmi na ujisajili kwa namba yako.\n2. Thibitisha namba kwa msimbo uliotumwa.\n3. Jiunge na kikundi kupitia mwaliko halali wa kikundi.\n4. Weka PIN ya huduma ya WhatsApp ndani ya programu.\n5. Thibitisha PIN hapa kabla ya kusoma taarifa binafsi."
        : "🪜 *How it works*\n1. Register in the official app with your phone number.\n2. Verify your phone using the code sent to you.\n3. Join a group using its valid invitation.\n4. Set a WhatsApp service PIN in the app.\n5. Verify that PIN here before viewing private information.",
      GUEST_BENEFITS: sw
        ? "✨ *Faida za mfumo*\nUnaweza kuona rekodi zinazopatikana kwa akaunti yako, kufuatilia taarifa za kikundi na kupokea arifa. Mfumo hauahidi faida, mikopo au matokeo ya kifedha."
        : "✨ *Benefits*\nYou can review records available to your account, follow group information, and receive notifications. The platform does not guarantee returns, loans, or financial outcomes.",
      GUEST_JOIN: sw
        ? "🤝 *Jinsi ya kujiunga*\nTengeneza akaunti kwenye programu rasmi, thibitisha namba yako, kisha tumia mwaliko wa kikundi kutoka kwa kiongozi wake. Uanachama lazima uwe hai ili kuona huduma za kikundi."
        : "🤝 *How to join*\nCreate an account in the official app, verify your phone, then use an invitation from a group leader. Active membership is required to view group services.",
      GUEST_HELP: sw
        ? "🆘 *Msaada*\n\nKwa msaada wa haraka wasiliana nasi:\n📞 Simu/WhatsApp: 0740430220\n👤 Jina: Vikoba Manager\n\nUnaweza pia kuchagua \"Wasiliana nasi\" kwenye menyu kutuma ombi la msaada.\nUsitume PIN, OTP au nenosiri."
        : "🆘 *Help*\n\nFor quick help contact us:\n📞 Phone/WhatsApp: 0740430220\n👤 Name: Vikoba Manager\n\nYou can also choose \"Contact us\" from the menu to submit a support request.\nDo not send your PIN, OTP, or password.",
    };
    await this.options.conversations?.save(remoteJid, state);
    await this.sendPage(remoteJid, state, pages[action] ?? pages.GUEST_HELP);
  }

  private guestAction(command: string): boolean {
    return [
      "GUEST_LOGIN",
      "GUEST_ABOUT",
      "GUEST_SERVICES",
      "GUEST_HOW",
      "GUEST_BENEFITS",
      "GUEST_JOIN",
      "GUEST_CONTACT",
      "GUEST_HELP",
    ].includes(command);
  }

  private async handleGuestAction(
    remoteJid: string,
    command: string,
    state: SupportConversationState
  ): Promise<void> {
    if (command === "GUEST_LOGIN") {
      await this.startLoginFlow(remoteJid, state);
      return;
    }
    if (command === "GUEST_CONTACT") {
      await this.sendSupportTopics(remoteJid, state);
      return;
    }
    await this.sendGuestPage(remoteJid, state, command);
  }

  private async handleRegistrationRedirect(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.sendPage(
      remoteJid,
      state,
      this.language(state) === "sw"
        ? "📝 Usajili unafanyika kwenye programu rasmi ya VICOBA Kidigitali. Fungua programu, chagua “Jisajili”, thibitisha namba yako kwa OTP ndani ya app, kisha kamilisha taarifa na ukubali masharti. Usitume nenosiri au OTP kupitia WhatsApp."
        : "📝 Registration is completed in the official VICOBA Kidigitali app. Open the app, choose “Register”, verify your phone with the in-app OTP, then complete your details and accept the terms. Never send your password or OTP on WhatsApp."
    );
  }

  private navigationScreen(
    command: string
  ): SupportConversationState["screen"] | null {
    const screens: Record<string, SupportConversationState["screen"]> = {
      ACCOUNT_MENU: "account_menu",
      GROUP_MENU: "group_menu",
      CONTRIBUTIONS_MENU: "contributions_menu",
      LOANS_MENU: "loans_menu",
      REPAYMENTS_MENU: "repayments_menu",
      FINANCIAL_MENU: "financial_menu",
      NOTIFICATIONS_MENU: "notifications_menu",
      SETTINGS_MENU: "settings_menu",
      MEMBER_HELP: "member_help",
    };
    return screens[command] ?? null;
  }

  private async openNavigation(
    remoteJid: string,
    command: string,
    state: SupportConversationState
  ): Promise<void> {
    if (!(await this.ensureActiveMember(remoteJid, state))) return;
    const screen = this.navigationScreen(command);
    if (!screen) {
      await this.sendMemberMenu(remoteJid, state);
      return;
    }
    state.returnScreen = state.screen;
    state.currentAction = null;
    state.page = 1;
    state.pageHasMore = false;
    state.dateFrom = null;
    state.dateTo = null;
    state.screen = screen;
    if (screen === "group_menu") {
      await this.openGroupMenu(remoteJid, state);
      return;
    }
    await this.saveAndReply(remoteJid, state, () =>
      this.sendSubmenu(remoteJid, state)
    );
  }

  private async navigateBack(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const backToData = state.screen === "awaiting_date_filter" &&
      state.returnScreen === "data_view";
    if (state.screen === "awaiting_support_confirmation") {
      state.screen = "awaiting_support_description";
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "Tuma maelezo ya tatizo tena, au GHAIRI kusitisha."
          : "Send the issue description again, or CANCEL to stop."
      );
      return;
    }
    if (state.screen === "awaiting_support_description" || state.screen === "support_topics") {
      state.supportDraft = null;
      state.supportCategory = null;
    }
    state.pendingAction = null;
    if (!backToData) state.currentAction = null;
    if (!backToData) {
      state.page = 1;
      state.pageHasMore = false;
      state.dateFrom = null;
      state.dateTo = null;
    }

    if (state.screen === "selecting_group" && state.returnScreen) {
      state.screen = state.returnScreen;
      state.returnScreen = null;
    } else if (state.screen === "guest_menu" ||
        state.screen === "member_menu" || state.screen === "language") {
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
    } else if (backToData) {
      state.screen = "data_view";
    } else if (state.returnScreen) {
      state.screen = state.returnScreen;
      state.returnScreen = null;
    } else {
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
    }
    if (state.registered === true && !this.isActiveMember(state) && !backToData) {
      await this.sendMemberStatus(remoteJid, state);
      return;
    }
    await this.saveAndReply(remoteJid, state, () =>
      backToData
        ? this.rerunCurrentAction(remoteJid, state)
        : state.screen === "guest_menu"
        ? this.sendGuestMenu(remoteJid, state)
        : state.screen === "member_menu"
          ? this.sendMemberMenu(remoteJid, state)
          : this.sendSubmenu(remoteJid, state)
    );
  }

  private async sendInvalidSelection(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "⚠️ Chaguo halipo kwenye menyu hii. Tuma tena namba iliyoonyeshwa, BACK kurudi, au MENU kwa menyu kuu."
        : "⚠️ That choice is not on this menu. Send a displayed number, BACK to return, or MENU for the main menu."
    );
    const current = state.screen;
    if (current === "guest_menu") {
      await this.sendGuestMenu(remoteJid, state);
    } else if (current === "member_menu") {
      await this.sendMemberMenu(remoteJid, state);
    } else if (current === "group_menu") {
      await this.sendSubmenu(remoteJid, state);
    } else if (current === "selecting_group" && state.pendingAction) {
      await this.openGroupPicker(remoteJid, state);
    } else {
      await this.sendEntryMenu(remoteJid, state);
    }
  }

  private async sendContextualHelp(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    const body = state.screen === "awaiting_pin"
      ? (sw
        ? "🔐 Tuma PIN ya WhatsApp yenye tarakimu 4 pekee. Usiweke nenosiri au OTP. Andika GHAIRI kusitisha."
        : "🔐 Send only your 4-digit WhatsApp PIN. Never send your password or OTP. Type CANCEL to stop.")
      : state.screen === "awaiting_date_filter"
        ? (sw
          ? "📅 Tarehe ziwe YYYY-MM-DD,YYYY-MM-DD. Tuma CLEAR_FILTER kuondoa kichujio."
          : "📅 Use YYYY-MM-DD,YYYY-MM-DD. Send CLEAR_FILTER to remove the filter.")
        : state.screen === "data_view"
          ? (sw
            ? "Tuma NEXT_PAGE kuona rekodi zinazofuata, PREVIOUS_PAGE kurudi, FILTER_DATES kuchuja, au BACK kurudi kwenye menyu."
            : "Send NEXT_PAGE for more records, PREVIOUS_PAGE to go back, FILTER_DATES to filter, or BACK to the menu.")
          : state.screen === "support_topics"
            ? (sw
              ? "Chagua aina ya tatizo kwenye menyu. Usitume PIN, OTP au nenosiri."
              : "Choose an issue category from the menu. Never send your PIN, OTP, or password.")
            : (sw
              ? "Chagua kipengee kwenye menyu, tuma BACK kurudi au MENU kufungua menyu kuu."
              : "Choose an item from the menu, send BACK to return, or MENU for the main menu.");
    await this.sender.sendText(remoteJid, body);
  }

  private async openGroupMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    if (!this.validGrant(state)) {
      state.pendingAction = "group_menu";
      state.screen = "member_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.promptForPin(remoteJid, state);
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
        state.pendingAction = "group_menu";
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
      }
      await this.sendTemporaryError(remoteJid, state);
      return;
    }
    if (!groups.length) {
      state.selectedGroupId = null;
      state.selectedGroupName = null;
      state.screen = "group_menu";
      await this.saveAndReply(remoteJid, state, () =>
        this.sendPage(
          remoteJid,
          state,
          this.language(state) === "sw"
            ? "👥 Akaunti hii haina uanachama wa kikundi unaotumika. Huduma za kikundi hazipatikani kwa sasa."
            : "👥 This account has no active group memberships. Group services are not available right now."
        )
      );
      return;
    }
    const selected = groups.find((group) => group.id === state.selectedGroupId);
    if (selected) {
      state.selectedGroupId = selected.id;
      state.selectedGroupName = selected.name;
      state.screen = "group_menu";
      await this.saveAndReply(remoteJid, state, () =>
        this.sendSubmenu(remoteJid, state)
      );
      return;
    }
    if (groups.length === 1) {
      state.selectedGroupId = groups[0].id;
      state.selectedGroupName = groups[0].name;
      state.screen = "group_menu";
      await this.saveAndReply(remoteJid, state, () =>
        this.sendSubmenu(remoteJid, state)
      );
      return;
    }
    state.selectedGroupId = null;
    state.selectedGroupName = null;
    state.page = 1;
    state.pendingAction = "group_menu";
    state.screen = "group_menu";
    await this.saveAndReply(remoteJid, state, () =>
      this.openGroupPicker(remoteJid, state)
    );
  }

  private async openGroupPicker(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    state.returnScreen = state.screen;
    if (!this.validGrant(state)) {
      state.pendingAction = "group_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.promptForPin(remoteJid, state);
      return;
    }
    try {
      const groups = await this.getGroups(state);
      if (!groups.length) {
        await this.sendPage(
          remoteJid,
          state,
          this.language(state) === "sw"
            ? "👥 Akaunti hii haina uanachama wa kikundi unaotumika."
            : "👥 This account has no active group memberships."
        );
        return;
      }
      state.page = 1;
      state.pendingAction = "group_menu";
      state.screen = "selecting_group";
      await this.options.conversations?.save(remoteJid, state);
      await this.sendGroupPicker(remoteJid, groups, state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        state.pendingAction = "group_menu";
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
      }
      await this.sendTemporaryError(remoteJid, state);
    }
  }

  private async handleDateFilter(
    remoteJid: string,
    text: string,
    state: SupportConversationState
  ): Promise<void> {
    if (/^(cancel|ghairi|back|nyuma)$/i.test(text)) {
      await this.navigateBack(remoteJid, state);
      return;
    }
    const match = text.match(/^(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})$/);
    if (!match || !this.validDate(match[1]) || !this.validDate(match[2]) || match[1] > match[2]) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠️ Tarehe si sahihi. Tumia YYYY-MM-DD,YYYY-MM-DD, mfano 2026-01-01,2026-01-31."
          : "⚠️ Invalid dates. Use YYYY-MM-DD,YYYY-MM-DD, for example 2026-01-01,2026-01-31."
      );
      return;
    }
    state.dateFrom = match[1];
    state.dateTo = match[2];
    state.page = 1;
    state.screen = "data_view";
    await this.saveAndReply(remoteJid, state, () =>
      this.rerunCurrentAction(remoteJid, state)
    );
  }

  private validDate(value: string): boolean {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value;
  }

  private async changePage(
    remoteJid: string,
    state: SupportConversationState,
    direction: 1 | -1
  ): Promise<void> {
    const nextPage = Math.max(1, (state.page ?? 1) + direction);
    if (direction > 0 && !state.pageHasMore) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "Hakuna ukurasa mwingine wa rekodi."
          : "There are no more records."
      );
      return;
    }
    state.page = nextPage;
    await this.saveAndReply(remoteJid, state, () =>
      this.rerunCurrentAction(remoteJid, state)
    );
  }

  private async rerunCurrentAction(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    if (!state.currentAction) {
      await this.sendSubmenu(remoteJid, state);
      return;
    }
    await this.handleMemberAction(
      remoteJid,
      this.commandForAction(state.currentAction),
      state
    );
  }

  private async sendContactPage(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.returnScreen = state.screen;
    state.screen = "guest_page";
    state.menuOptions = [
      { id: "SUPPORT_START", title: sw ? "Tuma ombi la msaada" : "Submit support request" },
      { id: "BACK", title: sw ? "Rudi nyuma" : "Back" },
      { id: "MAIN_MENU", title: sw ? "Menyu kuu" : "Main menu" },
    ];
    await this.options.conversations?.save(remoteJid, state);
    const body = [
      sw ? "✧ *WASILIANA NASI*" : "✧ *CONTACT US*",
      "",
      sw ? "Kwa msaada wa haraka wasiliana na:" : "For quick help contact:",
      "📞 WhatsApp/Simu: 0740430220",
      "👤 Jina: Vikoba Manager",
      "",
      sw ? "Unaweza pia kutuma ombi la msaada kupitia mfumo huu." : "You can also submit a support request through this system.",
      "",
      "◇ 1. " + (sw ? "Tuma ombi la msaada" : "Submit support request"),
      "◇ 2. " + (sw ? "Rudi nyuma" : "Back"),
      "◇ 3. " + (sw ? "Menyu kuu" : "Main menu"),
      "",
      sw ? "Jibu kwa namba." : "Reply with a number.",
    ].join("\n");
    await this.sender.sendText(remoteJid, body);
  }

  private async sendSupportTopics(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.returnScreen = state.screen;
    state.screen = "support_topics";
    state.supportCategory = null;
    state.supportDraft = null;
    await this.options.conversations?.save(remoteJid, state);
    await this.sendListMenu(
      remoteJid,
      state,
      sw ? "Aina ya msaada" : "Support category",
      sw
        ? "Chagua aina ya tatizo. Utaombwa kuthibitisha kabla ya kutuma."
        : "Choose the issue type. You will review and confirm before submitting.",
      [
        { id: "SUPPORT_TOPIC_MUONEKANO", title: sw ? "Muonekano" : "Appearance" },
        { id: "SUPPORT_TOPIC_KUFANYA_KAZI", title: sw ? "Kufanya kazi" : "Functionality" },
        { id: "SUPPORT_TOPIC_TAARIFA", title: sw ? "Taarifa" : "Information" },
        { id: "SUPPORT_TOPIC_NYINGINE", title: sw ? "Nyingine" : "Other" },
      ]
    );
  }

  private async chooseSupportTopic(
    remoteJid: string,
    command: string,
    state: SupportConversationState
  ): Promise<void> {
    const categories: Record<string, NonNullable<SupportConversationState["supportCategory"]>> = {
      SUPPORT_TOPIC_MUONEKANO: "Muonekano",
      SUPPORT_TOPIC_KUFANYA_KAZI: "Kufanya kazi",
      SUPPORT_TOPIC_TAARIFA: "Taarifa",
      SUPPORT_TOPIC_NYINGINE: "Nyingine",
    };
    const category = categories[command];
    if (!category) {
      await this.sendSupportTopics(remoteJid, state);
      return;
    }
    if (!this.phoneFromJid(remoteJid) || !this.options.selfService) {
      await this.sendPage(
        remoteJid,
        state,
        this.language(state) === "sw"
          ? "⚠️ Namba hii haiwezi kuunganishwa salama na ombi la msaada. Tumia sehemu ya msaada ndani ya programu rasmi."
          : "⚠️ This number cannot be safely linked to a support request. Please use support in the official app."
      );
      return;
    }
    state.supportCategory = category;
    state.screen = "awaiting_support_description";
    await this.options.conversations?.save(remoteJid, state);
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "✍️ Eleza tatizo kwa kifupi (hadi herufi 1000). Usitume PIN, OTP, nenosiri au taarifa za kifedha. Andika GHAIRI kusitisha."
        : "✍️ Briefly describe the issue (up to 1,000 characters). Do not include your PIN, OTP, password, or financial details. Type CANCEL to stop."
    );
  }

  private async handleSupportInput(
    remoteJid: string,
    text: string,
    state: SupportConversationState
  ): Promise<void> {
    if (/^(cancel|ghairi|no|hapana|support_cancel)$/i.test(text)) {
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
      state.supportCategory = null;
      state.supportDraft = null;
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw" ? "Ombi la msaada limeghairiwa." : "Support request cancelled."
      );
      return;
    }
    if (state.screen === "awaiting_support_description") {
      const description = text.trim();
      if (!description || description.length > 1000 ||
          /\b(pin|otp|password|nenosiri)\b/i.test(description)) {
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "⚠️ Maelezo yawe na herufi 1–1000 na yasiwe na PIN, OTP au nenosiri. Tuma maelezo yasiyo ya siri."
            : "⚠️ Description must be 1–1,000 characters and must not contain a PIN, OTP, or password. Send a non-sensitive description."
        );
        return;
      }
      state.supportDraft = description;
      state.screen = "awaiting_support_confirmation";
      await this.options.conversations?.save(remoteJid, state);
      await this.sendInteractive(
        remoteJid,
        {
          replyButtons: {
            body: this.language(state) === "sw"
              ? `📨 Tuma ombi hili la msaada?\nAina: ${state.supportCategory}\nMaelezo: ${description}`
              : `📨 Submit this support request?\nCategory: ${state.supportCategory}\nDescription: ${description}`,
            footer: this.language(state) === "sw" ? "Usijumuishe taarifa za siri." : "Do not include sensitive information.",
            buttons: [
              { id: "SUPPORT_CONFIRM", text: this.language(state) === "sw" ? "Tuma ombi" : "Submit" },
              { id: "SUPPORT_CANCEL", text: this.language(state) === "sw" ? "Ghairi" : "Cancel" },
            ],
          },
        },
        this.language(state) === "sw"
          ? `Tuma SUPPORT_CONFIRM kuthibitisha:\n${description}`
          : `Send SUPPORT_CONFIRM to confirm:\n${description}`
      );
      return;
    }
    if (!/^support_confirm$/i.test(text)) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "Chagua Tuma ombi au Ghairi."
          : "Choose Submit or Cancel."
      );
      return;
    }
    const phone = this.phoneFromJid(remoteJid);
    const category = state.supportCategory;
    const description = state.supportDraft;
    if (!phone || !category || !description || !this.options.selfService) {
      throw new SelfServiceError("SUPPORT_REQUEST_INCOMPLETE", 400);
    }
    try {
      const result = await this.options.selfService.submitSupportReport({
        phone,
        category,
        description,
        consentToSubmit: true,
      });
      state.screen = this.isActiveMember(state) ? "member_menu" : "guest_menu";
      state.supportCategory = null;
      state.supportDraft = null;
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? `✅ Ombi limepokelewa. Namba ya ufuatiliaji: ${result.reportId}`
          : `✅ Support request received. Reference: ${result.reportId}`
      );
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      await this.sendSupportError(remoteJid, state);
    }
  }

  private async sendSupportError(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "⚠️ Ombi la msaada halikutumwa na hakuna tiketi iliyoundwa. Tuma SUPPORT_CONFIRM tena au tuma GHAIRI, au tumia msaada kwenye programu rasmi."
        : "⚠️ Your support request was not submitted and no ticket was created. Send SUPPORT_CONFIRM to try again, CANCEL to stop, or use support in the official app."
    );
  }

  private normalizePhoneInput(input: string): string | null {
    const trimmed = input.trim().replace(/[\s\-()]/g, "");
    const digits = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
    if (!/^\d{9,15}$/.test(digits)) return null;
    let normalized = digits;
    if (/^0\d{9}$/.test(digits)) normalized = `255${digits.slice(1)}`;
    if (/^[67]\d{8}$/.test(digits)) normalized = `255${digits}`;
    if (!/^255[67]\d{8}$/.test(normalized) && !/^\d{10,15}$/.test(normalized)) {
      return null;
    }
    return `+${normalized}`;
  }

  private async startLoginFlow(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.screen = "awaiting_login_phone";
    state.loginPhone = null;
    state.pendingAction = null;
    state.returnScreen = "guest_menu";
    state.menuOptions = [];
    await this.options.conversations?.save(remoteJid, state);
    await this.sender.sendText(
      remoteJid,
      sw
        ? "✧ Ingia kwenye akaunti\n\nAndika namba yako ya simu iliyosajiliwa (mfano: 07XXXXXXXX au 2557XXXXXXXX).\n\nTuma BACK kurudi au MENU kwenda menyu kuu.\nUsitume PIN au nenosiri kwa hatua hii."
        : "✧ Log in to account\n\nType your registered phone number (example: 07XXXXXXXX or 2557XXXXXXXX).\n\nSend BACK to return or MENU for main menu.\nDo not send your PIN or password in this step."
    );
  }

  private async handleLoginPhone(
    remoteJid: string,
    text: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    if (/^(cancel|ghairi|back|nyuma|menu)$/i.test(text) || this.isMenuRequest(text)) {
      state.loginPhone = null;
      state.screen = "guest_menu";
      await this.saveAndReply(remoteJid, state, () => this.sendGuestMenu(remoteJid, state));
      return;
    }
    const phone = this.normalizePhoneInput(text);
    if (!phone) {
      await this.sender.sendText(
        remoteJid,
        sw
          ? "Namba ya simu haijatambulika. Tuma namba sahihi kama 07XXXXXXXX au 2557XXXXXXXX. Tuma BACK kurudi."
          : "That phone number is not valid. Send a valid number like 07XXXXXXXX or 2557XXXXXXXX. Send BACK to return."
      );
      return;
    }
    if (!this.options.selfService) {
      await this.sendTemporaryError(remoteJid, state);
      return;
    }
    try {
      const identity = await this.options.selfService.identify(phone);
      if (!identity.registered) {
        state.loginPhone = null;
        await this.options.conversations?.save(remoteJid, state);
        await this.sender.sendText(
          remoteJid,
          sw
            ? "Akaunti ya namba hii haijapatikana. Hakikisha umesajili kwenye programu rasmi, au tumia Jisajili kwenye app."
            : "No account was found for this number. Make sure you registered in the official app, or use Register in app."
        );
        await this.sendGuestMenu(remoteJid, state);
        return;
      }
      state.registered = true;
      state.accountStatus = identity.accountStatus;
      state.memberName = identity.fullName ?? null;
      state.hasAccessPin = identity.hasAccessPin;
      state.loginPhone = phone;
      state.pendingAction = "profile";
      state.returnScreen = "member_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.promptForPin(remoteJid, state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      await this.sendTemporaryError(remoteJid, state);
    }
  }

  private async promptForPin(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const phone = state.loginPhone ?? this.phoneFromJid(remoteJid);
    if (phone && this.options.selfService) {
      try {
        const identity = await this.options.selfService.identify(phone);
        state.registered = identity.registered;
        state.accountStatus = identity.registered
          ? identity.accountStatus
          : null;
        state.memberName = identity.registered ? identity.fullName ?? null : null;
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
      // Don't block on a possibly stale identify flag; backend verifies the PIN.
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠ Mfumo haujaona PIN ya WhatsApp kwenye akaunti hii kwa sasa. Kama tayari umeiweka, tuma PIN yako ya tarakimu 4 sasa. Kama bado, weka PIN kwenye programu (Mipangilio → Usalama → PIN ya huduma ya WhatsApp) au wasiliana na msaada: 0740430220 (Vikoba Manager)."
          : "⚠ A WhatsApp PIN was not detected for this account right now. If you already set it, send your 4-digit PIN now. If not, set it in the app (Settings → Security → WhatsApp service PIN) or contact support: 0740430220 (Vikoba Manager)."
      );
    }
    state.screen = "awaiting_pin";
    state.accessToken = null;
    state.tokenExpiresAt = null;
    await this.options.conversations?.save(remoteJid, state);
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "🔒 Thibitisha PIN yako ya WhatsApp kwa kutuma tarakimu 4 pekee. Usitume nenosiri au OTP. Andika GHAIRI kusitisha."
        : "🔒 Verify your PIN by sending only your 4-digit WhatsApp PIN. Never send your password or OTP. Type CANCEL to stop."
    );
  }

  private async handlePin(
    remoteJid: string,
    text: string,
    state: SupportConversationState
  ): Promise<void> {
    if (/^(ghairi|cancel|menu|back|nyuma)$/i.test(text)) {
      state.pendingAction = null;
      const wasLogin = Boolean(state.loginPhone);
      state.loginPhone = null;
      state.accessToken = null;
      state.tokenExpiresAt = null;
      state.screen = wasLogin ? "guest_menu" : "member_menu";
      await this.saveAndReply(remoteJid, state, () =>
        wasLogin ? this.sendGuestMenu(remoteJid, state) : this.sendMemberMenu(remoteJid, state)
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
    const phone = state.loginPhone ?? this.phoneFromJid(remoteJid);
    if (!phone || !this.options.selfService) {
      throw new SelfServiceError("BACKEND_UNAVAILABLE", 0);
    }
    try {
      const grant = await this.options.selfService.verifyPin(phone, text);
      state.accessToken = grant.accessToken;
      state.tokenExpiresAt = grant.expiresAt;
      const pendingAction = state.pendingAction;
      state.pendingAction = null;
      state.screen = pendingAction
        ? (state.returnScreen ?? "member_menu")
        : "member_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "✅ Umefanikiwa kuthibitisha PIN. Kipindi hiki cha kusoma taarifa kitaisha baada ya dakika 15."
          : "✅ PIN verified. This read-only session expires after 15 minutes."
      );
      if (pendingAction && pendingAction !== "group_menu") {
        const command = this.commandForAction(pendingAction);
        if (command) await this.handleMemberAction(remoteJid, command, state);
      } else if (pendingAction === "group_menu") {
        await this.openGroupMenu(remoteJid, state);
      } else {
        await this.sendMemberMenu(remoteJid, state);
      }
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

  private async handleLogout(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    const sw = this.language(state) === "sw";
    state.registered = false;
    state.accountStatus = null;
    state.memberName = null;
    state.hasAccessPin = null;
    state.accessToken = null;
    state.tokenExpiresAt = null;
    state.selectedGroupId = null;
    state.selectedGroupName = null;
    state.pendingAction = null;
    state.currentAction = null;
    state.returnScreen = null;
    state.page = 1;
    state.pageHasMore = false;
    state.dateFrom = null;
    state.dateTo = null;
    state.notificationFilter = "all";
    state.supportCategory = null;
    state.supportDraft = null;
    state.loginPhone = null;
    state.screen = "guest_menu";
    state.menuOptions = [];
    await this.options.conversations?.save(remoteJid, state);
    await this.sender.sendText(
      remoteJid,
      sw
        ? "✅ Umetoka kwenye akaunti yako ya WhatsApp. Taarifa zako binafsi hazitaonekana tena mpaka uingie tena."
        : "✅ You have been logged out. Your private information will not be shown until you log in again."
    );
    await this.sendGuestMenu(remoteJid, state);
  }

  private async handleMemberAction(
    remoteJid: string,
    command: string,
    state: SupportConversationState
  ): Promise<void> {
    if (!(await this.ensureActiveMember(remoteJid, state))) return;
    const action = this.memberAction(command);
    if (!action) {
      await this.sendMemberMenu(remoteJid, state);
      return;
    }
    if (state.currentAction !== action) {
      state.page = 1;
      state.pageHasMore = false;
    }
    if (!this.validGrant(state)) {
      state.returnScreen = state.screen;
      state.screen = "member_menu";
      state.accessToken = null;
      state.tokenExpiresAt = null;
      state.pendingAction = action;
      await this.options.conversations?.save(remoteJid, state);
      await this.promptForPin(remoteJid, state);
      return;
    }
    if (action === "groups") {
      await this.sendMemberData(remoteJid, state, action);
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
        state.pendingAction = action;
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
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
      state.selectedGroupName = groups[0].name;
      await this.options.conversations?.save(remoteJid, state);
      await this.sendMemberData(remoteJid, state, action, groups[0].id);
      return;
    }
    state.returnScreen = state.screen;
    state.pendingAction = action;
    state.screen = "selecting_group";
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
    let groups: SupportGroup[];
    try {
      groups = await this.getGroups(state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        state.pendingAction = "group_menu";
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
      }
      await this.sendTemporaryError(remoteJid, state);
      return;
    }
    const selectedGroup = groups.find((group) => group.id === groupId);
    if (!selectedGroup) {
      await this.sender.sendText(
        remoteJid,
        this.language(state) === "sw"
          ? "⚠️ Uanachama wa kikundi hiki haupatikani tena. Chagua kikundi hai kutoka kwenye orodha."
          : "⚠️ This group is no longer an active membership. Choose an active group from the list."
      );
      await this.openGroupPicker(remoteJid, state);
      return;
    }
    const pendingAction = state.pendingAction;
    state.selectedGroupId = groupId;
    state.selectedGroupName = selectedGroup.name;
    state.pendingAction = null;
    state.screen = state.returnScreen ?? "member_menu";
    await this.options.conversations?.save(remoteJid, state);
    if (pendingAction === "group_menu") {
      state.screen = "group_menu";
      await this.options.conversations?.save(remoteJid, state);
      await this.sendSubmenu(remoteJid, state);
    } else if (pendingAction && pendingAction !== "groups") {
      await this.sendMemberData(remoteJid, state, pendingAction, groupId);
    } else if (pendingAction === "groups") {
      await this.sendMemberData(remoteJid, state, "groups");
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
    const title = sw ? "Chagua Kikundi" : "Choose Group";
    const page = Math.max(1, state.page ?? 1);
    const start = (page - 1) * GROUP_PAGE_SIZE;
    const visibleGroups = groups.slice(start, start + GROUP_PAGE_SIZE);
    const hasPrevious = page > 1;
    const hasNext = start + GROUP_PAGE_SIZE < groups.length;
    state.menuOptions = visibleGroups.map((group) => ({
      id: group.id,
      title: group.name.slice(0, 24),
    }));
    state.pageHasMore = hasNext;
    await this.options.conversations?.save(remoteJid, state);
    const lines = visibleGroups.map((group, index) =>
      `◇ ${index + 1}. ${group.name} (${this.roleLabel(group.role, sw)})`
    );
    const nav = [];
    if (hasPrevious) nav.push(sw ? "◇ P. Vikundi vilivyotangulia" : "◇ P. Previous groups");
    if (hasNext) nav.push(sw ? "◇ N. Vikundi vingine" : "◇ N. More groups");
    nav.push(sw ? "◇ 0. Rudi" : "◇ 0. Back");
    const message = [
      `✧ *${title.toUpperCase()}*`,
      "",
      sw
        ? `Ukurasa ${page}. Chagua kikundi kwa namba. Taarifa zitaombwa kwa kikundi hicho pekee.`
        : `Page ${page}. Choose a group by number. Data will be requested for that group only.`,
      "",
      ...lines,
      "",
      ...nav,
      "",
      sw ? "Jibu kwa namba ya kikundi." : "Reply with the group number.",
    ].join("\n");
    await this.sender.sendText(remoteJid, message);
  }

  private async changeGroupPage(
    remoteJid: string,
    state: SupportConversationState,
    direction: 1 | -1
  ): Promise<void> {
    try {
      const groups = await this.getGroups(state);
      const pageCount = Math.max(1, Math.ceil(groups.length / GROUP_PAGE_SIZE));
      const nextPage = (state.page ?? 1) + direction;
      if (nextPage < 1 || nextPage > pageCount) {
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "Hakuna vikundi vingine kwenye mwelekeo huo."
            : "There are no more groups in that direction."
        );
        return;
      }
      state.page = nextPage;
      await this.options.conversations?.save(remoteJid, state);
      await this.sendGroupPicker(remoteJid, groups, state);
    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        state.pendingAction = "group_menu";
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
      }
      await this.sendTemporaryError(remoteJid, state);
    }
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
    state.currentAction = action;
    if (state.screen !== "data_view") {
      state.returnScreen = state.screen;
    }
    state.screen = "data_view";
    state.page = Math.max(1, state.page ?? 1);
    await this.options.conversations?.save(remoteJid, state);
    try {
      const result = await this.options.selfService.memberData<Record<string, unknown>>(
        state.accessToken!,
        action,
        groupId,
        {
          page: state.page,
          ...(state.dateFrom ? { from: state.dateFrom } : {}),
          ...(state.dateTo ? { to: state.dateTo } : {}),
          notificationFilter: state.notificationFilter ?? "all",
        }
      );
      const payload = result && typeof result === "object"
        ? result as Record<string, unknown>
        : {};
      const page = payload.page && typeof payload.page === "object"
        ? payload.page as Record<string, unknown>
        : null;
      state.pageHasMore = page?.hasMore === true;
      await this.options.conversations?.save(remoteJid, state);
      const formatted = this.formatMemberData(action, result, state);
      const pageLabel = page
        ? `\n\n${this.language(state) === "sw" ? "Ukurasa" : "Page"} ${String(page.page ?? state.page)}`
        : "";
      const filterLabel = state.dateFrom || state.dateTo
        ? `\n${this.language(state) === "sw" ? "Kipindi" : "Dates"}: ${state.dateFrom ?? "…"} – ${state.dateTo ?? "…"}`
        : "";
      const body = `${formatted}${pageLabel}${filterLabel}`.slice(0, 3500);
      if (page) {
        const sw = this.language(state) === "sw";
        const nav = [];
        if ((state.page ?? 1) > 1) nav.push(sw ? "◇ P = ukurasa uliotangulia" : "◇ P = previous page");
        if (state.pageHasMore) nav.push(sw ? "◇ N = ukurasa unaofuata" : "◇ N = next page");
        nav.push(sw ? "↩ BACK = rudi | ⌂ MENU = menyu kuu" : "↩ BACK = back | ⌂ MENU = main menu");
        await this.sender.sendText(remoteJid, `${body}\n\n${nav.join("\n")}`);
      } else {
        await this.sendPage(remoteJid, state, body);
      }    } catch (error) {
      if (!(error instanceof SelfServiceError)) throw error;
      this.options.onServiceError?.(error.code, error.status);
      if (error.code === "SESSION_EXPIRED") {
        state.accessToken = null;
        state.tokenExpiresAt = null;
        state.pendingAction = action;
        state.screen = "member_menu";
        await this.options.conversations?.save(remoteJid, state);
        await this.promptForPin(remoteJid, state);
        return;
      }
      if (error.code === "GROUP_ACCESS_DENIED") {
        state.selectedGroupId = null;
        state.selectedGroupName = null;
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
    const currency = this.currencyFor(data);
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
    if (action === "account") {
      return sw
        ? `🪪 *Hali ya akaunti*\nAkaunti: ${this.statusLabel(data.status, true)}\nUthibitishaji wa utambulisho: ${this.statusLabel(data.identityStatus, true)}\nNamba imethibitishwa: ${data.phoneVerifiedAt ? "Ndiyo" : "Hapana"}\nUsajili: ${String(data.registeredAt ?? "—")}`
        : `🪪 *Account status*\nAccount: ${this.statusLabel(data.status, false)}\nIdentity verification: ${this.statusLabel(data.identityStatus, false)}\nPhone verified: ${data.phoneVerifiedAt ? "Yes" : "No"}\nRegistered: ${String(data.registeredAt ?? "—")}`;
    }
    if (action === "notifications") {
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      return `${sw ? "🔔 *Arifa zako*" : "🔔 *Your notifications*"}\n${records.length
        ? records.map((entry) => `• ${String(entry.title ?? (sw ? "Arifa" : "Notification"))} — ${String(entry.body ?? "")} · ${String(entry.createdAt ?? "")}`).join("\n")
        : (sw ? "Hakuna arifa kwenye kichujio hiki." : "No notifications match this filter.")}`;
    }
    if (action === "savings") {
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      return `${sw ? "🏦 *Akiba zako*" : "🏦 *Your savings*"}\n${records.length
        ? records.map((entry) => `• ${this.statusLabel(entry.status, sw)}: ${this.formatCurrency(entry.total)} ${currency} (${String(entry.records ?? 0)} ${sw ? "rekodi" : "records"})`).join("\n")
        : (sw ? "Hakuna rekodi za akiba." : "No savings records.")}`;
    }
    if (action === "loan_balance" || action === "pending_repayments") {
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      const heading = action === "loan_balance"
        ? (sw ? "💳 *Salio la mikopo*" : "💳 *Loan balance*")
        : (sw ? "⏳ *Marejesho yanayosubiri*" : "⏳ *Pending repayments*");
      const balance = `${sw ? "Salio lote" : "Total outstanding"}: ${this.formatCurrency(data.outstandingBalance)} ${currency}`;
      const lines = records.map((entry) =>
        `• ${this.dateLabel(entry.due_date)}: ${this.formatCurrency(entry.outstanding)} ${currency}`
      );
      return `${heading}\n${balance}${lines.length ? `\n${lines.join("\n")}` : ""}`;
    }
    if (action === "group_overview") {
      return sw
        ? `👥 *Muhtasari wa kikundi*\nJina: ${String(data.name ?? "—")}\nWanachama: ${String(data.member_count ?? "—")}\nFedha: ${String(data.currency ?? "TZS")}\nMkutano wa mwisho: ${String(data.last_meeting_date ?? "—")}`
        : `👥 *Group overview*\nName: ${String(data.name ?? "—")}\nMembers: ${String(data.member_count ?? "—")}\nCurrency: ${String(data.currency ?? "TZS")}\nLast meeting: ${String(data.last_meeting_date ?? "—")}`;
    }
    if (action === "group_contributions" || action === "group_shares" ||
        action === "group_loans" || action === "group_repayments") {
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      const title = action === "group_contributions"
        ? (sw ? "Michango ya kikundi" : "Group contributions")
        : action === "group_shares"
          ? (sw ? "Hisa za kikundi" : "Group shares")
          : action === "group_loans"
            ? (sw ? "Mikopo ya kikundi" : "Group loans")
            : (sw ? "Marejesho ya kikundi" : "Group repayments");
      const lines = records.map((entry) => {
        const status = this.statusLabel(entry.status, sw);
        const metric = entry.total ?? entry.value ?? entry.requested_amount ??
          entry.applications ?? entry.records ?? entry.shares ?? "—";
        return `• ${status}: ${this.formatCurrency(metric)} ${currency}`;
      });
      const balance = data.outstandingBalance !== undefined
        ? `\n${sw ? "Salio linalosubiri" : "Outstanding"}: ${this.formatCurrency(data.outstandingBalance)} ${currency}`
        : "";
      return `📊 *${title}*${balance}\n${lines.length ? lines.join("\n") : (sw ? "Hakuna rekodi." : "No records.")}`;
    }
    if (action === "group_ledger") {
      const entries = Array.isArray(data.entries)
        ? data.entries as Array<Record<string, unknown>>
        : [];
      const totals = data.totals && typeof data.totals === "object"
        ? data.totals as Record<string, unknown>
        : {};
      return `${sw ? "📚 *Daftari la fedha*" : "📚 *Group ledger*"}\n${sw ? "Jumla ya miamala" : "Totals"}: ${this.formatCurrency(totals.totalDebits)} / ${this.formatCurrency(totals.totalCredits)} ${currency}\n${entries.length
        ? entries.map((entry) => {
            const reference = typeof entry.reference === "string" && entry.reference.trim()
              ? ` · ${sw ? "Rejea" : "Ref"} ${entry.reference.trim().slice(0, 24)}`
              : "";
            const description = typeof entry.description === "string" && entry.description.trim()
              ? ` ${entry.description.trim().slice(0, 48)}`
              : "";
            return `• ${this.dateLabel(entry.createdAt ?? entry.date)} ·${description} ${this.formatCurrency(entry.amount)} ${currency}${reference} · ${this.statusLabel(entry.status, sw)}`;
          }).join("\n")
        : (sw ? "Hakuna miamala kwenye kipindi hiki." : "No ledger entries for this period.")}`;
    }
    if (action === "group_members" || action === "group_roles" || action === "group_activity" ||
        action === "financial_history") {
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      const heading = action === "group_members"
        ? (sw ? "Wanachama wa kikundi" : "Group members")
        : action === "group_roles"
          ? (sw ? "Viongozi na majukumu" : "Group roles")
          : action === "group_activity"
            ? (sw ? "Shughuli za kikundi" : "Group activity")
            : (sw ? "Historia ya fedha" : "Financial history");
      return `📋 *${heading}*\n${records.length
        ? records.map((entry) => {
            const name = entry.fullName ?? entry.label ?? entry.kind ?? entry.type ?? "—";
            const role = entry.role ? ` · ${this.roleLabel(String(entry.role), sw)}` : "";
            const amount = entry.amount !== undefined ? ` · ${this.formatCurrency(entry.amount)} ${currency}` : "";
            return `• ${this.dateLabel(entry.createdAt ?? entry.joinedAt ?? entry.date)} ${String(name)}${role}${amount} · ${this.statusLabel(entry.status, sw)}`;
          }).join("\n")
        : (sw ? "Hakuna rekodi." : "No records.")}`;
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
        ? `💰 *Michango yako*\nImethibitishwa: ${recorded} ${currency}\nInasubiri: ${pending} ${currency}\n\n${records.length ? records.map((entry) => `• ${this.dateLabel(entry.createdAt)} · ${this.categoryLabel(entry.category, true)}: ${this.formatCurrency(entry.amount)} ${currency} · ${this.statusLabel(entry.status, true)}`).join("\n") : "Hakuna rekodi za michango."}`
        : `💰 *Your contributions*\nRecorded: ${recorded} ${currency}\nPending verification: ${pending} ${currency}\n\n${records.length ? records.map((entry) => `• ${this.dateLabel(entry.createdAt)} · ${this.categoryLabel(entry.category, false)}: ${this.formatCurrency(entry.amount)} ${currency} · ${this.statusLabel(entry.status, false)}`).join("\n") : "No contribution records."}`;
    }
    if (action === "shares") {
      const totals = data.totals && typeof data.totals === "object"
        ? data.totals as Record<string, unknown>
        : {};
      const records = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      return sw
        ? `📊 *Hisa zako*\nHisa zilizothibitishwa: ${this.formatCurrency(totals.recorded_shares)}\nHisa zinazosubiri: ${this.formatCurrency(totals.pending_shares)}\nThamani iliyothibitishwa: ${this.formatCurrency(totals.recorded_total)} ${currency}\n\n${records.length ? records.map((entry) => `• ${this.dateLabel(entry.createdAt)} · ${this.formatCurrency(entry.shares)} hisa · ${this.formatCurrency(entry.total)} ${currency} · ${this.statusLabel(entry.status, true)}`).join("\n") : "Hakuna rekodi za hisa."}`
        : `📊 *Your shares*\nRecorded shares: ${this.formatCurrency(totals.recorded_shares)}\nPending shares: ${this.formatCurrency(totals.pending_shares)}\nRecorded value: ${this.formatCurrency(totals.recorded_total)} ${currency}\n\n${records.length ? records.map((entry) => `• ${this.dateLabel(entry.createdAt)} · ${this.formatCurrency(entry.shares)} shares · ${this.formatCurrency(entry.total)} ${currency} · ${this.statusLabel(entry.status, false)}`).join("\n") : "No share records."}`;
    }
    if (action === "loans") {
      const loans = Array.isArray(data.records)
        ? data.records as Array<Record<string, unknown>>
        : [];
      return `${sw ? "📄 *Mikopo yako*" : "📄 *Your loans*"}\n${loans.length
        ? loans.map((loan) => `• ${this.dateLabel(loan.createdAt)} · ${this.formatCurrency(loan.amount)} ${currency} · ${this.statusLabel(loan.status, sw)}${loan.remaining_balance !== null && loan.remaining_balance !== undefined ? ` · ${sw ? "Salio" : "Balance"} ${this.formatCurrency(loan.remaining_balance)} ${currency}` : ""}`).join("\n")
        : (sw ? "Hakuna maombi ya mkopo." : "No loan applications.")}`;
    }
    const repayments = Array.isArray(data.records)
      ? data.records as Array<Record<string, unknown>>
      : [];
    return `${sw ? "🧾 *Marejesho yako*" : "🧾 *Your repayments*"}\n${repayments.length
      ? repayments.map((repayment) => `• ${this.dateLabel(repayment.createdAt)} · ${this.formatCurrency(repayment.amount)} ${currency} · ${this.statusLabel(repayment.status, sw)}`).join("\n")
      : (sw ? "Hakuna marejesho yaliyorekodiwa." : "No repayments have been recorded.")}`;
  }

  private async sendInteractive(
    remoteJid: string,
    message: SupportInteractiveMessage,
    fallbackText: string
  ): Promise<void> {
    if (!this.sender.sendInteractive) {
      await this.sender.sendText(remoteJid, fallbackText);
      return;
    }
    try {
      await this.sender.sendInteractive(remoteJid, message);
      return;
    } catch (error) {
      this.options.onInteractiveError?.(error);
    }
    // Only send text when the native component was genuinely rejected. A
    // resolved send is left as the native message, not duplicated as a fake menu.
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

  private languageChoice(
    text: string,
    allowTextSelection = false
  ): SupportLanguage | null {
    const normalized = text.trim().toLocaleLowerCase();
    if (
      normalized === "language_en" ||
      (allowTextSelection &&
        (normalized === "english" || normalized === "en" || normalized === "2"))
    ) {
      return "en";
    }
    if (
      normalized === "language_sw" ||
      (allowTextSelection &&
        (normalized === "kiswahili" || normalized === "sw" || normalized === "1"))
    ) {
      return "sw";
    }
    return null;
  }

  private menuSelection(
    text: string,
    state: SupportConversationState
  ): string | null {
    const menuScreens: SupportConversationState["screen"][] = [
      "guest_menu",
      "member_menu",
      "group_menu",
      "selecting_group",
      "account_menu",
      "contributions_menu",
      "loans_menu",
      "repayments_menu",
      "financial_menu",
      "notifications_menu",
      "settings_menu",
      "member_help",
      "support_topics",
    ];
    if (!menuScreens.includes(state.screen) || !state.menuOptions?.length) {
      return null;
    }

    const normalized = text.trim().toLocaleLowerCase();
    if (/^\d+$/.test(normalized)) {
      return state.menuOptions[Number(normalized) - 1]?.id ?? null;
    }
    const numericTitle = normalized.replace(/^\d{1,2}[.)]\s*/, "");
    return state.menuOptions.find((option) =>
      option.id.trim().toLocaleLowerCase() === normalized ||
      option.title.trim().toLocaleLowerCase() === normalized ||
      option.title.trim().toLocaleLowerCase() === numericTitle
    )?.id ?? null;
  }

  private isActiveMember(state: SupportConversationState): boolean {
    return state.registered === true && state.accountStatus === "active";
  }

  private async ensureActiveMember(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<boolean> {
    if (this.isActiveMember(state)) return true;
    if (state.registered === true) {
      await this.sendMemberStatus(remoteJid, state);
    } else if (state.registered === false) {
      await this.handleRegistrationRedirect(remoteJid, state);
    } else {
      await this.sendTemporaryError(remoteJid, state);
    }
    return false;
  }

  private async sendUnrecognizedReply(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.sender.sendText(
      remoteJid,
      this.language(state) === "sw"
        ? "⚠️ Sijaelewa chaguo hilo. Nimeonyesha menyu iliyopo tena."
        : "⚠️ I didn’t recognise that choice. Here is the current menu again."
    );
    await this.sendCurrentMenu(remoteJid, state);
  }

  private async sendCurrentMenu(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    switch (state.screen) {
      case "language":
        await this.sendLanguagePicker(remoteJid);
        return;
      case "guest_menu":
      case "guest_page":
        await this.sendGuestMenu(remoteJid, state);
        return;
      case "account_restricted":
        await this.sendMemberStatus(remoteJid, state);
        return;
      case "awaiting_pin":
        await this.promptForPin(remoteJid, state);
        return;
      case "member_menu":
        await this.sendMemberMenu(remoteJid, state);
        return;
      case "group_menu":
      case "selecting_group":
        await this.openGroupMenu(remoteJid, state);
        return;
      case "support_topics":
        await this.sendSupportTopics(remoteJid, state);
        return;
      case "awaiting_support_description":
      case "awaiting_support_confirmation":
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "Tuma maelezo ya tatizo au SUPPORT_CONFIRM. GHAIRI kusitisha."
            : "Send the issue description or SUPPORT_CONFIRM. CANCEL to stop."
        );
        return;
      case "awaiting_date_filter":
        await this.sender.sendText(
          remoteJid,
          this.language(state) === "sw"
            ? "📅 Tuma YYYY-MM-DD,YYYY-MM-DD. CLEAR_FILTER kuondoa kichujio au BACK kurudi."
            : "📅 Send YYYY-MM-DD,YYYY-MM-DD. CLEAR_FILTER to clear or BACK to return."
        );
        return;
      case "data_view":
        await this.rerunCurrentAction(remoteJid, state);
        return;
      default:
        await this.sendEntryMenu(remoteJid, state);
    }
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
      DATA_ACCOUNT: "account",
      DATA_GROUPS: "groups",
      DATA_SHARES: "shares",
      DATA_CONTRIBUTIONS: "contributions",
      DATA_SAVINGS: "savings",
      DATA_LOANS: "loans",
      DATA_REPAYMENTS: "repayments",
      DATA_PENDING_REPAYMENTS: "pending_repayments",
      DATA_LOAN_BALANCE: "loan_balance",
      DATA_FINANCIAL_HISTORY: "financial_history",
      DATA_NOTIFICATIONS: "notifications",
      DATA_GROUP_OVERVIEW: "group_overview",
      DATA_GROUP_MEMBERS: "group_members",
      DATA_GROUP_ROLES: "group_roles",
      DATA_GROUP_ACTIVITY: "group_activity",
      DATA_GROUP_CONTRIBUTIONS: "group_contributions",
      DATA_GROUP_SHARES: "group_shares",
      DATA_GROUP_LOANS: "group_loans",
      DATA_GROUP_REPAYMENTS: "group_repayments",
      DATA_GROUP_LEDGER: "group_ledger",
    };
    return actions[command] ?? null;
  }

  private commandForAction(action: MemberDataAction): string {
    const commands: Record<MemberDataAction, string> = {
      profile: "DATA_PROFILE",
      account: "DATA_ACCOUNT",
      groups: "DATA_GROUPS",
      shares: "DATA_SHARES",
      contributions: "DATA_CONTRIBUTIONS",
      savings: "DATA_SAVINGS",
      loans: "DATA_LOANS",
      repayments: "DATA_REPAYMENTS",
      pending_repayments: "DATA_PENDING_REPAYMENTS",
      loan_balance: "DATA_LOAN_BALANCE",
      financial_history: "DATA_FINANCIAL_HISTORY",
      notifications: "DATA_NOTIFICATIONS",
      group_overview: "DATA_GROUP_OVERVIEW",
      group_members: "DATA_GROUP_MEMBERS",
      group_roles: "DATA_GROUP_ROLES",
      group_activity: "DATA_GROUP_ACTIVITY",
      group_contributions: "DATA_GROUP_CONTRIBUTIONS",
      group_shares: "DATA_GROUP_SHARES",
      group_loans: "DATA_GROUP_LOANS",
      group_repayments: "DATA_GROUP_REPAYMENTS",
      group_ledger: "DATA_GROUP_LEDGER",
    };
    return commands[action];
  }

  private currencyFor(data: Record<string, unknown>): string {
    const value = data.currency;
    return typeof value === "string" && value.trim()
      ? value.trim().slice(0, 10)
      : "TZS";
  }

  private dateLabel(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) return "—";
    return value.trim().slice(0, 10);
  }

  private formatCurrency(value: unknown): string {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "—";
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
      suspended: ["Imesitishwa", "Suspended"],
      deletion_pending: ["Inafutwa", "Pending deletion"],
      unverified: ["Haijathibitishwa", "Unverified"],
      pending_review: ["Inakaguliwa", "Pending review"],
      more_information_required: ["Inahitaji taarifa zaidi", "More information required"],
      verified: ["Imethibitishwa", "Verified"],
      left: ["Ameondoka", "Left"],
      partially_repaid: ["Imelipwa kwa sehemu", "Partially repaid"],
      overdue: ["Imechelewa", "Overdue"],
      settled: ["Imelipwa yote", "Settled"],
      written_off: ["Imeondolewa kwenye hesabu", "Written off"],
      posted: ["Imetumwa kwenye daftari", "Posted"],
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
      group_secretary: ["Katibu wa kikundi", "Group secretary"],
      committee_member: ["Mwanakamati", "Committee member"],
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
