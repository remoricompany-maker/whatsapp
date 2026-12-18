import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ServiceLogger } from "./logger.js";
import { MessageQueue, type MessageSender } from "./message-queue.js";
import {
  type ClaimedJob,
  type EnqueueInput,
  type EnqueueResult,
  type MessageHistoryEntry,
  type MessageStore,
} from "./message-store.js";
import { SendFailure } from "./retry.js";

const logger = { error() {}, warn() {}, info() {} } as unknown as ServiceLogger;

const config = {
  instanceId: "test-instance",
  messageMaxAttempts: 3,
  queuePollMs: 1000,
  queueBatchSize: 10,
  claimStaleMs: 1000,
  reconnectBaseDelayMs: 10,
  reconnectMaxDelayMs: 20,
  sendTimeoutMs: 1000,
};

type StoredJob = EnqueueInput & {
  id: string;
  status: string;
  attempts: number;
  waMessageId: string | null;
  lastErrorCode: string | null;
};

class MemoryStore implements MessageStore {
  jobs = new Map<string, StoredJob>();
  byKey = new Map<string, string>();

  async enqueue(input: EnqueueInput): Promise<EnqueueResult> {
    const existingId = this.byKey.get(input.idempotencyKey);
    if (existingId) {
      return { id: existingId, status: this.jobs.get(existingId)!.status, duplicate: true };
    }
    const id = randomUUID();
    this.jobs.set(id, {
      ...input,
      id,
      status: "pending",
      attempts: 0,
      waMessageId: null,
      lastErrorCode: null,
    });
    this.byKey.set(input.idempotencyKey, id);
    return { id, status: "pending", duplicate: false };
  }

  async claim(limit: number): Promise<ClaimedJob[]> {
    const claimed: ClaimedJob[] = [];
    for (const job of this.jobs.values()) {
      if (claimed.length >= limit) break;
      if (!["pending", "failed"].includes(job.status)) continue;
      job.attempts += 1;
      job.status = "processing";
      claimed.push({
        id: job.id,
        idempotencyKey: job.idempotencyKey,
        phoneE164: job.phoneE164,
        kind: job.kind,
        body: job.body,
        metadata: job.metadata ?? {},
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
      });
    }
    return claimed;
  }

  async markSent(id: string, waMessageId: string | null): Promise<void> {
    const job = this.jobs.get(id)!;
    job.status = "sent";
    job.waMessageId = waMessageId;
  }

  async markFailed(input: {
    id: string;
    attempts: number;
    maxAttempts: number;
    errorCode: string;
    final: boolean;
  }): Promise<void> {
    const job = this.jobs.get(input.id)!;
    job.status = input.final || input.attempts >= input.maxAttempts ? "dead" : "failed";
    job.lastErrorCode = input.errorCode;
  }

  async history(): Promise<MessageHistoryEntry[]> {
    return [...this.jobs.values()].map((job) => ({
      id: job.id,
      idempotencyKey: job.idempotencyKey,
      phone: `${job.phoneE164.slice(0, 5)}••••${job.phoneE164.slice(-3)}`,
      kind: job.kind,
      status: job.status,
      attempts: job.attempts,
      waMessageId: job.waMessageId,
      lastErrorCode: job.lastErrorCode,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sentAt: null,
      metadata: {},
    }));
  }
}

function sender(overrides: Partial<MessageSender> = {}): MessageSender {
  return {
    canSend: () => true,
    sendText: async (_jid, _text, options) => ({ messageId: options?.messageId ?? "wa-1" }),
    ...overrides,
  };
}

test("enqueue normalizes phone numbers and prevents duplicate jobs", async () => {
  const queue = new MessageQueue(new MemoryStore(), sender(), config, logger);
  const first = await queue.enqueue({
    phone: "0712345678",
    kind: "otp",
    fields: { code: "123456" },
    idempotencyKey: "otp-registration-1",
  });
  const second = await queue.enqueue({
    phone: "+255712345678",
    kind: "otp",
    fields: { code: "123456" },
    idempotencyKey: "otp-registration-1",
  });

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
});

test("rejects invalid phone numbers and empty messages", async () => {
  const queue = new MessageQueue(new MemoryStore(), sender(), config, logger);
  await assert.rejects(
    queue.enqueue({
      phone: "123",
      kind: "text",
      fields: { body: "Habari" },
      idempotencyKey: "invalid-phone-1",
    })
  );
  await assert.rejects(
    queue.enqueue({
      phone: "0712345678",
      kind: "text",
      fields: {},
      idempotencyKey: "empty-message-1",
    })
  );
});

test("processes queued messages and records WhatsApp message IDs", async () => {
  const store = new MemoryStore();
  const seen: Array<{ jid: string; text: string; messageId?: string }> = [];
  const queue = new MessageQueue(
    store,
    sender({
      sendText: async (jid, text, options) => {
        seen.push({ jid, text, messageId: options?.messageId });
        return { messageId: "wa-123" };
      },
    }),
    config,
    logger
  );

  const job = await queue.enqueue({
    phone: "0712345678",
    kind: "contribution",
    fields: { amount: 5000 },
    idempotencyKey: "contribution-1",
  });
  const processed = await queue.processOnce();

  assert.equal(processed, 1);
  assert.equal(seen[0]?.jid, "255712345678@s.whatsapp.net");
  assert.equal(store.jobs.get(job.id)?.status, "sent");
  assert.equal(store.jobs.get(job.id)?.waMessageId, "wa-123");
});

test("stops retrying non-retryable send failures", async () => {
  const store = new MemoryStore();
  const queue = new MessageQueue(
    store,
    sender({
      sendText: async () => {
        throw new SendFailure("INVALID_JID", "bad recipient", false);
      },
    }),
    config,
    logger
  );

  const job = await queue.enqueue({
    phone: "0712345678",
    kind: "text",
    fields: { body: "Habari" },
    idempotencyKey: "bad-recipient-1",
  });
  await queue.processOnce();

  assert.equal(store.jobs.get(job.id)?.status, "dead");
  assert.equal(store.jobs.get(job.id)?.lastErrorCode, "INVALID_JID");
});
