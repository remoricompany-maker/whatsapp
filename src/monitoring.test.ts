import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { EncryptedEnvelope } from "./crypto.js";
import { getWhatsAppMonitoringSummary } from "./monitoring.js";

test("monitoring reports counts without exposing encrypted conversation contents", async () => {
  const envelope = new EncryptedEnvelope(randomBytes(32));
  const queries: string[] = [];
  const pool = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes("FROM wa_message_jobs")) {
        return {
          rows: [{
            pending: "1",
            processing: "2",
            failed: "3",
            dead: "4",
            sent_accepted_24h: "5",
            otp_accepted_24h: "6",
          }],
        };
      }
      if (sql.includes("FROM wa_operational_events")) {
        return {
          rows: [{
            event_type: "inbound_duplicate",
            last_24h: "7",
            last_7d: "8",
          }],
        };
      }
      return {
        rows: [{
          encrypted_state: envelope.encryptJson({
            screen: "awaiting_pin",
            accessToken: "never-return-this-token",
            supportDraft: "never-return-this-message",
          }),
        }],
      };
    },
  };

  const summary = await getWhatsAppMonitoringSummary(
    pool as never,
    "account-test",
    envelope
  );
  assert.equal(summary.queue.pending, 1);
  assert.equal(summary.queue.otpAcceptedByWhatsAppLast24Hours, 6);
  assert.equal(summary.operationalEvents.inbound_duplicate.last7Days, 8);
  assert.deepEqual(summary.conversations, {
    active: 1,
    awaitingPin: 1,
    supportFlow: 0,
    dataView: 0,
    unreadable: 0,
  });
  assert.equal(summary.deliveryConfirmationAvailable, false);
  assert.equal(queries.length, 3);
  assert.equal(JSON.stringify(summary).includes("never-return-this"), false);
});
