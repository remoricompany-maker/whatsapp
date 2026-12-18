import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { EncryptedEnvelope } from "./crypto.js";

test("encrypts and decrypts values", () => {
  const envelope = new EncryptedEnvelope(randomBytes(32));
  const encrypted = envelope.encrypt(" Habari za VICOBA ");
  assert.notEqual(encrypted, " Habari za VICOBA ");
  assert.equal(envelope.decrypt(encrypted), " Habari za VICOBA ");
});

test("encrypts JSON and rejects tampered envelopes", () => {
  const envelope = new EncryptedEnvelope(randomBytes(32));
  const value = { code: "123456", nested: { ok: true } };
  const encrypted = envelope.encryptJson(value);
  assert.deepEqual(envelope.decryptJson(encrypted), value);

  const parts = encrypted.split(".");
  parts[3] = `${parts[3]}AA`;
  assert.throws(() => envelope.decrypt(parts.join(".")));
});
