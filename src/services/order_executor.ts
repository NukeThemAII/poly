import { CLOBRestClient } from "../clients/clob_rest";
import { SigningClient } from "../clients/signing";
import { createLogger, Logger } from "../ops/logger";

export type Side = "YES" | "NO";

export interface OrderIntent {
  side: Side;
  size: number;
  price: number;
  timeInForce: "IOC" | "FOK";
  tokenId?: string;
  marketId?: string;
  clientOrderId?: string;
  feeBps?: number;
  expiresAt?: number;
}

export interface OrderExecutionResult {
  status: "filled" | "rejected" | "partial" | "pending";
  filledSize?: number;
  orderId?: string;
  raw?: unknown;
}

export interface OrderExecutor {
  submit(order: OrderIntent): Promise<OrderExecutionResult>;
  submitBatch?(orders: OrderIntent[]): Promise<OrderExecutionResult[]>;
}

export interface OrderExecutorOptions {
  clobRest: CLOBRestClient;
  signer: SigningClient;
  logger?: Logger;
  headers?: Record<string, string> | (() => Record<string, string>);
  orderBuilder?: (intent: OrderIntent) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

export class ClobOrderExecutor implements OrderExecutor {
  private clobRest: CLOBRestClient;
  private signer: SigningClient;
  private logger: Logger;
  private headers?: Record<string, string> | (() => Record<string, string>);
  private orderBuilder: (intent: OrderIntent) => Record<string, unknown>;

  constructor(options: OrderExecutorOptions) {
    this.clobRest = options.clobRest;
    this.signer = options.signer;
    this.logger = options.logger ?? createLogger({ fields: { component: "order_executor" } });
    this.headers = options.headers;
    this.orderBuilder = options.orderBuilder ?? defaultOrderBuilder;
  }

  async submit(order: OrderIntent): Promise<OrderExecutionResult> {
    const payload = await this.orderBuilder(order);
    const signed = await this.signer.signOrder(payload);
    const requestBody = signed.payload ?? { order: signed.order, signature: signed.signature };

    try {
      const response = await this.clobRest.createOrder(requestBody, this.resolveHeaders());
      return normalizeOrderResult(response, order);
    } catch (error) {
      this.logger.warn("Order submission failed", { err: error instanceof Error ? error : undefined });
      return {
        status: "rejected",
        raw: error instanceof Error ? error.message : error,
      };
    }
  }

  async submitBatch(orders: OrderIntent[]): Promise<OrderExecutionResult[]> {
    if (orders.length === 0) {
      return [];
    }
    const signedOrders = await Promise.all(
      orders.map(async (intent) => {
        const payload = await this.orderBuilder(intent);
        const signed = await this.signer.signOrder(payload);
        return signed.payload ?? { order: signed.order, signature: signed.signature };
      }),
    );

    try {
      const response = await this.clobRest.createOrders(
        { orders: signedOrders },
        this.resolveHeaders(),
      );
      return normalizeBatchResult(response, orders);
    } catch (error) {
      this.logger.warn("Batch order submission failed", { err: error instanceof Error ? error : undefined });
      return orders.map(() => ({
        status: "rejected",
        raw: error instanceof Error ? error.message : error,
      }));
    }
  }

  private resolveHeaders(): Record<string, string> | undefined {
    if (!this.headers) {
      return undefined;
    }
    return typeof this.headers === "function" ? this.headers() : this.headers;
  }
}

function defaultOrderBuilder(intent: OrderIntent): Record<string, unknown> {
  return {
    token_id: intent.tokenId,
    market_id: intent.marketId,
    side: intent.side,
    price: intent.price,
    size: intent.size,
    time_in_force: intent.timeInForce,
    client_order_id: intent.clientOrderId,
  };
}

function normalizeBatchResult(
  response: unknown,
  intents: OrderIntent[],
): OrderExecutionResult[] {
  if (Array.isArray(response)) {
    return response.map((item, idx) => normalizeOrderResult(item, intents[idx]));
  }
  if (response && typeof response === "object") {
    const obj = response as { data?: unknown; results?: unknown; orders?: unknown };
    const list = (obj.data ?? obj.results ?? obj.orders) as unknown;
    if (Array.isArray(list)) {
      return list.map((item, idx) => normalizeOrderResult(item, intents[idx]));
    }
  }
  return intents.map((intent) => ({
    status: "rejected",
    raw: response,
  }));
}

function normalizeOrderResult(response: unknown, intent: OrderIntent): OrderExecutionResult {
  const status = extractString(response, ["status", "state", "result"]);
  const success = extractBoolean(response, ["success", "ok"]);
  const error = extractString(response, ["error", "message", "reason"]);
  const filledSize = extractNumber(response, [
    "filled_size",
    "filledSize",
    "size_filled",
    "filled",
    "filled_qty",
  ]);
  const orderId = extractString(response, ["order_id", "orderId", "id"]);

  if (success === false || (status && status.toLowerCase().includes("reject"))) {
    return { status: "rejected", filledSize, orderId, raw: response };
  }

  if (filledSize !== undefined) {
    if (filledSize >= intent.size) {
      return { status: "filled", filledSize, orderId, raw: response };
    }
    if (filledSize > 0) {
      return { status: "partial", filledSize, orderId, raw: response };
    }
    return { status: "rejected", filledSize, orderId, raw: response };
  }

  if (error) {
    return { status: "rejected", orderId, raw: response };
  }

  if (orderId) {
    // Order accepted but fill not confirmed - treat as pending until reconciliation
    return { status: "pending", orderId, raw: response };
  }

  return { status: "rejected", raw: response };
}

function extractString(response: unknown, keys: string[]): string | undefined {
  if (!response || typeof response !== "object") {
    return undefined;
  }
  const obj = response as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function extractNumber(response: unknown, keys: string[]): number | undefined {
  if (!response || typeof response !== "object") {
    return undefined;
  }
  const obj = response as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function extractBoolean(response: unknown, keys: string[]): boolean | undefined {
  if (!response || typeof response !== "object") {
    return undefined;
  }
  const obj = response as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "boolean") {
      return value;
    }
  }
  return undefined;
}
