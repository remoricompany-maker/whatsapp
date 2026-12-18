import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { recordAudit } from "./audit.js";
import type { ConnectionManager } from "./connection-manager.js";
import type { ServiceConfig } from "./config.js";
import type { EncryptedEnvelope } from "./crypto.js";
import type pg from "pg";
import { ServiceError, publicErrorMessage } from "./errors.js";
import type { ServiceLogger } from "./logger.js";
import type { MessageQueue } from "./message-queue.js";
import { MESSAGE_KINDS } from "./templates.js";
import { getWhatsAppMonitoringSummary } from "./monitoring.js";

const messageSchema = z.object({
  phone: z.string().min(6).max(30),
  kind: z.enum(MESSAGE_KINDS),
  idempotencyKey: z.string().min(8).max(200),
  fields: z
    .object({
      body: z.string().max(2000).optional(),
      code: z.string().max(20).optional(),
      amount: z.union([z.number().finite(), z.string().max(40)]).optional(),
      currency: z.string().max(10).optional(),
      reference: z.string().max(120).optional(),
      groupName: z.string().max(160).optional(),
      title: z.string().max(160).optional(),
      status: z.string().max(120).optional(),
      purpose: z.enum(["verify_phone", "reset_password"]).optional(),
    })
    .default({}),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const historySchema = z.object({
  phone: z.string().max(30).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

function asyncRoute(
  handler: (request: Request, response: Response) => Promise<unknown>
) {
  return (request: Request, response: Response, next: NextFunction) => {
    void handler(request, response).catch(next);
  };
}

function requireServiceToken(config: ServiceConfig) {
  return (request: Request, response: Response, next: NextFunction) => {
    const provided = request.header("x-service-token") ?? "";
    const expected = config.serviceToken;
    const suppliedBuffer = Buffer.from(provided, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    const valid =
      suppliedBuffer.length === expectedBuffer.length &&
      timingSafeEqual(suppliedBuffer, expectedBuffer);
    if (!valid) {
      return response.status(401).json({
        error: { code: "SERVICE_UNAUTHORIZED", message: "Ombi halijaidhinishwa." },
      });
    }
    return next();
  };
}

export function createApp(input: {
  config: ServiceConfig;
  pool: pg.Pool;
  envelope: EncryptedEnvelope;
  manager: ConnectionManager;
  queue: MessageQueue;
  logger: ServiceLogger;
}) {
  const app = express();
  const { config, pool, envelope, manager, queue } = input;

  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(
    express.json({
      limit: "64kb",
      verify: (_request, _response, body) => {
        if (Buffer.byteLength(body, "utf8") > 64 * 1024) {
          throw new ServiceError(413, "PAYLOAD_TOO_LARGE", "Ombi ni kubwa sana.");
        }
      },
    })
  );

  app.get("/health", (_request, response) => {
    response.json({
      status: "ok",
      service: "vicoba-whatsapp-service",
      connected: manager.canSend(),
      timestamp: new Date().toISOString(),
    });
  });

  const apiLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {
      error: { code: "RATE_LIMITED", message: "Ombi nyingi sana. Jaribu tena baadae." },
    },
  });

  const internal = express.Router();
  internal.use(requireServiceToken(config), apiLimiter);

  internal.get("/health", asyncRoute(async (_request, response) => {
    await pool.query("SELECT 1");
    response.json({
      data: {
        status: "ok",
        connection: await manager.getStatus(),
        queueEnabled: true,
      },
    });
  }));

  internal.get(
    "/monitoring",
    asyncRoute(async (_request, response) => {
      response.json({
        data: await getWhatsAppMonitoringSummary(pool, config.accountId, envelope),
      });
    })
  );

  internal.get(
    "/connection/status",
    asyncRoute(async (_request, response) => {
      response.json({ data: await manager.getStatus() });
    })
  );

  internal.post(
    "/connection/start",
    asyncRoute(async (request, response) => {
      const state = await manager.start(request.header("x-admin-user-id"));
      response.json({ data: state });
    })
  );

  internal.get(
    "/connection/qr",
    asyncRoute(async (_request, response) => {
      response.json({ data: await manager.getQr() });
    })
  );

  internal.post(
    "/connection/disconnect",
    asyncRoute(async (request, response) => {
      const state = await manager.stop(request.header("x-admin-user-id"));
      response.json({ data: state });
    })
  );

  internal.post(
    "/connection/logout",
    asyncRoute(async (request, response) => {
      const state = await manager.logout(request.header("x-admin-user-id"));
      response.json({ data: state });
    })
  );

  internal.post(
    "/connection/reconnect",
    asyncRoute(async (request, response) => {
      const state = await manager.reconnect(request.header("x-admin-user-id"));
      response.json({ data: state });
    })
  );

  internal.post(
    "/messages",
    asyncRoute(async (request, response) => {
      const parsed = messageSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new ServiceError(400, "VALIDATION_ERROR", "Taarifa za ujumbe si sahihi.");
      }

      const result = await queue.enqueue(parsed.data);
      await recordAudit(pool, envelope, {
        actorUserId: request.header("x-admin-user-id"),
        action: "message.enqueue",
        resourceId: result.id,
        details: {
          kind: parsed.data.kind,
          idempotencyKey: parsed.data.idempotencyKey,
          duplicate: result.duplicate,
        },
      });
      response.status(result.duplicate ? 200 : 202).json({ data: result });
    })
  );

  internal.get(
    "/messages",
    asyncRoute(async (request, response) => {
      const parsed = historySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new ServiceError(400, "VALIDATION_ERROR", "Ombi la kumbukumbu si sahihi.");
      }
      response.json({ data: await queue.history(parsed.data.phone ?? null, parsed.data.limit) });
    })
  );

  app.use("/internal/v1", internal);

  app.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Huduma haipatikani." } });
  });

  const errorHandler = (
    error: unknown,
    _request: Request,
    response: Response,
    _next: NextFunction
  ) => {
    if (response.headersSent) return;
    if (error instanceof z.ZodError) {
      response.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Taarifa zilizotumwa si sahihi." },
      });
      return;
    }
    const status = error instanceof ServiceError ? error.status : 500;
    const code = error instanceof ServiceError ? error.code : "INTERNAL_ERROR";
    if (status >= 500) {
      input.logger.error({ err: error }, "WhatsApp service request failed");
    }
    response.status(status).json({ error: { code, message: publicErrorMessage(error) } });
  };
  app.use(errorHandler);

  return app;
}
