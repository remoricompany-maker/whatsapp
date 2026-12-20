import { createHmac } from "node:crypto";
import type pg from "pg";
import type { EncryptedEnvelope } from "./crypto.js";
import type { MemberDataAction } from "./self-service-client.js";
import type { SupportLanguage } from "./support-bot.js";

export type SupportConversationState = {
  language: SupportLanguage | null;
  screen:
    | "language"
    | "guest_menu"
    | "account_restricted"
    | "awaiting_pin"
    | "awaiting_login_phone"
    | "member_menu"
    | "group_menu"
    | "selecting_group"
    | "guest_page"
    | "account_menu"
    | "contributions_menu"
    | "loans_menu"
    | "repayments_menu"
    | "financial_menu"
    | "notifications_menu"
    | "settings_menu"
    | "member_help"
    | "awaiting_date_filter"
    | "support_topics"
    | "awaiting_support_description"
    | "awaiting_support_confirmation"
    | "data_view";
  registered: boolean | null;
  accountStatus: string | null;
  memberName?: string | null;
  hasAccessPin: boolean | null;
  accessToken: string | null;
  tokenExpiresAt: string | null;
  selectedGroupId: string | null;
  selectedGroupName?: string | null;
  pendingAction: MemberDataAction | "group_menu" | null;
  currentAction?: MemberDataAction | null;
  returnScreen?: SupportConversationState["screen"] | null;
  page?: number;
  pageHasMore?: boolean;
  dateFrom?: string | null;
  dateTo?: string | null;
  notificationFilter?: "all" | "read" | "unread";
  supportCategory?: "Muonekano" | "Kufanya kazi" | "Taarifa" | "Nyingine" | null;
  supportDraft?: string | null;
  loginPhone?: string | null;
  menuOptions?: Array<{ id: string; title: string }>;
};

export interface SupportConversationStore {
  get(remoteJid: string): Promise<SupportConversationState | null>;
  save(remoteJid: string, state: SupportConversationState): Promise<void>;
}

export class SqlSupportConversationStore implements SupportConversationStore {
  private savesSinceCleanup = 0;

  constructor(
    private readonly pool: pg.Pool,
    private readonly accountId: string,
    private readonly encryptionKey: Buffer,
    private readonly envelope: EncryptedEnvelope
  ) {}

  async get(remoteJid: string): Promise<SupportConversationState | null> {
    const result = await this.pool.query<{ encrypted_state: string }>(
      `SELECT encrypted_state
         FROM wa_support_conversations
        WHERE account_id = $1 AND sender_hash = $2 AND expires_at > now()`,
      [this.accountId, this.senderHash(remoteJid)]
    );
    if (!result.rowCount) return null;
    return this.envelope.decryptJson<SupportConversationState>(
      result.rows[0].encrypted_state
    );
  }

  async save(
    remoteJid: string,
    state: SupportConversationState
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO wa_support_conversations
         (account_id, sender_hash, encrypted_state, expires_at, updated_at)
       VALUES ($1, $2, $3, now() + interval '30 days', now())
       ON CONFLICT (account_id, sender_hash) DO UPDATE
         SET encrypted_state = EXCLUDED.encrypted_state,
             expires_at = EXCLUDED.expires_at,
             updated_at = now()`,
      [
        this.accountId,
        this.senderHash(remoteJid),
        this.envelope.encryptJson(state),
      ]
    );
    this.savesSinceCleanup += 1;
    if (this.savesSinceCleanup >= 100) {
      await this.pool.query(
        "DELETE FROM wa_support_conversations WHERE expires_at <= now()"
      );
      this.savesSinceCleanup = 0;
    }
  }

  private senderHash(remoteJid: string): string {
    return createHmac("sha256", this.encryptionKey)
      .update(`wa-support-sender.v1:${remoteJid}`)
      .digest("hex");
  }
}
