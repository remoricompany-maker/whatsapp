import pg from "pg";
import type { ServiceConfig } from "./config.js";

const { Pool } = pg;

export type Database = pg.Pool | pg.PoolClient;

export function createDatabasePool(config: ServiceConfig): pg.Pool {
  return new Pool({
    connectionString: config.databaseUrl,
    max: config.databasePoolSize,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 30_000,
    ...(config.databaseSsl
      ? { ssl: { rejectUnauthorized: config.databaseSslRejectUnauthorized } }
      : {}),
  });
}

export async function withTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
