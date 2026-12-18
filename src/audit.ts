import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { EncryptedEnvelope } from "./crypto.js";

export async function recordAudit(
  pool: pg.Pool,
  envelope: EncryptedEnvelope,
  input: {
    actorUserId?: string | null;
    action: string;
    resourceId?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO wa_admin_audit
       (id, actor_user_id, action, resource_type, resource_id, details_encrypted)
     VALUES ($1, $2, $3, 'whatsapp', $4, $5)`,
    [
      randomUUID(),
      input.actorUserId ?? null,
      input.action,
      input.resourceId ?? null,
      input.details ? envelope.encryptJson(input.details) : null,
    ]
  );
}
