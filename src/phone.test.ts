import assert from "node:assert/strict";
import { test } from "node:test";
import { maskPhone, normalizeTanzanianPhone, toWhatsAppJid } from "./phone.js";

test("normalizes Tanzanian phone numbers to E.164", () => {
  assert.equal(normalizeTanzanianPhone("0712345678"), "+255712345678");
  assert.equal(normalizeTanzanianPhone("+255 712 345 678"), "+255712345678");
  assert.equal(normalizeTanzanianPhone("255712345678"), "+255712345678");
  assert.equal(normalizeTanzanianPhone("712345678"), "+255712345678");
});

test("rejects invalid numbers", () => {
  assert.equal(normalizeTanzanianPhone("123"), null);
  assert.equal(normalizeTanzanianPhone("+254712345678"), null);
  assert.equal(normalizeTanzanianPhone("0812345678"), null);
});

test("builds WhatsApp JIDs and masks numbers", () => {
  assert.equal(toWhatsAppJid("+255712345678"), "255712345678@s.whatsapp.net");
  assert.equal(maskPhone("+255712345678"), "+2557••••678");
  assert.throws(() => toWhatsAppJid("0712345678"));
});
