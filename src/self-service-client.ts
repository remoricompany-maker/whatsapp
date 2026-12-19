import type { ServiceConfig } from "./config.js";

export type SupportGroup = {
  id: string;
  name: string;
  status: string;
  role: string;
  membership_status: string;
};

export type MemberIdentity = {
  registered: false;
} | {
  registered: true;
  accountStatus: string;
  fullName?: string | null;
  hasAccessPin: boolean;
};

export type WhatsAppGrant = {
  accessToken: string;
  expiresAt: string;
  sessionSeconds: number;
};

export type MemberDataAction =
  | "profile"
  | "account"
  | "groups"
  | "shares"
  | "contributions"
  | "savings"
  | "loans"
  | "repayments"
  | "pending_repayments"
  | "loan_balance"
  | "financial_history"
  | "notifications"
  | "group_overview"
  | "group_members"
  | "group_roles"
  | "group_activity"
  | "group_contributions"
  | "group_shares"
  | "group_loans"
  | "group_repayments"
  | "group_ledger";

export type MemberDataOptions = {
  page?: number;
  from?: string;
  to?: string;
  notificationFilter?: "all" | "read" | "unread";
};

export type SupportReportInput = {
  phone: string;
  category: "Muonekano" | "Kufanya kazi" | "Taarifa" | "Nyingine";
  description: string;
  consentToSubmit: true;
};

export type SupportReportResult = {
  reportId: string;
  status: "received";
};

export class SelfServiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(`VICOBA self-service request failed: ${code} (${status}).`);
    this.name = "SelfServiceError";
  }
}

export interface WhatsAppSelfServiceApi {
  identify(phone: string): Promise<MemberIdentity>;
  verifyPin(phone: string, pin: string): Promise<WhatsAppGrant>;
  memberData<T>(
    accessToken: string,
    action: MemberDataAction,
    groupId?: string,
    options?: MemberDataOptions
  ): Promise<T>;
  submitSupportReport(input: SupportReportInput): Promise<SupportReportResult>;
}

export class WhatsAppSelfServiceClient implements WhatsAppSelfServiceApi {
  private readonly baseUrl: string;

  constructor(config: Pick<ServiceConfig, "backendBaseUrl" | "serviceToken">) {
    if (!config.backendBaseUrl) {
      throw new Error("VICOBA_BACKEND_URL is not configured.");
    }
    this.baseUrl = config.backendBaseUrl;
    this.serviceToken = config.serviceToken;
  }

  private readonly serviceToken: string;

  identify(phone: string): Promise<MemberIdentity> {
    return this.request("/api/v1/internal/whatsapp/identify", { phone });
  }

  verifyPin(phone: string, pin: string): Promise<WhatsAppGrant> {
    return this.request("/api/v1/internal/whatsapp/verify-pin", { phone, pin });
  }

  memberData<T>(
    accessToken: string,
    action: MemberDataAction,
    groupId?: string,
    options: MemberDataOptions = {}
  ): Promise<T> {
    return this.request("/api/v1/internal/whatsapp/member-data", {
      accessToken,
      action,
      ...(groupId ? { groupId } : {}),
      ...options,
    });
  }

  submitSupportReport(input: SupportReportInput): Promise<SupportReportResult> {
    return this.request("/api/v1/internal/whatsapp/support-reports", input);
  }

  private async request<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-WhatsApp-Service-Token": this.serviceToken,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SelfServiceError("BACKEND_UNAVAILABLE", 0);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new SelfServiceError("INVALID_BACKEND_RESPONSE", response.status);
    }
    if (!response.ok) {
      const error = payload && typeof payload === "object" && "error" in payload
        ? payload.error
        : null;
      const code = error && typeof error === "object" && "code" in error &&
        typeof error.code === "string"
        ? error.code
        : "BACKEND_REQUEST_FAILED";
      throw new SelfServiceError(code, response.status);
    }
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new SelfServiceError("INVALID_BACKEND_RESPONSE", response.status);
    }
    return payload.data as T;
  }
}
