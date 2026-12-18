import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMessage } from "./templates.js";

test("builds a welcoming and secure phone verification template", () => {
  const message = buildMessage("otp", {
    code: "123456",
    purpose: "verify_phone",
    body: "This override should not replace the verification template.",
  });
  assert.match(message, /Karibu VICOBA Kidigitali/);
  assert.match(message, /\*123456\*/);
  assert.match(message, /dakika 10/);
  assert.match(message, /Usishiriki msimbo/);
  assert.doesNotMatch(message, /override/);
});

test("builds a distinct password reset template that warns about unsolicited requests", () => {
  const message = buildMessage("otp", {
    code: "654321",
    purpose: "reset_password",
  });
  assert.match(message, /Ombi la kubadilisha nenosiri/);
  assert.match(message, /\*654321\*/);
  assert.match(message, /Ikiwa hukuomba/);
  assert.match(message, /Usimpe mtu yeyote msimbo/);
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
