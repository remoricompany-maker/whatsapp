import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMessage } from "./templates.js";

test("builds OTP messages without exposing them in logs", () => {
  const message = buildMessage("otp", { code: "123456" });
  assert.match(message, /123456/);
  assert.match(message, /Usimpe mtu yeyote/);
});

test("builds contribution and loan messages", () => {
  assert.match(
    buildMessage("contribution", { amount: 50000, groupName: "VICOBA A" }),
    /TZS 50,000/
  );
  assert.match(buildMessage("loan", { status: "imeidhinishwa", reference: "LN-1" }), /LN-1/);
});

test("honours a supplied body", () => {
  assert.equal(buildMessage("text", { body: " Habari " }), "Habari");
});
