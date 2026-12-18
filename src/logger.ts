import pino from "pino";
import type { ServiceConfig } from "./config.js";

export function createLogger(config: ServiceConfig) {
  return pino({
    level: config.logLevel,
    base: { service: "vicoba-whatsapp-service", instanceId: config.instanceId },
    redact: {
      paths: [
        "qr",
        "qrDataUrl",
        "pairingCode",
        "creds",
        "keys",
        "body",
        "message",
        "code",
        "token",
        "serviceToken",
        "authorization",
        "x-service-token",
        "*.qr",
        "*.qrDataUrl",
        "*.pairingCode",
        "*.creds",
        "*.keys",
        "*.body",
        "*.code",
        "*.token",
        "*.authorization",
        "*.x-service-token",
      ],
      censor: "[REDACTED]",
    },
  });
}

export type ServiceLogger = ReturnType<typeof createLogger>;
