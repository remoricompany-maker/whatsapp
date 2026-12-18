import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { EncryptedEnvelope } from "./crypto.js";
import { ServiceError } from "./errors.js";
import type { ServiceLogger } from "./logger.js";
import { createApp } from "./routes.js";

const serviceToken = "test-service-token-with-at-least-32-bytes";
const logger = { error() {}, warn() {}, info() {} } as unknown as ServiceLogger;
const envelope = new EncryptedEnvelope(randomBytes(32));
let lastEnqueued: unknown;
const pool = {
  query: async (sql: string) => {
    if (sql.includes("FROM wa_message_jobs")) {
      return {
        rows: [{
          pending: "2",
          processing: "1",
          failed: "0",
          dead: "0",
          sent_accepted_24h: "4",
          otp_accepted_24h: "2",
        }],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 1 };
  },
};

const manager = {
  canSend: () => false,
  getStatus: async () => ({ status: "disconnected", connectedPhone: null }),
  getQr: async () => {
    throw new ServiceError(410, "QR_EXPIRED", "Msimbo wa QR umemalizika. Bonga upya.");
  },
  start: async () => ({ status: "connecting" }),
  stop: async () => ({ status: "disconnected" }),
  logout: async () => ({ status: "logged_out" }),
  reconnect: async () => ({ status: "connecting" }),
};

const queue = {
  enqueue: async (input: unknown) => {
    lastEnqueued = input;
    return { id: "job-1", status: "pending", duplicate: false };
  },
  history: async () => [],
};

const app = createApp({
  config: {
    serviceToken,
    accountId: "test",
    port: 0,
  } as never,
  pool: pool as never,
  envelope,
  manager: manager as never,
  queue: queue as never,
  logger,
});

const server = app.listen(0);
let baseUrl: string;

before(async () => {
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  await once(server, "close");
});

test("health endpoint is public", async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { status: string };
  assert.equal(body.status, "ok");
});

test("internal endpoints require the service token", async () => {
  const unauthorized = await fetch(`${baseUrl}/internal/v1/connection/status`);
  assert.equal(unauthorized.status, 401);

  const authorized = await fetch(`${baseUrl}/internal/v1/connection/status`, {
    headers: { "x-service-token": serviceToken },
  });
  assert.equal(authorized.status, 200);
  const body = (await authorized.json()) as { data: { status: string } };
  assert.equal(body.data.status, "disconnected");
});

test("monitoring requires service authentication and returns privacy-safe counts", async () => {
  const unauthorized = await fetch(`${baseUrl}/internal/v1/monitoring`);
  assert.equal(unauthorized.status, 401);

  const response = await fetch(`${baseUrl}/internal/v1/monitoring`, {
    headers: { "x-service-token": serviceToken },
  });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    data: {
      queue: { pending: number; sentAcceptedByWhatsAppLast24Hours: number };
      conversations: Record<string, number>;
      deliveryConfirmationAvailable: boolean;
    };
  };
  assert.equal(body.data.queue.pending, 2);
  assert.equal(body.data.queue.sentAcceptedByWhatsAppLast24Hours, 4);
  assert.equal(body.data.deliveryConfirmationAvailable, false);
  assert.deepEqual(body.data.conversations, {
    active: 0,
    awaitingPin: 0,
    supportFlow: 0,
    dataView: 0,
    unreadable: 0,
  });
  assert.equal(JSON.stringify(body).includes(serviceToken), false);
});

test("internal endpoints accept Railway forwarded client IP headers", async () => {
  const response = await fetch(`${baseUrl}/internal/v1/connection/status`, {
    headers: {
      "x-service-token": serviceToken,
      "x-forwarded-for": "203.0.113.10",
    },
  });
  assert.equal(response.status, 200);
});

test("expired QR requests return 410 without logging an internal service failure", async () => {
  const response = await fetch(`${baseUrl}/internal/v1/connection/qr`, {
    headers: { "x-service-token": serviceToken },
  });
  assert.equal(response.status, 410);
  assert.deepEqual(await response.json(), {
    error: {
      code: "QR_EXPIRED",
      message: "Msimbo wa QR umemalizika. Bonga upya.",
    },
  });
});

test("preserves OTP purpose when queuing a member verification message", async () => {
  const response = await fetch(`${baseUrl}/internal/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-service-token": serviceToken,
    },
    body: JSON.stringify({
      phone: "255712345678",
      kind: "otp",
      idempotencyKey: "test-otp-purpose-01",
      fields: { code: "123456", purpose: "reset_password" },
    }),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(
    (lastEnqueued as { fields: { code: string; purpose: string } }).fields,
    { code: "123456", purpose: "reset_password" }
  );
});
