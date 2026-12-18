export class ServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export function publicErrorMessage(error: unknown): string {
  if (error instanceof ServiceError) return error.message;
  return "Huduma ya WhatsApp haipatikani kwa sasa.";
}

export function errorCode(error: unknown): string {
  if (error instanceof ServiceError) return error.code;
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code: unknown }).code).slice(0, 80);
  }
  return "INTERNAL_ERROR";
}
