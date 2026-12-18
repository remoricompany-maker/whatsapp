import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyDisconnect,
  exponentialBackoff,
  getDisconnectDiagnostics,
  isRetryableSendError,
  sendErrorCode,
  SendFailure,
} from "./retry.js";

test("extracts safe nested WhatsApp connection diagnostics without error messages", () => {
  const error = Object.assign(new Error("sensitive protocol detail"), {
    code: "ECONNRESET",
    cause: Object.assign(new Error("nested"), {
      output: { statusCode: 503 },
    }),
  });
  assert.deepEqual(getDisconnectDiagnostics(error), {
    statusCode: 503,
    transportCode: "ECONNRESET",
    errorName: "Error",
  });
});

const base = {
  attempt: 1,
  desiredConnected: true,
  hasLock: true,
  baseDelayMs: 1000,
  maxDelayMs: 10_000,
};

test("classifies WhatsApp disconnect codes", () => {
  assert.deepEqual(classifyDisconnect({ ...base, statusCode: 401 }), {
    action: "stop",
    status: "logged_out",
    delayMs: null,
  });
  assert.deepEqual(classifyDisconnect({ ...base, statusCode: 440 }), {
    action: "replace",
    status: "disconnected",
    delayMs: null,
  });
  assert.equal(classifyDisconnect({ ...base, statusCode: 515 }).action, "restart");
  assert.equal(classifyDisconnect({ ...base, statusCode: 403 }).action, "stop");
  assert.equal(classifyDisconnect({ ...base, statusCode: 408 }).action, "reconnect");
});

test("stops when disconnected and waits when the connection lock is lost", () => {
  assert.equal(
    classifyDisconnect({ ...base, statusCode: 408, desiredConnected: false }).action,
    "stop"
  );
  assert.deepEqual(classifyDisconnect({ ...base, statusCode: 408, hasLock: false }), {
    action: "wait",
    status: "waiting_for_lock",
    delayMs: null,
  });
});

test("restarts the socket after the retry limit without clearing connection intent", () => {
  assert.deepEqual(
    classifyDisconnect({
      ...base,
      statusCode: 408,
      attempt: 12,
      maxAttempts: 12,
    }),
    { action: "restart", status: "reconnecting", delayMs: 10_000 }
  );
});

test("does not retry a logged-out session even after the retry limit", () => {
  assert.deepEqual(
    classifyDisconnect({
      ...base,
      statusCode: 401,
      attempt: 12,
      maxAttempts: 12,
    }),
    { action: "stop", status: "logged_out", delayMs: null }
  );
});

test("permanent session failures are handled even while waiting for the lock", () => {
  assert.deepEqual(
    classifyDisconnect({
      ...base,
      statusCode: 401,
      hasLock: false,
    }),
    { action: "stop", status: "logged_out", delayMs: null }
  );
});

test("uses capped exponential backoff", () => {
  assert.equal(exponentialBackoff(1, 1000, 5000), 1000);
  assert.equal(exponentialBackoff(2, 1000, 5000), 2000);
  assert.equal(exponentialBackoff(10, 1000, 5000), 5000);
});

test("classifies send failures", () => {
  assert.equal(isRetryableSendError(new SendFailure("INVALID_PHONE", "bad", false)), false);
  assert.equal(isRetryableSendError({ output: { statusCode: 401 } }), false);
  assert.equal(isRetryableSendError({ code: "ECONNRESET" }), true);
  assert.equal(sendErrorCode({ output: { statusCode: 503 } }), "HTTP_503");
});
