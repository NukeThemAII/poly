import "dotenv/config";
import WebSocket from "ws";
import { getConfig } from "../config/env";
import { createLogger } from "../ops/logger";
import { Watcher } from "./watcher";
import { WebSocketLike } from "../clients/clob_ws";

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger({ fields: { component: "watcher_runner" } });

  const watcher = new Watcher({
    config,
    logger: logger.child({ component: "watcher" }),
    createWebSocket: (url: string) => new WebSocket(url) as unknown as WebSocketLike,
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
