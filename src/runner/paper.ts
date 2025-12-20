import { getConfig } from "../config/env";
import { createLogger } from "../ops/logger";
import { DashboardApi } from "../server/api";
import { WsGateway } from "../server/ws_gateway";
import { Watcher } from "./watcher";

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger({ fields: { component: "paper_runner" } });

  if (!config.paperMode && !config.dryRun) {
    logger.warn("Paper runner started without PAPER_MODE or DRY_RUN; live trading enabled.");
  }

  const watcher = new Watcher({
    config,
    logger: logger.child({ component: "watcher" }),
  });

  const dashboard = new DashboardApi({
    bind: config.dashboardBind,
    port: config.dashboardPort,
    store: watcher.getStateStore(),
    config,
    auth: {
      mode: config.dashboardAuthMode,
      user: config.dashboardBasicUser,
      pass: config.dashboardBasicPass,
    },
    logger: logger.child({ component: "dashboard_api" }),
  });

  await dashboard.start();

  const wsGateway = new WsGateway({
    store: watcher.getStateStore(),
    logger: logger.child({ component: "ws_gateway" }),
  });

  const server = dashboard.getServer();
  let wss: { close: () => void } | undefined;

  if (server) {
    try {
      const wsModule: any = await import("ws");
      const WsServerCtor = wsModule.WebSocketServer ?? wsModule.Server ?? wsModule.default;
      if (WsServerCtor) {
        wss = new WsServerCtor({ server });
        wsGateway.attach(wss as any);
        wsGateway.start();
      }
    } catch (error) {
      logger.warn("WS module not available; SSE only", {
        err: error instanceof Error ? error : undefined,
      });
    }
  }

  if (!wss) {
    wsGateway.start();
  }

  await watcher.start();

  const shutdown = async () => {
    logger.info("Shutting down");
    wsGateway.stop();
    if (wss) {
      wss.close();
    }
    await watcher.stop();
    await dashboard.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  const logger = createLogger({ fields: { component: "paper_runner" } });
  logger.error("Runner crashed", { err: error instanceof Error ? error : undefined });
  process.exit(1);
});
