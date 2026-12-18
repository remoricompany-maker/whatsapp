import type pg from "pg";
import { randomUUID } from "node:crypto";

export type ConnectionLock = {
  ownerId: string;
  acquired: boolean;
  heartbeat: () => Promise<boolean>;
  release: () => Promise<void>;
};

export async function acquireConnectionLock(
  pool: pg.Pool,
  accountId: string,
  ttlMs: number
): Promise<ConnectionLock | null> {
  const ownerId = randomUUID();
  const result = await pool.query(
    `INSERT INTO wa_connection_lock (account_id, owner_id, expires_at)
     VALUES ($1, $2, now() + ($3 * interval '1 millisecond'))
     ON CONFLICT (account_id) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       acquired_at = now(),
       heartbeat_at = now(),
       expires_at = EXCLUDED.expires_at
     WHERE wa_connection_lock.expires_at < now()
        OR wa_connection_lock.owner_id = EXCLUDED.owner_id
     RETURNING owner_id`,
    [accountId, ownerId, ttlMs]
  );

  if (!result.rowCount) return null;

  return {
    ownerId,
    acquired: true,
    async heartbeat() {
      const heartbeat = await pool.query(
        `UPDATE wa_connection_lock
            SET heartbeat_at = now(),
                expires_at = now() + ($3 * interval '1 millisecond')
          WHERE account_id = $1 AND owner_id = $2`,
        [accountId, ownerId, ttlMs]
      );
      return (heartbeat.rowCount ?? 0) > 0;
    },
    async release() {
      await pool.query(
        "DELETE FROM wa_connection_lock WHERE account_id = $1 AND owner_id = $2",
        [accountId, ownerId]
      );
    },
  };
}
