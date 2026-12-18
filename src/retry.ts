export class SendFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = "SendFailure";
  }
}

export type DisconnectAction =
  | { action: "restart"; status: "reconnecting"; delayMs: number }
  | { action: "reconnect"; status: "reconnecting"; delayMs: number }
  | { action: "wait"; status: "waiting_for_lock"; delayMs: null }
  | { action: "stop"; status: "logged_out" | "error" | "disconnected"; delayMs: null }
  | { action: "replace"; status: "disconnected"; delayMs: null };

export function exponentialBackoff(
  attempt: number,
  baseMs: number,
  maxMs: number
): number {
  const exponent = Math.max(0, attempt - 1);
  const cappedExponent = Math.min(exponent, 20);
  return Math.min(maxMs, baseMs * 2 ** cappedExponent);
}

export function classifyDisconnect(input: {
  statusCode?: number;
  attempt: number;
  desiredConnected: boolean;
  hasLock: boolean;
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts?: number;
}): DisconnectAction {
  if (!input.desiredConnected) {
    return { action: "stop", status: "disconnected", delayMs: null };
  }

  switch (input.statusCode) {
    case 401:
      return { action: "stop", status: "logged_out", delayMs: null };
    case 440:
      return { action: "replace", status: "disconnected", delayMs: null };
    case 403:
    case 411:
      return { action: "stop", status: "error", delayMs: null };
  }
  if (!input.hasLock) {
    return { action: "wait", status: "waiting_for_lock", delayMs: null };
  }
  if (input.statusCode === 515) {
    return { action: "restart", status: "reconnecting", delayMs: 0 };
  }
  if (input.maxAttempts && input.attempt >= input.maxAttempts) {
    return {
      action: "restart",
      status: "reconnecting",
      delayMs: input.maxDelayMs,
    };
  }
  return {
    action: "reconnect",
    status: "reconnecting",
    delayMs: exponentialBackoff(input.attempt, input.baseDelayMs, input.maxDelayMs),
  };
}

export function isRetryableSendError(error: unknown): boolean {
  if (error instanceof SendFailure) return error.retryable;
  if (!error || typeof error !== "object") return true;

  const statusCode = Number((error as { output?: { statusCode?: number } }).output?.statusCode);
  if (statusCode === 401 || statusCode === 403 || statusCode === 411 || statusCode === 440) {
    return false;
  }

  const code = String((error as { code?: unknown }).code ?? "");
  if (["ENOENT", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED"].includes(code)) {
    return true;
  }
  if (code === "WA_NOT_CONNECTED" || code === "WA_LOGGED_OUT") return true;
  return true;
}

export function sendErrorCode(error: unknown): string {
  if (error instanceof SendFailure) return error.code;
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length <= 80) return code;
    const statusCode = (error as { output?: { statusCode?: number } }).output?.statusCode;
    if (typeof statusCode === "number") return `HTTP_${statusCode}`;
  }
  return "SEND_FAILED";
}
