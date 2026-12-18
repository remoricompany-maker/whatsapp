import type pg from "pg";
import { recordOperationalEvent } from "./operational-events.js";
import type { ServiceLogger } from "./logger.js";

export interface InboundMessageStore {
  claim(messageId: string): Promise<boolean>;
  markSent(messageId: string): Promise<void>;
  markFailed(messageId: string): Promise<void>;
}

export class SqlInboundMessageStore implements InboundMessageStore {
  private messagesSinceCleanup = 0;

  constructor(
    private readonly pool: pg.Pool,
    private readonly accountId: string,
    private readonly logger?: ServiceLogger
  ) {}

  async claim(messageId: string): Promise<boolean> {
    this.messagesSinceCleanup += 1;
    if (this.messagesSinceCleanup >= 100) {
      this.messagesSinceCleanup = 0;
      await this.pool.query(
        `DELETE FROM wa_inbound_message_dedup
          WHERE account_id = $1 AND updated_at < now() - interval '30 days'`,
        [this.accountId]
      );
    }

    const result = await this.pool.query(
      `INSERT INTO wa_inbound_message_dedup (account_id, message_id, status)
       VALUES ($1, $2, 'processing')
       ON CONFLICT (account_id, message_id) DO UPDATE SET
         status = 'processing',
         attempts = wa_inbound_message_dedup.attempts + 1,
         updated_at = now()
       WHERE wa_inbound_message_dedup.status = 'failed'
          OR (
            wa_inbound_message_dedup.status = 'processing'
            AND wa_inbound_message_dedup.updated_at < now() - interval '5 minutes'
          )
       RETURNING message_id`,
      [this.accountId, messageId]
    );
    const claimed = (result.rowCount ?? 0) > 0;
    if (!claimed) {
      await this.recordEvent("inbound_duplicate");
    }
    return claimed;
  }

  async markSent(messageId: string): Promise<void> {
    await this.pool.query(
      `UPDATE wa_inbound_message_dedup
          SET status = 'sent', updated_at = now()
        WHERE account_id = $1 AND message_id = $2`,
      [this.accountId, messageId]
    );
    await this.recordEvent("inbound_reply_accepted");
  }

  async markFailed(messageId: string): Promise<void> {
    await this.pool.query(
      `UPDATE wa_inbound_message_dedup
          SET status = 'failed', updated_at = now()
        WHERE account_id = $1 AND message_id = $2`,
      [this.accountId, messageId]
    );
    await this.recordEvent("inbound_processing_failure");
  }

  private async recordEvent(
    eventType: "inbound_duplicate" | "inbound_processing_failure" | "inbound_reply_accepted"
  ): Promise<void> {
    try {
      await recordOperationalEvent(this.pool, this.accountId, eventType);
    } catch (error) {
      this.logger?.error(
        { err: error, eventType },
        "WhatsApp operational event could not be recorded."
      );
    }
  }
}
