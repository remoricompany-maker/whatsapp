import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { EncryptedEnvelope } from "./crypto.js";
import type { ServiceLogger } from "./logger.js";
import { createApp } from "./routes.js";

const serviceToken = "test-service-token-with-at-least-32-bytes";
const logger = { error() {}, warn() {}, info() {} } as unknown as ServiceLogger;
const envelope = new EncryptedEnvelope(randomBytes(32));

const manager = {
  canSend: () => false,
  getStatus: async () => ({ status: "disconnected", connectedPhone: null }),
  getQr: async () => {
    throw new Error("no qr");
  },
  start: async () => ({ status: "connecting" }),
  stop: async () => ({ status: "disconnected" }),
  logout: async () => ({ status: "logged_out" }),
  reconnect: async () => ({ status: "connecting" }),
};

const queue = {
  enqueue: async () => ({ id: "job-1", status: "pending", duplicate: false }),
  history: async () => [],
};

const app = createApp({
  config: {
    serviceToken,
    accountId: "test",
    port: 0,
  } as never,
  pool: { query: async () => ({ rows: [], rowCount: 1 }) } as never,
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
