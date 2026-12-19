import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { ManagedAuthState } from "./auth-state.js";
import { ConnectionManager } from "./connection-manager.js";
import type { ServiceConfig } from "./config.js";
import { EncryptedEnvelope } from "./crypto.js";
import type { ServiceLogger } from "./logger.js";

const config = {
  accountId: "test-account",
  encryptionKey: randomBytes(32),
  logLevel: "silent",
  lockTtlMs: 30_000,
  lockHeartbeatMs: 15_000,
  lockPollMs: 5_000,
  reconnectBaseDelayMs: 1_000,
  reconnectMaxDelayMs: 30_000,
  maxReconnectAttempts: 5,
  qrTtlMs: 60_000,
} as ServiceConfig;

const logger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
} as unknown as ServiceLogger;

const authState = {
  creds: { me: null },
  keys: {},
  async saveCreds() {},
  async clearSession() {},
} as unknown as ManagedAuthState;

function createManager() {
  const queries: string[] = [];
  let connectCalls = 0;
  let resolveConnect: (() => void) | null = null;

  const pool = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes("INSERT INTO wa_connection_lock")) {
        return { rows: [{ owner_id: "lock-owner" }], rowCount: 1 };
      }
      if (sql.includes("SELECT desired_state, status")) {
        return {
          rows: [{
            desired_state: "connected",
            status: "connecting",
            connected_jid: null,
            connected_phone_encrypted: null,
            qr_expires_at: null,
            last_connected_at: null,
            last_disconnected_at: null,
            last_error_code: null,
            retry_count: 0,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("SELECT 1 FROM wa_auth_states")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT owner_id FROM wa_connection_lock")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
  };

  const socket = {
    status: "connecting",
    ev: { on() {} },
    connect() {
      connectCalls += 1;
      return new Promise<void>((resolve) => {
        resolveConnect = resolve;
      });
    },
    async end() {},
    async logout() {},
    async sendMessage() {
      return { key: { id: "sent" } };
    },
  };

  const manager = new ConnectionManager(
    config,
    pool as never,
    new EncryptedEnvelope(randomBytes(32)),
    logger,
    authState,
    (() => socket) as never
  );

  return {
    manager,
    queries,
    get connectCalls() {
      return connectCalls;
    },
    finishConnect() {
      resolveConnect?.();
      resolveConnect = null;
    },
  };
}

test("start returns before the WhatsApp socket handshake completes", async () => {
  const harness = createManager();
  const startedAt = Date.now();
  const state = await harness.manager.start();

  assert.equal(state.status, "connecting");
  assert.ok(Date.now() - startedAt < 1_000, "start must not wait for the socket");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.connectCalls, 1);

  harness.finishConnect();
  await harness.manager.shutdown();
});

test("reconnect returns before the WhatsApp socket handshake completes", async () => {
  const harness = createManager();
  const startedAt = Date.now();
  const state = await harness.manager.reconnect();

  assert.equal(state.status, "connecting");
  assert.ok(Date.now() - startedAt < 1_000, "reconnect must not wait for the socket");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.connectCalls, 1);
  assert.ok(harness.queries.some((sql) => sql.includes("qr_encrypted = NULL")));

  harness.finishConnect();
  await harness.manager.shutdown();
});
