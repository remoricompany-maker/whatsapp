import { randomUUID } from "node:crypto";
import type pg from "pg";

export type OperationalEventType =
  | "connection_transition"
  | "connection_restart"
  | "inbound_duplicate"
  | "inbound_processing_failure"
  | "inbound_reply_accepted";

export type OperationalEventDetails = {
  status?: string;
  statusCode?: number | null;
  errorCode?: string | null;
};

const connectionStatuses = new Set([
  "disconnected",
  "connecting",
  "connected",
  "reconnecting",
  "logged_out",
  "error",
  "waiting_for_lock",
]);

export async function recordOperationalEvent(
  pool: pg.Pool,
  accountId: string,
  eventType: OperationalEventType,
  details: OperationalEventDetails = {}
): Promise<void> {
  const status = details.status && connectionStatuses.has(details.status)
    ? details.status
    : null;
  const statusCode = Number.isInteger(details.statusCode)
    ? details.statusCode
    : null;
  const errorCode = details.errorCode && /^[A-Za-z0-9_-]{1,80}$/.test(details.errorCode)
    ? details.errorCode
    : null;
  await pool.query(
    `INSERT INTO wa_operational_events
       (id, account_id, event_type, status, status_code, error_code)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), accountId, eventType, status, statusCode, errorCode]
  );
}
