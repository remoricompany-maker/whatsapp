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
  type ConnectionStatus,
} from "./connection-state.js";
import type { ServiceConfig } from "./config.js";
import type { EncryptedEnvelope } from "./crypto.js";
import { SqlInboundMessageStore } from "./inbound-message-store.js";
import type { ServiceLogger } from "./logger.js";
import type { MessageSender } from "./message-queue.js";
import {
  classifyDisconnect,
  getDisconnectDiagnostics,
  SendFailure,
  type DisconnectAction,
} from "./retry.js";
import {
  CustomerSupportBot,
  extractSupportMessageText,
  type SupportInteractiveMessage,
} from "./support-bot.js";
import { SqlSupportConversationStore } from "./conversation-store.js";
import { WhatsAppSelfServiceClient } from "./self-service-client.js";
import {
  recordOperationalEvent,
  type OperationalEventDetails,
  type OperationalEventType,
} from "./operational-events.js";

type SocketFactory = typeof makeWASocket;

export type WhatsAppQrResult =
  | { status: "ready"; dataUrl: string; expiresAt: string }
  | { status: "pending"; dataUrl: null; expiresAt: null };

export class ConnectionManager implements MessageSender {
  private socket: WASocket | null = null;
  private lock: ConnectionLock | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lockPollTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private starting = false;
  private desiredConnected = false;
  private generation = 0;
  private lastReportedStatus: ConnectionStatus | null = null;
  private readonly supportBot: CustomerSupportBot;

  constructor(
    private readonly config: ServiceConfig,
    private readonly pool: pg.Pool,
    private readonly envelope: EncryptedEnvelope,
    private readonly logger: ServiceLogger,
    private readonly authState: ManagedAuthState,
    private readonly socketFactory: SocketFactory = makeWASocket
  ) {
    this.supportBot = new CustomerSupportBot(
      new SqlInboundMessageStore(pool, config.accountId, logger),
      this,
      {
        conversations: new SqlSupportConversationStore(
          pool,
          config.accountId,
          config.encryptionKey,
          envelope
        ),
        ...(config.backendBaseUrl
          ? { selfService: new WhatsAppSelfServiceClient(config) }
          : {}),
        onServiceError: (code, status) => {
          logger.error(
            { code, status },
            "WhatsApp self-service backend request failed."
          );
        },
        onInteractiveError: (error) => {
          logger.warn(
            getDisconnectDiagnostics(error),
            "WhatsApp interactive support menu failed; sending text fallback."
          );
        },
      }
    );
  }

  canSend(): boolean {
    return this.socket?.status === "open";
  }

  async initialize(): Promise<void> {
    await ensureConnectionState(this.pool, this.config.accountId);
    const state = await getConnectionState(this.pool, this.config.accountId, this.envelope);
    this.lastReportedStatus = state.status;
    this.desiredConnected = state.desiredState === "connected";
    if (this.desiredConnected) {
      const hasLinkedSession = Boolean(this.authState.creds.me?.id);
      this.logger.info(
        { hasLinkedSession },
        hasLinkedSession
          ? "🔄 Restoring the linked WhatsApp session."
          : "📲 WhatsApp needs QR pairing; waiting for a code to scan."
      );
      await this.ensureSocket();
    } else {
      await this.setOperationalStatus("disconnected");
    }
  }

  async getStatus() {
    return getConnectionState(this.pool, this.config.accountId, this.envelope);
  }

  async getQr(): Promise<WhatsAppQrResult> {
    const qr = await getQr(this.pool, this.config.accountId, this.envelope);
    return qr
      ? { status: "ready", ...qr }
      : { status: "pending", dataUrl: null, expiresAt: null };
  }

  async start(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "connected");
    this.desiredConnected = true;
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.start",
    });
    if (this.socket?.status === "open") return this.getStatus();
    await this.setOperationalStatus("connecting");
    this.launchConnection();
    return this.getStatus();
  }

  async stop(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "disconnected");
    this.desiredConnected = false;
    await clearQr(this.pool, this.config.accountId);
    await this.teardownSocket();
    await this.setOperationalStatus("disconnected");
    await recordAudit(this.pool, this.envelope, {
      actorUserId,
      action: "connection.disconnect",
    });
    return this.getStatus();
  }

  async logout(actorUserId?: string | null) {
    await setDesiredState(this.pool, this.config.accountId, "disconnected");
    this.desiredConnected = false;
    await clearQr(this.pool, this.config.accountId);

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
    await this.setOperationalStatus("logged_out");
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
    await this.setOperationalStatus("connecting");
    this.launchConnection();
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

  async sendInteractive(
    jid: string,
    content: SupportInteractiveMessage
  ): Promise<{ messageId?: string | null }> {
    const socket = this.socket;
    if (!socket || socket.status !== "open") {
      throw new SendFailure("WA_NOT_CONNECTED", "WhatsApp bado haijaunganishwa.", true);
    }
    const message = await socket.sendMessage(jid, content);
    return { messageId: message?.key?.id ?? null };
  }

  private launchConnection(): void {
    void this.ensureSocket().catch((error) => {
      this.logger.error({ err: error }, "WhatsApp connection could not be started.");
      if (!this.desiredConnected) return;
      void this.setOperationalStatus("error", { errorCode: "CONNECTION_FAILED" }).catch(
        (statusError) => {
          this.logger.error(
            { err: statusError },
            "WhatsApp connection failure could not be recorded."
          );
        }
      );
    });
  }

  private async ensureSocket(): Promise<void> {
    if (this.socket) {
      if (this.socket.status === "closed") {
        try {
          await this.socket.connect();
        } catch (error) {
          await this.handleConnectFailure(this.generation, error);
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
        await this.setOperationalStatus("waiting_for_lock");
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
    await this.setOperationalStatus("connecting");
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
        this.logger.error({ err: error }, "❌ Could not save WhatsApp connection credentials.");
      });
    });

    socket.ev.on("connection.update", (update) => {
      if (generation !== this.generation) return;
      void this.handleConnectionUpdate(generation, update).catch((error) => {
        this.logger.error({ err: error }, "❌ Could not update WhatsApp connection status.");
      });
    });

    socket.ev.on("messages.upsert", ({ messages, type }) => {
      if (generation !== this.generation || type !== "notify") return;
      for (const message of messages) {
        const remoteJid = message.key.remoteJid;
        const id = message.key.id;
        if (!remoteJid || !id) continue;
        void this.supportBot.handle({
          id,
          remoteJid,
          fromMe: message.key.fromMe ?? false,
          text: extractSupportMessageText(message.message),
        }).then((result) => {
          if (result === "replied") {
            this.logger.info("Msaidizi wa huduma amejibu ujumbe wa mteja.");
          }
        }).catch((error) => {
          const diagnostics = getDisconnectDiagnostics(error);
          this.logger.warn(
            diagnostics,
            "Msaidizi wa huduma ameshindwa kutuma jibu."
          );
        });
      }
    });

    try {
      await socket.connect();
    } catch (error) {
      await this.handleConnectFailure(generation, error);
    }
  }

  private async handleConnectFailure(generation: number, error: unknown): Promise<void> {
    if (generation !== this.generation) return;
    const diagnostics = getDisconnectDiagnostics(error);
    const code = diagnostics.statusCode;
    this.logger.warn(diagnostics, "WhatsApp connection attempt failed.");
    const decision = classifyDisconnect({
      statusCode: code ?? undefined,
      attempt: 1,
      desiredConnected: this.desiredConnected,
      hasLock: this.lock !== null,
      baseDelayMs: this.config.reconnectBaseDelayMs,
      maxDelayMs: this.config.reconnectMaxDelayMs,
      maxAttempts: this.config.maxReconnectAttempts,
    });
    this.logDisconnectDecision(decision, code);
    await this.applyDecision(decision, code, 1);
    if (decision.action === "reconnect" || decision.action === "restart") {
      this.scheduleSocketRestart(
        decision.delayMs || this.config.reconnectBaseDelayMs,
        generation
      );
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

    void this.applyDecision(decision, context.statusCode ?? null, context.attempt)
      .catch(() => this.logger.warn("Hali ya muunganisho haikuweza kusasishwa."));

    if (
      decision.action === "restart" &&
      decision.delayMs > 0 &&
      context.attempt >= this.config.maxReconnectAttempts
    ) {
      this.scheduleSocketRestart(decision.delayMs, generation);
      return false;
    }

    return decision.delayMs ?? false;
  }

  private scheduleSocketRestart(delayMs: number, generation: number): void {
    if (this.reconnectTimer || !this.desiredConnected) return;
    this.logger.warn(
      { delayMs },
      "WhatsApp itaunganisha upya baada ya kuanzisha socket upya."
    );
    void this.recordEvent("connection_restart");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (generation !== this.generation || !this.desiredConnected) return;
      void (async () => {
        await this.teardownSocket();
        if (this.desiredConnected) await this.ensureSocket();
      })().catch(() => {
        this.logger.warn("Socket ya WhatsApp haikuweza kuanzishwa upya.");
        if (this.desiredConnected) {
          this.scheduleSocketRestart(
            this.config.reconnectMaxDelayMs,
            this.generation
          );
        }
      });
    }, delayMs);
    this.reconnectTimer.unref();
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
      const expiresAt = new Date(Date.now() + this.config.qrTtlMs);
      await saveQr(
        this.pool,
        this.config.accountId,
        this.envelope,
        dataUrl,
        expiresAt
      );
      await this.setOperationalStatus("connecting");
      this.logger.info(
        { expiresAt: expiresAt.toISOString() },
        "📲 WhatsApp QR code is ready to scan from the admin dashboard."
      );
      return;
    }

    if (update.connection === "connecting") {
      await this.setOperationalStatus("connecting");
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
      await this.recordStatusTransition("connected");
      await this.authState.saveCreds();
      this.logger.info({ hasJid: Boolean(jid) }, "✅ WhatsApp is connected.");
      return;
    }

    if (update.connection === "close") {
      const diagnostics = getDisconnectDiagnostics(update.lastDisconnect?.error);
      const statusCode = diagnostics.statusCode;
      this.logger.warn(
        diagnostics,
        "WhatsApp connection closed while validating the session."
      );
      await clearQr(this.pool, this.config.accountId);
      await this.setOperationalStatus("reconnecting", {
        errorCode: statusCode === null ? null : String(statusCode),
        lastDisconnectedAt: true,
      });
      const decision = classifyDisconnect({
        statusCode: statusCode ?? undefined,
        attempt: 1,
        desiredConnected: this.desiredConnected,
        hasLock: this.lock !== null,
        baseDelayMs: this.config.reconnectBaseDelayMs,
        maxDelayMs: this.config.reconnectMaxDelayMs,
        maxAttempts: this.config.maxReconnectAttempts,
      });
      this.logDisconnectDecision(decision, statusCode);
      await this.applyDecision(decision, statusCode, 1);
    }
  }

  private logDisconnectDecision(
    decision: DisconnectAction,
    statusCode: number | null
  ): void {
    const context = { statusCode, action: decision.action };
    if (decision.status === "logged_out") {
      this.logger.warn(
        context,
        "🔐 WhatsApp session ended. Scan a new QR code from the admin dashboard."
      );
    } else if (decision.status === "error") {
      this.logger.error(
        context,
        "🚫 WhatsApp login was rejected. Check account authorization and scan a fresh QR if needed."
      );
    } else if (decision.action === "replace") {
      this.logger.warn(
        context,
        "⚠️ WhatsApp session was replaced on another device; reconnect from the admin dashboard."
      );
    } else if (decision.action === "wait") {
      this.logger.warn(
        context,
        "🔒 Another service instance holds the WhatsApp connection; waiting for its lock."
      );
    } else if (decision.status === "disconnected") {
      this.logger.info(context, "🔌 WhatsApp was disconnected; connection intent is stopped.");
    } else {
      this.logger.warn(context, "🔄 WhatsApp disconnected; retrying automatically.");
    }
  }

  private async applyDecision(
    decision: DisconnectAction,
    statusCode: number | null,
    retryCount?: number
  ): Promise<void> {
    await this.setOperationalStatus(decision.status, {
      errorCode: statusCode === null ? null : String(statusCode),
      retryCount,
      lastDisconnectedAt: true,
    });

    if (decision.action === "wait") {
      await this.teardownSocket();
      this.ensureLockPolling();
      return;
    }

    if (decision.action === "stop" || decision.action === "replace") {
      this.desiredConnected = false;
      await setDesiredState(this.pool, this.config.accountId, "disconnected");
      await clearQr(this.pool, this.config.accountId);
      await this.teardownSocket();
    }
  }

  private async teardownSocket(): Promise<void> {
    this.generation += 1;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.stopHeartbeat();
    this.stopLockPolling();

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
        if (!alive && this.lock === lock) {
          this.logger.warn("WhatsApp connection lock was lost");
          void this.teardownSocket().then(async () => {
            if (!this.desiredConnected) return;
            await this.setOperationalStatus("waiting_for_lock");
            this.ensureLockPolling();
          }).catch(() => {
            this.logger.error("WhatsApp haikuweza kusubiri lock ya muunganisho.");
          });
        }
      }).catch(() => {
        this.logger.error("WhatsApp haikuweza kukagua lock ya muunganisho.");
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

  private phoneFromJid(jid: string): string | null {
    const local = jid.split("@")[0]?.split(":")[0] ?? "";
    if (/^255[67]\d{8}$/.test(local)) return `+${local}`;
    return null;
  }

  private async setOperationalStatus(
    status: ConnectionStatus,
    patch: {
      errorCode?: string | null;
      retryCount?: number;
      lastDisconnectedAt?: boolean;
    } = {}
  ): Promise<void> {
    await setConnectionStatus(this.pool, this.config.accountId, status, patch);
    await this.recordStatusTransition(status, patch.errorCode);
  }

  private async recordStatusTransition(
    status: ConnectionStatus,
    errorCode?: string | null
  ): Promise<void> {
    if (this.lastReportedStatus === status) return;
    this.lastReportedStatus = status;
    await this.recordEvent("connection_transition", {
      status,
      errorCode: errorCode ?? null,
    });
  }

  private async recordEvent(
    eventType: OperationalEventType,
    details: OperationalEventDetails = {}
  ): Promise<void> {
    try {
      await recordOperationalEvent(
        this.pool,
        this.config.accountId,
        eventType,
        details
      );
    } catch (error) {
      this.logger.error(
        { err: error, eventType },
        "WhatsApp operational event could not be recorded."
      );
    }
  }
}
