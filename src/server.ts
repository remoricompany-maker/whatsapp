import { createApp } from "./routes.js";
import { createAuthState } from "./auth-state.js";
import { ConnectionManager } from "./connection-manager.js";
import { loadConfig } from "./config.js";
import { createEnvelope } from "./crypto.js";
import { createDatabasePool } from "./database.js";
import { createLogger } from "./logger.js";
import { runMigrations } from "./migrate.js";
import { MessageQueue } from "./message-queue.js";
import { SqlMessageStore } from "./message-store.js";
import { SqlAuthStatePersister } from "./sql-auth-state.js";

const config = loadConfig();
const logger = createLogger(config);
const pool = createDatabasePool(config);

try {
  await runMigrations(pool, (line) => logger.info(line));

  const envelope = createEnvelope(config);
  const authState = await createAuthState(
    new SqlAuthStatePersister(pool, envelope, config.accountId)
  );
  const manager = new ConnectionManager(config, pool, envelope, logger, authState);
  const queue = new MessageQueue(
    new SqlMessageStore(pool, envelope),
    manager,
    config,
    logger
  );

  await manager.initialize();
  queue.start();

  const app = createApp({ config, pool, envelope, manager, queue, logger });
  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, "WhatsApp service listening");
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down WhatsApp service");
    queue.stop();
    await manager.shutdown();
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
} catch (error) {
  logger.error({ err: error }, "WhatsApp service failed to start");
  await pool.end();
  process.exit(1);
}
