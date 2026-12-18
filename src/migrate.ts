import "dotenv/config";
import { readFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { createDatabasePool } from "./database.js";
import { createLogger } from "./logger.js";

const migrationVersions = [
  "001_whatsapp_state.sql",
  "002_support_bot_inbox.sql",
  "003_support_conversations.sql",
  "004_operational_monitoring.sql",
];

export async function runMigrations(pool: Awaited<ReturnType<typeof createDatabasePool>>, log = console.log): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wa_schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  for (const version of migrationVersions) {
    const alreadyApplied = await pool.query(
      "SELECT 1 FROM wa_schema_migrations WHERE version = $1",
      [version]
    );
    if (alreadyApplied.rowCount) continue;

    const path = new URL(`../migrations/${version}`, import.meta.url);
    const sql = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [2_026_121_001]);
      const afterLock = await client.query(
        "SELECT 1 FROM wa_schema_migrations WHERE version = $1",
        [version]
      );
      if (!afterLock.rowCount) {
        await client.query(sql);
        await client.query("INSERT INTO wa_schema_migrations (version) VALUES ($1)", [version]);
      }
      await client.query("COMMIT");
      log(`WhatsApp migration ${version} applied.`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

if (process.argv[1]?.endsWith("migrate.ts") || process.argv[1]?.endsWith("migrate.js")) {
  const config = loadConfig();
  const pool = createDatabasePool(config);
  const logger = createLogger(config);
  try {
    await runMigrations(pool, (line) => logger.info(line));
  } catch (error) {
    logger.error({ err: error }, "WhatsApp migration failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
