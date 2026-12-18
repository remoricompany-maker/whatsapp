import type {
  AuthenticationCreds,
  SignalDataSet,
  SignalDataTypeMap,
} from "@whiskeysockets/baileys";
import type pg from "pg";
import {
  createAuthState,
  deserializeKeyValue,
  serializeKeyValue,
  type AuthStatePersister,
  type ManagedAuthState,
} from "./auth-state.js";
import type { EncryptedEnvelope } from "./crypto.js";
import { withTransaction } from "./database.js";

export class SqlAuthStatePersister implements AuthStatePersister {
  constructor(
    private readonly pool: pg.Pool,
    private readonly envelope: EncryptedEnvelope,
    private readonly accountId: string
  ) {}

  async loadCreds(): Promise<AuthenticationCreds | null> {
    const result = await this.pool.query<{ payload_encrypted: string }>(
      "SELECT payload_encrypted FROM wa_auth_states WHERE account_id = $1",
      [this.accountId]
    );
    const row = result.rows[0];
    return row
      ? deserializeKeyValue<AuthenticationCreds>(
          this.envelope.decrypt(row.payload_encrypted)
        )
      : null;
  }

  async saveCreds(creds: AuthenticationCreds): Promise<void> {
    const payload = this.envelope.encrypt(serializeKeyValue(creds));
    await this.pool.query(
      `INSERT INTO wa_auth_states (account_id, payload_encrypted, version)
       VALUES ($1, $2, 1)
       ON CONFLICT (account_id) DO UPDATE SET
         payload_encrypted = EXCLUDED.payload_encrypted,
         version = wa_auth_states.version + 1,
         updated_at = now()`,
      [this.accountId, payload]
    );
  }

  async clearCreds(): Promise<void> {
    await this.pool.query("DELETE FROM wa_auth_states WHERE account_id = $1", [this.accountId]);
  }

  async getKeys<T extends keyof SignalDataTypeMap>(
    type: T,
    ids: string[]
  ): Promise<Record<string, SignalDataTypeMap[T]>> {
    if (!ids.length) return {};
    const result = await this.pool.query<{ key_id: string; value_encrypted: string }>(
      `SELECT key_id, value_encrypted
         FROM wa_auth_keys
        WHERE account_id = $1 AND key_type = $2 AND key_id = ANY($3::text[])`,
      [this.accountId, type, ids]
    );
    const output: Record<string, SignalDataTypeMap[T]> = {};
    for (const row of result.rows) {
      output[row.key_id] = deserializeKeyValue<SignalDataTypeMap[T]>(
        this.envelope.decrypt(row.value_encrypted)
      );
    }
    return output;
  }

  async setKeys(data: SignalDataSet): Promise<void> {
    const operations: Array<{ type: string; id: string; value: unknown | null }> = [];
    for (const [type, records] of Object.entries(data)) {
      if (!records) continue;
      for (const [id, value] of Object.entries(records)) {
        operations.push({ type, id, value });
      }
    }
    if (!operations.length) return;

    await withTransaction(this.pool, async (client) => {
      for (const operation of operations) {
        if (operation.value === null) {
          await client.query(
            `DELETE FROM wa_auth_keys
              WHERE account_id = $1 AND key_type = $2 AND key_id = $3`,
            [this.accountId, operation.type, operation.id]
          );
          continue;
        }
        const encrypted = this.envelope.encrypt(serializeKeyValue(operation.value));
        await client.query(
          `INSERT INTO wa_auth_keys (account_id, key_type, key_id, value_encrypted)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (account_id, key_type, key_id) DO UPDATE SET
             value_encrypted = EXCLUDED.value_encrypted,
             updated_at = now()`,
          [this.accountId, operation.type, operation.id, encrypted]
        );
      }
    });
  }

  async listKeyIds<T extends keyof SignalDataTypeMap>(type: T): Promise<string[]> {
    const result = await this.pool.query<{ key_id: string }>(
      "SELECT key_id FROM wa_auth_keys WHERE account_id = $1 AND key_type = $2 ORDER BY key_id",
      [this.accountId, type]
    );
    return result.rows.map((row) => row.key_id);
  }

  async listKeys<T extends keyof SignalDataTypeMap>(
    type: T
  ): Promise<Array<readonly [string, SignalDataTypeMap[T]]>> {
    const result = await this.pool.query<{ key_id: string; value_encrypted: string }>(
      `SELECT key_id, value_encrypted
         FROM wa_auth_keys
        WHERE account_id = $1 AND key_type = $2
        ORDER BY key_id`,
      [this.accountId, type]
    );
    return result.rows.map((row) => [
      row.key_id,
      deserializeKeyValue<SignalDataTypeMap[T]>(this.envelope.decrypt(row.value_encrypted)),
    ] as const);
  }

  async clearKeys(): Promise<void> {
    await this.pool.query("DELETE FROM wa_auth_keys WHERE account_id = $1", [this.accountId]);
  }
}

export async function createSqlAuthState(
  pool: pg.Pool,
  envelope: EncryptedEnvelope,
  accountId: string
): Promise<ManagedAuthState> {
  return createAuthState(new SqlAuthStatePersister(pool, envelope, accountId));
}
