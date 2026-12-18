import type pg from "pg";
import type { EncryptedEnvelope } from "./crypto.js";

export type DesiredState = "connected" | "disconnected";
export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "logged_out"
  | "error"
  | "waiting_for_lock";

export type PublicConnectionState = {
  accountId: string;
  desiredState: DesiredState;
  status: ConnectionStatus;
  connectedPhone: string | null;
  connectedJid: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  qrExpiresAt: string | null;
  retryCount: number;
  lastErrorCode: string | null;
  hasCredentials: boolean;
  lockOwner: string | null;
};

type ConnectionRow = {
  desired_state: string;
  status: string;
  connected_jid: string | null;
  connected_phone_encrypted: string | null;
  qr_expires_at: Date | null;
  last_connected_at: Date | null;
  last_disconnected_at: Date | null;
  last_error_code: string | null;
  retry_count: number;
};

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export async function ensureConnectionState(
  pool: pg.Pool,
  accountId: string
): Promise<void> {
  await pool.query(
    `INSERT INTO wa_connection_state (account_id) VALUES ($1)
     ON CONFLICT (account_id) DO NOTHING`,
    [accountId]
  );
}

export async function getConnectionState(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope
): Promise<PublicConnectionState> {
  await ensureConnectionState(pool, accountId);
  const result = await pool.query<ConnectionRow>(
    `SELECT desired_state, status, connected_jid, connected_phone_encrypted,
            qr_expires_at, last_connected_at, last_disconnected_at,
            last_error_code, retry_count
       FROM wa_connection_state
      WHERE account_id = $1`,
    [accountId]
  );
  const row = result.rows[0]!;
  const credentials = await pool.query(
    "SELECT 1 FROM wa_auth_states WHERE account_id = $1",
    [accountId]
  );
  const lock = await pool.query<{ owner_id: string }>(
    `SELECT owner_id FROM wa_connection_lock
      WHERE account_id = $1 AND expires_at > now()`,
    [accountId]
  );

  const phoneEncrypted = row.connected_phone_encrypted;
  const qrExpired = row.qr_expires_at ? row.qr_expires_at.getTime() <= Date.now() : false;
  if (qrExpired) await clearQr(pool, accountId);

  return {
    accountId,
    desiredState: row.desired_state === "connected" ? "connected" : "disconnected",
    status: row.status as ConnectionStatus,
    connectedPhone: phoneEncrypted ? envelope.decrypt(phoneEncrypted) : null,
    connectedJid: row.connected_jid,
    lastConnectedAt: iso(row.last_connected_at),
    lastDisconnectedAt: iso(row.last_disconnected_at),
    qrExpiresAt: qrExpired ? null : iso(row.qr_expires_at),
    retryCount: row.retry_count,
    lastErrorCode: row.last_error_code,
    hasCredentials: Boolean(credentials.rowCount),
    lockOwner: lock.rows[0]?.owner_id ?? null,
  };
}

export async function setDesiredState(
  pool: pg.Pool,
  accountId: string,
  desiredState: DesiredState
): Promise<void> {
  await ensureConnectionState(pool, accountId);
  await pool.query(
    `UPDATE wa_connection_state
        SET desired_state = $2, updated_at = now()
      WHERE account_id = $1`,
    [accountId, desiredState]
  );
}

export async function setConnectionStatus(
  pool: pg.Pool,
  accountId: string,
  status: ConnectionStatus,
  patch: {
    errorCode?: string | null;
    retryCount?: number;
    lastDisconnectedAt?: boolean;
  } = {}
): Promise<void> {
  await ensureConnectionState(pool, accountId);
  await pool.query(
    `UPDATE wa_connection_state
        SET status = $2,
            last_error_code = COALESCE($3, last_error_code),
            retry_count = COALESCE($4, retry_count),
            last_disconnected_at = CASE WHEN $5 THEN now() ELSE last_disconnected_at END,
            updated_at = now()
      WHERE account_id = $1`,
    [
      accountId,
      status,
      patch.errorCode ?? null,
      patch.retryCount ?? null,
      patch.lastDisconnectedAt === true,
    ]
  );
}

export async function saveQr(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope,
  dataUrl: string,
  expiresAt: Date
): Promise<void> {
  await ensureConnectionState(pool, accountId);
  await pool.query(
    `UPDATE wa_connection_state
        SET qr_encrypted = $2, qr_expires_at = $3, updated_at = now()
      WHERE account_id = $1`,
    [accountId, envelope.encrypt(dataUrl), expiresAt]
  );
}

export async function getQr(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope
): Promise<{ dataUrl: string; expiresAt: string } | null> {
  const result = await pool.query<{
    qr_encrypted: string | null;
    qr_expires_at: Date | null;
  }>(
    `SELECT qr_encrypted, qr_expires_at
       FROM wa_connection_state
      WHERE account_id = $1`,
    [accountId]
  );
  const row = result.rows[0];
  if (!row?.qr_encrypted || !row.qr_expires_at || row.qr_expires_at.getTime() <= Date.now()) {
    await clearQr(pool, accountId);
    return null;
  }
  return {
    dataUrl: envelope.decrypt(row.qr_encrypted),
    expiresAt: row.qr_expires_at.toISOString(),
  };
}

export async function clearQr(pool: pg.Pool, accountId: string): Promise<void> {
  await pool.query(
    `UPDATE wa_connection_state
        SET qr_encrypted = NULL, qr_expires_at = NULL, updated_at = now()
      WHERE account_id = $1`,
    [accountId]
  );
}

export async function recordConnected(
  pool: pg.Pool,
  accountId: string,
  envelope: EncryptedEnvelope,
  jid: string,
  phone: string | null
): Promise<void> {
  await ensureConnectionState(pool, accountId);
  await pool.query(
    `UPDATE wa_connection_state
        SET status = 'connected',
            connected_jid = $2,
            connected_phone_encrypted = $3,
            qr_encrypted = NULL,
            qr_expires_at = NULL,
            last_connected_at = now(),
            last_error_code = NULL,
            retry_count = 0,
            updated_at = now()
      WHERE account_id = $1`,
    [accountId, jid, phone ? envelope.encrypt(phone) : null]
  );
}

export async function clearConnectedIdentity(
  pool: pg.Pool,
  accountId: string
): Promise<void> {
  await pool.query(
    `UPDATE wa_connection_state
        SET connected_jid = NULL,
            connected_phone_encrypted = NULL,
            updated_at = now()
      WHERE account_id = $1`,
    [accountId]
  );
}
