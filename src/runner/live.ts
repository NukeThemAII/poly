import { getConfig } from "../config/env";
import { createLogger } from "../ops/logger";
import { createSigningClient } from "../clients/signing";
import { Watcher } from "./watcher";
import { ClobOrderExecutor } from "../services/order_executor";
import { createOrderBuilder } from "../services/order_builder";
import { SdkMergeExecutor } from "../services/merge_executor";

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger({ fields: { component: "live_runner" } });

  if (config.dryRun || config.paperMode) {
    logger.warn("Live runner started with DRY_RUN or PAPER_MODE enabled.");
  }

  const clobModule = await import("@polymarket/clob-client");
  const ClobClientCtor =
    (clobModule as { ClobClient?: new (...args: any[]) => any }).ClobClient ??
    (clobModule as { default?: new (...args: any[]) => any }).default ??
    (clobModule as { Client?: new (...args: any[]) => any }).Client;

  if (!ClobClientCtor) {
    throw new Error("@polymarket/clob-client did not export a supported client constructor.");
  }

  const sdkClient = new ClobClientCtor({
    host: config.clobRestUrl,
    apiKey: config.polymarketApiKey,
    privateKey: config.polymarketPrivateKey,
  });

  const signer = createSigningClient({
    backend: config.signingBackend,
    sdkClient,
    logger: logger.child({ component: "signing" }),
  });

  const createWebSocket = await loadWebSocketFactory();

  const watcher = new Watcher({
    config,
    logger: logger.child({ component: "watcher" }),
    createWebSocket,
    orderAuthHeaders: () => buildAuthHeaders(sdkClient, config.polymarketApiKey),
  });

  const orderBuilder = createOrderBuilder({
    signer,
    sdk: sdkClient,
    logger: logger.child({ component: "order_builder" }),
  });

  const orderExecutor = new ClobOrderExecutor({
    clobRest: watcher.getClients().clobRest,
    signer,
    logger: logger.child({ component: "order_executor" }),
    headers: () => buildAuthHeaders(sdkClient, config.polymarketApiKey),
    orderBuilder,
  });

  watcher.setOrderExecutor(orderExecutor);

  const mergeExecutor = new SdkMergeExecutor({
    sdk: sdkClient,
    logger: logger.child({ component: "merge_executor" }),
  });

  watcher.setMergeExecutor(mergeExecutor);

  await watcher.start();

  const shutdown = async () => {
    logger.info("Shutting down");
    await watcher.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function loadWebSocketFactory() {
  try {
    const wsModule = await import("ws");
    const WebSocketCtor =
      (wsModule as { WebSocket?: new (url: string) => any }).WebSocket ??
      (wsModule as { default?: new (url: string) => any }).default ??
      (wsModule as { WebSocketServer?: unknown }).WebSocketServer;

    if (!WebSocketCtor || typeof WebSocketCtor !== "function") {
      return undefined;
    }

    return (url: string) => new (WebSocketCtor as any)(url);
  } catch {
    return undefined;
  }
}

function buildAuthHeaders(sdkClient: unknown, apiKey?: string): Record<string, string> {
  if (sdkClient && typeof sdkClient === "object") {
    const client = sdkClient as { getAuthHeaders?: () => Record<string, string>; createAuthHeaders?: () => Record<string, string> };
    if (client.getAuthHeaders) {
      return client.getAuthHeaders();
    }
    if (client.createAuthHeaders) {
      return client.createAuthHeaders();
    }
  }

  if (apiKey) {
    return {
      "X-API-KEY": apiKey,
    };
  }

  return {};
}

main().catch((error) => {
  const logger = createLogger({ fields: { component: "live_runner" } });
  logger.error("Runner crashed", { err: error instanceof Error ? error : undefined });
  process.exit(1);
});
