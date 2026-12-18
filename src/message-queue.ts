import { randomUUID } from "node:crypto";
import type { ServiceLogger } from "./logger.js";
import {
  type MessageStore,
  type EnqueueResult,
  type MessageHistoryEntry,
} from "./message-store.js";
import { normalizeTanzanianPhone, toWhatsAppJid } from "./phone.js";
import { exponentialBackoff, isRetryableSendError, sendErrorCode, SendFailure } from "./retry.js";
import { buildMessage, type MessageKind, type MessageTemplateFields } from "./templates.js";
import type { SupportInteractiveMessage } from "./support-bot.js";

export type MessageSender = {
  canSend(): boolean;
  sendText(
    jid: string,
    text: string,
    options?: { messageId?: string }
  ): Promise<{ messageId?: string | null }>;
  sendInteractive?(
    jid: string,
    message: SupportInteractiveMessage
  ): Promise<{ messageId?: string | null }>;
};

export type QueueConfig = {
  instanceId: string;
  messageMaxAttempts: number;
  queuePollMs: number;
  queueBatchSize: number;
  claimStaleMs: number;
  reconnectBaseDelayMs: number;
  reconnectMaxDelayMs: number;
  sendTimeoutMs: number;
};

export type EnqueueMessageInput = {
  phone: string;
  kind: MessageKind;
  fields: MessageTemplateFields;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
};

export class MessageQueue {
  private timer: NodeJS.Timeout | null = null;
  private processing = false;

  constructor(
    private readonly store: MessageStore,
    private readonly sender: MessageSender,
    private readonly config: QueueConfig,
    private readonly logger: ServiceLogger
  ) {}

  async enqueue(input: EnqueueMessageInput): Promise<EnqueueResult> {
    const phoneE164 = normalizeTanzanianPhone(input.phone);
    if (!phoneE164) {
      throw new SendFailure("INVALID_PHONE", "Nambari ya simu si sahihi.", false);
    }
    if (!input.idempotencyKey.trim()) {
      throw new SendFailure("IDEMPOTENCY_KEY_REQUIRED", "Rejea ya ujumbe inahitajika.", false);
    }

    const body = buildMessage(input.kind, input.fields);
    if (!body.trim()) {
      throw new SendFailure("EMPTY_MESSAGE", "Ujumbe hauna maudhui.", false);
    }

    return this.store.enqueue({
      idempotencyKey: input.idempotencyKey,
      phoneE164,
      kind: input.kind,
      body,
      metadata: {
        ...input.metadata,
        kind: input.kind,
        requestedAt: new Date().toISOString(),
      },
      maxAttempts: this.config.messageMaxAttempts,
    });
  }

  async history(
    phone: string | null,
    limit: number
  ): Promise<MessageHistoryEntry[]> {
    const normalized = phone ? normalizeTanzanianPhone(phone) : null;
    if (phone && !normalized) {
      throw new SendFailure("INVALID_PHONE", "Nambari ya simu si sahihi.", false);
    }
    return this.store.history(normalized, limit);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processOnce().catch((error) => {
        this.logger.error({ err: error }, "WhatsApp queue poll failed");
      });
    }, this.config.queuePollMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async processOnce(): Promise<number> {
    if (this.processing || !this.sender.canSend()) return 0;
    this.processing = true;
    try {
      const jobs = await this.store.claim(
        this.config.queueBatchSize,
        this.config.instanceId,
        this.config.claimStaleMs
      );
      let processed = 0;
      for (const job of jobs) {
        try {
          const result = await this.sendWithTimeout(job.id, job.phoneE164, job.body);
          await this.store.markSent(job.id, result.messageId ?? null);
          processed += 1;
          this.logger.info(
            { jobId: job.id, kind: job.kind, attempts: job.attempts },
            "WhatsApp message sent"
          );
        } catch (error) {
          const code = sendErrorCode(error);
          const retryable = isRetryableSendError(error);
          const exhausted = !retryable || job.attempts >= job.maxAttempts;
          const delayMs = exponentialBackoff(
            job.attempts,
            this.config.reconnectBaseDelayMs,
            this.config.reconnectMaxDelayMs
          );
          await this.store.markFailed({
            id: job.id,
            attempts: job.attempts,
            maxAttempts: job.maxAttempts,
            errorCode: code,
            nextAttemptAt: new Date(Date.now() + delayMs),
            final: exhausted,
          });
          this.logger.warn(
            { jobId: job.id, kind: job.kind, attempts: job.attempts, code, exhausted },
            "WhatsApp message send failed"
          );
        }
      }
      return processed;
    } finally {
      this.processing = false;
    }
  }

  private async sendWithTimeout(
    jobId: string,
    phoneE164: string,
    body: string
  ): Promise<{ messageId?: string | null }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new SendFailure("WA_SEND_TIMEOUT", "WhatsApp took too long to respond.", true));
      }, this.config.sendTimeoutMs);
    });

    try {
      return await Promise.race([
        this.sender.sendText(toWhatsAppJid(phoneE164), body, { messageId: jobId }),
        timeout,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
