import "dotenv/config";

function integer(name: string, fallback: number, minimum = 1): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer of at least ${minimum}.`);
  }
  return parsed;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required WhatsApp service configuration: ${name}.`);
  return value;
}

export type ServiceConfig = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const encryptionKey = Buffer.from(required("WHATSAPP_ENCRYPTION_KEY"), "base64");
  if (encryptionKey.length !== 32) {
    throw new Error("WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }

  const serviceToken = required("WHATSAPP_SERVICE_TOKEN");
  if (Buffer.byteLength(serviceToken, "utf8") < 32) {
    throw new Error("WHATSAPP_SERVICE_TOKEN must contain at least 32 bytes.");
  }
  const backendBaseUrl = process.env.VICOBA_BACKEND_URL?.trim() || null;
  if (backendBaseUrl) {
    let parsedBackendUrl: URL;
    try {
      parsedBackendUrl = new URL(backendBaseUrl);
    } catch {
      throw new Error("VICOBA_BACKEND_URL must be a valid URL.");
    }
    const privateRailwayHost = parsedBackendUrl.hostname.endsWith(".railway.internal");
    const localHost = ["localhost", "127.0.0.1", "::1"].includes(
      parsedBackendUrl.hostname
    );
    if (
      !["http:", "https:"].includes(parsedBackendUrl.protocol) ||
      (parsedBackendUrl.protocol !== "https:" && !privateRailwayHost && !localHost) ||
      parsedBackendUrl.username ||
      parsedBackendUrl.password
    ) {
      throw new Error(
        "VICOBA_BACKEND_URL must use HTTPS, a Railway private URL, or localhost and must not contain credentials."
      );
    }
  }

  const port = integer("PORT", 4001);
  const lockTtlMs = integer("WA_LOCK_TTL_MS", 45_000, 10_000);
  const lockHeartbeatMs = integer("WA_LOCK_HEARTBEAT_MS", 15_000, 5_000);
  if (lockHeartbeatMs >= lockTtlMs) {
    throw new Error("WA_LOCK_HEARTBEAT_MS must be smaller than WA_LOCK_TTL_MS.");
  }

  return {
    nodeEnv: process.env.NODE_ENV ?? "development",
    port,
    instanceId: process.env.WA_INSTANCE_ID?.trim() || `wa-${process.pid}`,
    accountId: process.env.WA_ACCOUNT_ID?.trim() || "vicoba-primary",
    databaseUrl: required("DATABASE_URL"),
    databaseSsl: process.env.DATABASE_SSL === "true" || process.env.NODE_ENV === "production",
    databaseSslRejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false",
    databasePoolSize: integer("DATABASE_POOL_SIZE", 5),
    encryptionKey,
    serviceToken,
    backendBaseUrl: backendBaseUrl?.replace(/\/+$/, "") ?? null,
    logLevel: process.env.LOG_LEVEL?.trim() || "info",
    qrTtlMs: integer("WA_QR_TTL_MS", 60_000, 15_000),
    lockTtlMs,
    lockHeartbeatMs,
    lockPollMs: integer("WA_LOCK_POLL_MS", 5_000, 1_000),
    queuePollMs: integer("WA_QUEUE_POLL_MS", 1_500, 250),
    claimStaleMs: integer("WA_CLAIM_STALE_MS", 60_000, 5_000),
    maxReconnectAttempts: integer("WA_MAX_RECONNECT_ATTEMPTS", 12, 1),
    reconnectBaseDelayMs: integer("WA_RECONNECT_BASE_DELAY_MS", 1_000, 250),
    reconnectMaxDelayMs: integer("WA_RECONNECT_MAX_DELAY_MS", 60_000, 1_000),
    messageMaxAttempts: integer("WA_MESSAGE_MAX_ATTEMPTS", 5, 1),
    sendTimeoutMs: integer("WA_SEND_TIMEOUT_MS", 20_000, 5_000),
    queueBatchSize: integer("WA_QUEUE_BATCH_SIZE", 10),
  };
}
