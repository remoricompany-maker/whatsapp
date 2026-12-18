import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { ServiceConfig } from "./config.js";

export class EncryptedEnvelope {
  constructor(private readonly key: Buffer) {}

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [
      "v1",
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(".");
  }

  decrypt(envelope: string): string {
    const [version, ivValue, tagValue, ciphertextValue, ...extra] = envelope.split(".");
    if (
      version !== "v1" ||
      !ivValue ||
      !tagValue ||
      ciphertextValue === undefined ||
      extra.length > 0
    ) {
      throw new Error("Unsupported encrypted envelope format.");
    }
    const iv = Buffer.from(ivValue, "base64url");
    const tag = Buffer.from(tagValue, "base64url");
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error("Invalid encrypted envelope.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextValue, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }

  encryptJson(value: unknown): string {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson<T>(envelope: string): T {
    return JSON.parse(this.decrypt(envelope)) as T;
  }
}

export function createEnvelope(config: ServiceConfig): EncryptedEnvelope {
  return new EncryptedEnvelope(config.encryptionKey);
}
