import { randomUUID } from "node:crypto";
import QRCode from "qrcode";
import {
  Browsers,
  makeWASocket,
  type ReconnectContext,
  type WASocket,
} from "@whiskeysockets/baileys";
import type pg from "pg";
import { recordAudit } from "./audit.js";
import type { ManagedAuthState } from "./auth-state.js";
import { acquireConnectionLock, type ConnectionLock } from "./connection-lock.js";
import {
  clearConnectedIdentity,
  clearQr,
  ensureConnectionState,
  getConnectionState,
  getQr,
  recordConnected,
  saveQr,
  setConnectionStatus,
  setDesiredState,
} from "./connection-state.js";
import type { ServiceConfig } from "./config.js";
import type { EncryptedEnvelope } from "./crypto.js";
import type { ServiceLogger } from "./logger.js";
import type { MessageSender } from "./message-queue.js";
import { classifyDisconnect, SendFailure, type DisconnectAction } from "./retry.js";

type SocketFactory = typeof makeWASocket;

export class ConnectionManager implements MessageSender {
  private socket: WASocket | null = null;
  private lock: ConnectionLock | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lockPollTimer: NodeJS.Timeout | null = null;
  private starting = false;
  private desiredConnected = false;
  private generation = 0;

  constructor(
    private readonly config: ServiceConfig,
    private readonly pool: pg.Pool,
    private readonly envelope: EncryptedEnvelope,
    private readonly logger: ServiceLogger,
    private readonly authState: ManagedAuthState,
    private readonly socketFactory: SocketFactory = makeWASocket
  ) {}

  canSend(): boolean {
    return this.socket?.status === "open";
  }

  async initialize(): Promise<void> {
    await ensureConnectionState(this.pool, this.config.accountId);
    const state = await getConnectionState(this.pool, this.config.accountId, this.envelope);
    this.desiredConnected = state.desiredState === "connected";
    if (this.desiredConnected) {
      this.logger.info("Restoring persisted WhatsApp connection intent");
      await this.ensureSocket();
    } else {
      await setConnectionStatus(this.pool, this.config.accountId, "disconnected");
    }
  }

  async getStatus() {
    return getConnectionState(this.pool, this.config.accountId, this.envelope);
  }

  async getQr(): Promise<{ dataUrl: string; expiresAt: string }> {
    const qr = await getQr(this.pool, this.config.accountId, this.envelope);
    if (!qr) {
      throw new SendFailure("QR_EXPIRED", "Msimbo wa QR umemalizika. Bonga upya.", false);
    }
    return qr;
  }

  async start(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "connected");
    this.desiredConnected = true;
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.start",
    });
    await this.ensureSocket();
    return this.getStatus();
  }

  async stop(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "disconnected");
    this.desiredConnected = false;
    await clearQr(this.pool, this.config.accountId);
    await this.teardownSocket();
    await setConnectionStatus(this.pool, this.config.accountId, "disconnected");
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.disconnect",
    });
    return this.getStatus();
  }

  async logout(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "disconnected");
    this.desiredConnected = false;

    const socket = this.socket;
    if (socket) {
      try {
        await socket.logout();
      } catch (error) {
        this.logger.warn({ err: error }, "WhatsApp logout request failed");
      }
    }

    await this.teardownSocket();
    await this.authState.clearSession();
    await clearConnectedIdentity(this.pool, this.config.accountId);
    await setConnectionStatus(this.pool, this.config.accountId, "logged_out");
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.logout",
    });
    return this.getStatus();
  }

  async reconnect(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "connected");
    this.desiredConnected = true;
    await this.teardownSocket();
    await clearQr(this.pool, this.config.accountId);
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.reconnect",
    });
    await this.ensureSocket();
    return this.getStatus();
  }

  async shutdown(): Promise<void> {
    this.desiredConnected = false;
    await this.teardownSocket();
  }

  async sendText(
    jid: string,
    text: string,
    options?: { messageId?: string }
  ): Promise<{ messageId?: string | null }> {
    const socket = this.socket;
    if (!socket || socket.status !== "open") {
      throw new SendFailure("WA_NOT_CONNECTED", "WhatsApp bado haijaunganishwa.", true);
    }

    const message = await socket.sendMessage(jid, { text }, { messageId: options?.messageId });
    return { messageId: message?.key?.id ?? options?.messageId ?? null };
  }

  private async ensureSocket(): Promise<void> {
    if (this.socket) {
      if (this.socket.status === "closed") {
        try {
          await this.socket.connect();
        } catch (error) {
          this.logger.warn({ err: error }, "WhatsApp reconnect attempt failed");
        }
      }
      return;
    }
    if (this.starting) return;
    this.starting = true;

    try {
      const lock = await acquireConnectionLock(
        this.pool,
        this.config.accountId,
        this.config.lockTtlMs
      );
      if (!lock) {
        await setConnectionStatus(this.pool, this.config.accountId, "waiting_for_lock");
        this.ensureLockPolling();
        return;
      }

      this.lock = lock;
      this.stopLockPolling();
      this.startHeartbeat();
      await this.createSocket();
    } finally {
      this.starting = false;
    }
  }

  private async createSocket(): Promise<void> {
    const generation = ++this.generation;
    const socket = this.socketFactory({
      auth: { creds: this.authState.creds, keys: this.authState.keys },
      autoConnect: false,
      reconnect: (context: ReconnectContext) => this.reconnectDecision(context, generation),
      markOnlineOnConnect: true,
      syncFullHistory: false,
      browser: Browsers.ubuntu("Chrome"),
    });
    this.socket = socket;

    socket.ev.on("creds.update", () => {
      void this.authState.saveCreds().catch((error) => {
        this.logger.error({ err: error }, "Failed to persist WhatsApp credentials");
      });
    });

    socket.ev.on("connection.update", (update) => {
      if (generation !== this.generation) return;
      void this.handleConnectionUpdate(generation, update).catch((error) => {
        this.logger.error({ err: error }, "Failed to process WhatsApp connection update");
      });
    });

    try {
      await socket.connect();
    } catch (error) {
      const code = this.statusCodeFromError(error);
      this.logger.warn({ code }, "WhatsApp connection attempt failed");
      await setConnectionStatus(this.pool, this.config.accountId, "reconnecting", {
        errorCode: code ? String(code) : "CONNECT_FAILED",
      });
    }
  }

  private reconnectDecision(context: ReconnectContext, generation: number): number | false {
    if (generation !== this.generation) return false;
    const decision = classifyDisconnect({
      statusCode: context.statusCode,
      attempt: context.attempt,
      desiredConnected: this.desiredConnected,
      hasLock: this.lock !== null,
      baseDelayMs: this.config.reconnectBaseDelayMs,
      maxDelayMs: this.config.reconnectMaxDelayMs,
      maxAttempts: this.config.maxReconnectAttempts,
    });

    void this.applyDecision(decision, context.statusCode ?? null);

    return decision.delayMs ?? false;
  }

  private async handleConnectionUpdate(
    generation: number,
    update: {
      connection?: "open" | "connecting" | "close";
      qr?: string;
      lastDisconnect?: { error?: unknown };
    }
  ): Promise<void> {
    if (generation !== this.generation) return;

    if (update.qr) {
      const dataUrl = await QRCode.toDataURL(update.qr, {
        margin: 1,
        width: 512,
        errorCorrectionLevel: "M",
      });
      await saveQr(
        this.pool,
        this.config.accountId,
        this.envelope,
        dataUrl,
        new Date(Date.now() + this.config.qrTtlMs)
      );
      await setConnectionStatus(this.pool, this.config.accountId, "connecting");
      return;
    }

    if (update.connection === "connecting") {
      await setConnectionStatus(this.pool, this.config.accountId, "connecting");
      return;
    }

    if (update.connection === "open") {
      const jid = this.authState.creds.me?.id ?? null;
      const phone = jid ? this.phoneFromJid(jid) : null;
      await recordConnected(
        this.pool,
        this.config.accountId,
        this.envelope,
        jid ?? "pending",
        phone
      );
      await this.authState.saveCreds();
      this.logger.info({ hasJid: Boolean(jid) }, "WhatsApp connection established");
      return;
    }

    if (update.connection === "close") {
      const statusCode = this.statusCodeFromError(update.lastDisconnect?.error);
      await clearQr(this.pool, this.config.accountId);
      await setConnectionStatus(this.pool, this.config.accountId, "reconnecting", {
        errorCode: statusCode === null ? null : String(statusCode),
        retryCount: 0,
        lastDisconnectedAt: true,
      });
      this.logger.info({ code: statusCode }, "WhatsApp connection closed");

      const decision = classifyDisconnect({
        statusCode: statusCode ?? undefined,
        attempt: 1,
        desiredConnected: this.desiredConnected,
        hasLock: this.lock !== null,
        baseDelayMs: this.config.reconnectBaseDelayMs,
        maxDelayMs: this.config.reconnectMaxDelayMs,
        maxAttempts: this.config.maxReconnectAttempts,
      });
      await this.applyDecision(decision, statusCode);
    }
  }

  private async applyDecision(
    decision: DisconnectAction,
    statusCode: number | null
  ): Promise<void> {
    await setConnectionStatus(this.pool, this.config.accountId, decision.status, {
      errorCode: statusCode === null ? null : String(statusCode),
      lastDisconnectedAt: true,
    });

    if (decision.action === "stop" || decision.action === "replace") {
      this.desiredConnected = false;
      await setDesiredState(this.pool, this.config.accountId, "disconnected");
      await clearQr(this.pool, this.config.accountId);
      await this.teardownSocket();
    }
  }

  private async teardownSocket(): Promise<void> {
    this.generation += 1;
    const socket = this.socket;
    this.socket = null;
    this.stopHeartbeat();

    if (socket) {
      try {
        await socket.end(new Error("LOCAL_SHUTDOWN"));
      } catch (error) {
        this.logger.debug({ err: error }, "WhatsApp socket end failed");
      }
    }

    if (this.lock) {
      await this.lock.release();
      this.lock = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const lock = this.lock;
      if (!lock) return;
      void lock.heartbeat().then((alive) => {
        if (!alive) {
          this.logger.warn("WhatsApp connection lock was lost");
          void this.teardownSocket();
        }
      });
    }, this.config.lockHeartbeatMs);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private ensureLockPolling(): void {
    if (this.lockPollTimer) return;
    this.lockPollTimer = setInterval(() => {
      if (!this.desiredConnected || this.socket || this.starting) {
        this.stopLockPolling();
        return;
      }
      void this.ensureSocket().catch((error) => {
        this.logger.error({ err: error }, "WhatsApp lock poll failed");
      });
    }, this.config.lockPollMs);
    this.lockPollTimer.unref();
  }

  private stopLockPolling(): void {
    if (!this.lockPollTimer) return;
    clearInterval(this.lockPollTimer);
    this.lockPollTimer = null;
  }

  private statusCodeFromError(error: unknown): number | null {
    if (!error || typeof error !== "object") return null;
    const output = (error as { output?: { statusCode?: number } }).output;
    if (typeof output?.statusCode === "number") return output.statusCode;
    const code = (error as { code?: unknown }).code;
    return typeof code === "number" ? code : null;
  }

  private phoneFromJid(jid: string): string | null {
    const local = jid.split("@")[0]?.split(":")[0] ?? "";
    if (/^255[67]\d{8}$/.test(local)) return `+${local}`;
    return null;
  }
}
