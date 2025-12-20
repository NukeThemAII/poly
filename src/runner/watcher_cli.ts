import { getConfig } from "../config/env";
import { createLogger } from "../ops/logger";
import { Watcher } from "./watcher";

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger({ fields: { component: "watcher_runner" } });

  const watcher = new Watcher({
    config,
    logger: logger.child({ component: "watcher" }),
  });

  await watcher.start();

  const shutdown = async () => {
    logger.info("Shutting down");
    await watcher.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  const logger = createLogger({ fields: { component: "watcher_runner" } });
  logger.error("Runner crashed", { err: error instanceof Error ? error : undefined });
  process.exit(1);
});
