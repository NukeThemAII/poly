import { SigningClient } from "../clients/signing";
import { createLogger, Logger } from "../ops/logger";
import { OrderIntent } from "./order_executor";

export interface OrderBuilderOptions {
  signer: SigningClient;
  sdk?: SdkOrderBuilder;
  logger?: Logger;
  defaultExpirationSec?: number;
}

export interface SdkOrderBuilder {
  buildOrder?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  buildOrderPayload?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export function createOrderBuilder(options: OrderBuilderOptions) {
  const logger = options.logger ?? createLogger({ fields: { component: "order_builder" } });

  return async (intent: OrderIntent): Promise<Record<string, unknown>> => {
    const basePayload = await buildFallbackPayload(intent, options.signer, options.defaultExpirationSec);

    const sdkPayload = await trySdkBuilder(options.sdk, basePayload);
    if (sdkPayload) {
      return sdkPayload;
    }

    logger.warn("Using fallback order payload; verify schema matches SDK expectations", {
      client_order_id: intent.clientOrderId,
    });
    return basePayload;
  };
}

async function buildFallbackPayload(
  intent: OrderIntent,
  signer: SigningClient,
  defaultExpirationSec = 60,
): Promise<Record<string, unknown>> {
  const payload: Record<string, unknown> = {
    token_id: intent.tokenId,
    market_id: intent.marketId,
    side: intent.side,
    price: intent.price,
    size: intent.size,
    time_in_force: intent.timeInForce,
    client_order_id: intent.clientOrderId,
  };

  try {
    payload.signer = await signer.getAddress();
  } catch {
    // optional
  }

  try {
    payload.chain_id = await signer.getChainId();
  } catch {
    // optional
  }

  try {
    payload.nonce = await signer.getNonce();
  } catch {
    // optional
  }

  if (intent.feeBps !== undefined) {
    payload.fee_rate_bps = intent.feeBps;
  }

  if (intent.expiresAt) {
    payload.expires_at = intent.expiresAt;
  } else {
    payload.expires_at = Math.floor(Date.now() / 1000) + defaultExpirationSec;
  }

  return payload;
}

async function trySdkBuilder(
  sdk: SdkOrderBuilder | undefined,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  if (!sdk) {
    return undefined;
  }
  if (sdk.buildOrder) {
    const built = await sdk.buildOrder(payload);
    if (built && typeof built === "object") {
      return built as Record<string, unknown>;
    }
  }
  if (sdk.buildOrderPayload) {
    const built = await sdk.buildOrderPayload(payload);
    if (built && typeof built === "object") {
      return built as Record<string, unknown>;
    }
  }
  return undefined;
}
