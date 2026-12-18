import type pg from "pg";
import type { EncryptedEnvelope } from "./crypto.js";

type ConversationMetrics = {
  active: number;
  awaitingPin: number;
  supportFlow: number;
  dataView: number;
  unreadable: number;
};

const supportScreens = new Set([
  "support_topics",
  "awaiting_support_description",
  "awaiting_support_confirmation",
]);

async function getConversationMetrics(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope
): Promise<ConversationMetrics> {
  const result = await pool.query<{ encrypted_state: string }>(
    `SELECT encrypted_state
       FROM wa_support_conversations
      WHERE account_id = $1 AND expires_at > now()`,
    [accountId]
  );
  const metrics: ConversationMetrics = {
    active: 0,
    awaitingPin: 0,
    supportFlow: 0,
    dataView: 0,
    unreadable: 0,
  };
  for (const row of result.rows) {
    try {
      const state = envelope.decryptJson<{ screen?: unknown }>(row.encrypted_state);
      if (typeof state.screen !== "string") {
        metrics.unreadable += 1;
        continue;
      }
      metrics.active += 1;
      if (state.screen === "awaiting_pin") metrics.awaitingPin += 1;
      if (supportScreens.has(state.screen)) metrics.supportFlow += 1;
      if (state.screen === "data_view") metrics.dataView += 1;
    } catch {
      metrics.unreadable += 1;
    }
  }
  return metrics;
}

export async function getWhatsAppMonitoringSummary(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope
) {
  const [queue, eventRows, conversations] = await Promise.all([
    pool.query<{
      pending: string;
      processing: string;
      failed: string;
      dead: string;
      sent_accepted_24h: string;
      otp_accepted_24h: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE status = 'pending')::text AS pending,
         count(*) FILTER (WHERE status = 'processing')::text AS processing,
         count(*) FILTER (WHERE status = 'failed')::text AS failed,
         count(*) FILTER (WHERE status = 'dead')::text AS dead,
         count(*) FILTER (
           WHERE status = 'sent' AND sent_at >= now() - interval '24 hours'
         )::text AS sent_accepted_24h,
         count(*) FILTER (
           WHERE kind = 'otp' AND status = 'sent'
             AND sent_at >= now() - interval '24 hours'
         )::text AS otp_accepted_24h
       FROM wa_message_jobs`
    ),
    pool.query<{
      event_type: string;
      last_24h: string;
      last_7d: string;
    }>(
      `SELECT event_type,
              count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::text AS last_24h,
              count(*) FILTER (WHERE created_at >= now() - interval '7 days')::text AS last_7d
         FROM wa_operational_events
        WHERE account_id = $1
          AND created_at >= now() - interval '7 days'
        GROUP BY event_type`,
      [accountId]
    ),
    getConversationMetrics(pool, accountId, envelope),
  ]);
  const events = Object.fromEntries(eventRows.rows.map((row) => [
    row.event_type,
    { last24Hours: Number(row.last_24h), last7Days: Number(row.last_7d) },
  ]));
  const counts = queue.rows[0];
  return {
    generatedAt: new Date().toISOString(),
    queue: {
      pending: Number(counts.pending),
      processing: Number(counts.processing),
      failed: Number(counts.failed),
      dead: Number(counts.dead),
      sentAcceptedByWhatsAppLast24Hours: Number(counts.sent_accepted_24h),
      otpAcceptedByWhatsAppLast24Hours: Number(counts.otp_accepted_24h),
    },
    operationalEvents: events,
    conversations,
    deliveryConfirmationAvailable: false,
  };
}
