import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { EncryptedEnvelope } from "./crypto.js";
import { withTransaction } from "./database.js";
import { maskPhone } from "./phone.js";

export type EnqueueInput = {
  idempotencyKey: string;
  phoneE164: string;
  kind: string;
  body: string;
  metadata?: Record<string, unknown>;
  maxAttempts: number;
};

export type EnqueueResult = {
  id: string;
  status: string;
  duplicate: boolean;
};

export type ClaimedJob = {
  id: string;
  idempotencyKey: string;
  phoneE164: string;
  kind: string;
  body: string;
  metadata: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
};

export type MessageHistoryEntry = {
  id: string;
  idempotencyKey: string;
  phone: string;
  kind: string;
  status: string;
  attempts: number;
  waMessageId: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  metadata: Record<string, unknown>;
};

export interface MessageStore {
  enqueue(input: EnqueueInput): Promise<EnqueueResult>;
  claim(limit: number, owner: string, staleMs: number): Promise<ClaimedJob[]>;
  markSent(id: string, waMessageId: string | null): Promise<void>;
  markFailed(input: {
    id: string;
    attempts: number;
    maxAttempts: number;
    errorCode: string;
    nextAttemptAt: Date;
    final: boolean;
  }): Promise<void>;
  history(phoneE164: string | null, limit: number): Promise<MessageHistoryEntry[]>;
}

type JobRow = {
  id: string;
  idempotency_key: string;
  phone_e164: string;
  kind: string;
  body_encrypted: string;
  metadata_encrypted: string | null;
  attempts: number;
  max_attempts: number;
};

type HistoryRow = {
  id: string;
  idempotency_key: string;
  phone_e164: string;
  kind: string;
  status: string;
  attempts: number;
  wa_message_id: string | null;
  last_error_code: string | null;
  created_at: Date;
  updated_at: Date;
  sent_at: Date | null;
  metadata_encrypted: string | null;
};

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export class SqlMessageStore implements MessageStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly envelope: EncryptedEnvelope
  ) {}

  async enqueue(input: EnqueueInput): Promise<EnqueueResult> {
    const id = randomUUID();
    const inserted = await this.pool.query<{ id: string; status: string }>(
      `INSERT INTO wa_message_jobs
         (id, idempotency_key, phone_e164, kind, body_encrypted, metadata_encrypted, max_attempts)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id, status`,
      [
        id,
        input.idempotencyKey,
        input.phoneE164,
        input.kind,
        this.envelope.encrypt(input.body),
        this.envelope.encryptJson(input.metadata ?? {}),
        input.maxAttempts,
      ]
    );

    if (inserted.rowCount) {
      return { id: inserted.rows[0].id, status: inserted.rows[0].status, duplicate: false };
    }

    const existing = await this.pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM wa_message_jobs WHERE idempotency_key = $1",
      [input.idempotencyKey]
    );
    const row = existing.rows[0];
    if (!row) throw new Error("Message enqueue conflict did not return an existing job.");
    return { id: row.id, status: row.status, duplicate: true };
  }

  async claim(limit: number, owner: string, staleMs: number): Promise<ClaimedJob[]> {
    return withTransaction(this.pool, async (client) => {
      const selected = await client.query<JobRow>(
        `SELECT id, idempotency_key, phone_e164, kind, body_encrypted,
                metadata_encrypted, attempts, max_attempts
           FROM wa_message_jobs
          WHERE status IN ('pending', 'failed')
            AND next_attempt_at <= now()
            AND (locked_by IS NULL OR locked_at < now() - ($1 * interval '1 millisecond'))
          ORDER BY next_attempt_at
          LIMIT $2
            FOR UPDATE SKIP LOCKED`,
        [staleMs, limit]
      );
      if (!selected.rowCount) return [];

      const ids = selected.rows.map((row) => row.id);
      await client.query(
        `UPDATE wa_message_jobs
            SET status = 'processing',
                attempts = attempts + 1,
                locked_by = $2,
                locked_at = now(),
                updated_at = now()
          WHERE id = ANY($1::uuid[])`,
        [ids, owner]
      );

      return selected.rows.map((row) => ({
        id: row.id,
        idempotencyKey: row.idempotency_key,
        phoneE164: row.phone_e164,
        kind: row.kind,
        body: this.envelope.decrypt(row.body_encrypted),
        metadata: row.metadata_encrypted
          ? this.envelope.decryptJson<Record<string, unknown>>(row.metadata_encrypted)
          : {},
        attempts: row.attempts + 1,
        maxAttempts: row.max_attempts,
      }));
    });
  }

  async markSent(id: string, waMessageId: string | null): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE wa_message_jobs
            SET status = 'sent',
                wa_message_id = $2,
                locked_by = NULL,
                locked_at = NULL,
                sent_at = now(),
                updated_at = now()
          WHERE id = $1`,
        [id, waMessageId]
      );
      await client.query(
        `INSERT INTO wa_message_events (id, job_id, event, details_encrypted)
         VALUES ($1, $2, 'sent', $3)`,
        [randomUUID(), id, this.envelope.encryptJson({ waMessageId })]
      );
    });
  }

  async markFailed(input: {
    id: string;
    attempts: number;
    maxAttempts: number;
    errorCode: string;
    nextAttemptAt: Date;
    final: boolean;
  }): Promise<void> {
    const exhausted = input.final || input.attempts >= input.maxAttempts;
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE wa_message_jobs
            SET status = $2,
                last_error_code = $3,
                next_attempt_at = $4,
                locked_by = NULL,
                locked_at = NULL,
                updated_at = now()
          WHERE id = $1`,
        [
          input.id,
          exhausted ? "dead" : "failed",
          input.errorCode,
          exhausted ? input.nextAttemptAt : input.nextAttemptAt,
        ]
      );
      await client.query(
        `INSERT INTO wa_message_events (id, job_id, event, details_encrypted)
         VALUES ($1, $2, $3, $4)`,
        [
          randomUUID(),
          input.id,
          exhausted ? "dead" : "failed",
          this.envelope.encryptJson({
            errorCode: input.errorCode,
            attempts: input.attempts,
          }),
        ]
      );
    });
  }

  async history(phoneE164: string | null, limit: number): Promise<MessageHistoryEntry[]> {
    const result = await this.pool.query<HistoryRow>(
      `SELECT id, idempotency_key, phone_e164, kind, status, attempts,
              wa_message_id, last_error_code, created_at, updated_at, sent_at,
              metadata_encrypted
         FROM wa_message_jobs
        WHERE ($1::text IS NULL OR phone_e164 = $1)
        ORDER BY created_at DESC
        LIMIT $2`,
      [phoneE164, limit]
    );

    return result.rows.map((row) => ({
      id: row.id,
      idempotencyKey: row.idempotency_key,
      phone: maskPhone(row.phone_e164),
      kind: row.kind,
      status: row.status,
      attempts: row.attempts,
      waMessageId: row.wa_message_id,
      lastErrorCode: row.last_error_code,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      sentAt: iso(row.sent_at),
      metadata: row.metadata_encrypted
        ? this.envelope.decryptJson<Record<string, unknown>>(row.metadata_encrypted)
        : {},
    }));
  }
}
