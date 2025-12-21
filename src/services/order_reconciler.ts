import { CLOBRestClient, QueryParams } from "../clients/clob_rest";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import { InMemoryStateStore } from "./state_store";

export interface OrderReconcilerOptions {
  clobRest: CLOBRestClient;
  store: InMemoryStateStore;
  marketId?: string;
  authHeaders?: Record<string, string> | (() => Record<string, string>);
  requestParams?: QueryParams;
  intervalMs?: number;
  logger?: Logger;
  missThreshold?: number;
}

interface NormalizedOrder {
  orderId?: string;
  clientOrderId?: string;
  status?: string;
  filledSize?: number;
  price?: number;
  size?: number;
  side?: string;
}

export class OrderReconciler {
  private clobRest: CLOBRestClient;
  private store: InMemoryStateStore;
  private marketId?: string;
  private authHeaders?: Record<string, string> | (() => Record<string, string>);
  private requestParams?: QueryParams;
  private intervalMs: number;
  private logger: Logger;
  private missThreshold: number;
  private timer?: ReturnType<typeof setInterval>;
  private warnedMissingAuth = false;

  constructor(options: OrderReconcilerOptions) {
    this.clobRest = options.clobRest;
    this.store = options.store;
    this.marketId = options.marketId;
    this.authHeaders = options.authHeaders;
    this.requestParams = options.requestParams;
    this.intervalMs = options.intervalMs ?? 10_000;
    this.logger = options.logger ?? createLogger({ fields: { component: "order_reconciler" } });
    this.missThreshold = options.missThreshold ?? 3;
  }

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.reconcile();
    }, this.intervalMs);
  }

  stop(): void {
    if (!this.timer) {
      return;
    }
    clearInterval(this.timer);
    this.timer = undefined;
  }

  setMarketId(marketId?: string): void {
    this.marketId = marketId;
  }

  setAuthHeaders(headers?: Record<string, string> | (() => Record<string, string>)): void {
    this.authHeaders = headers;
    this.warnedMissingAuth = false;
  }

  private resolveHeaders(): Record<string, string> | undefined {
    if (!this.authHeaders) {
      return undefined;
    }
    return typeof this.authHeaders === "function" ? this.authHeaders() : this.authHeaders;
  }

  async reconcile(): Promise<void> {
    const headers = this.resolveHeaders();
    if (!headers) {
      if (!this.warnedMissingAuth) {
        this.logger.warn("Order reconciliation skipped; missing auth headers");
        this.warnedMissingAuth = true;
      }
      return;
    }

    const params: QueryParams = { ...this.requestParams };
    if (this.marketId && !Object.prototype.hasOwnProperty.call(params, "market_id")) {
      params.market_id = this.marketId;
    }

    try {
      const response = await this.clobRest.getOrders(params, headers);
      metrics.incrementCounter("order_reconciliations_total");
      const orders = extractOrders(response);
      const now = new Date().toISOString();
      this.store.update((draft) => {
        draft.apiInspector.rest["orders"] = {
          ts: now,
          endpoint: "/orders",
          request: params,
          response,
        };

        const byClient = new Map<string, NormalizedOrder>();
        const byId = new Map<string, NormalizedOrder>();
        for (const order of orders) {
          if (order.clientOrderId) {
            byClient.set(order.clientOrderId, order);
          }
          if (order.orderId) {
            byId.set(order.orderId, order);
          }
        }

        const updatedOpen: Record<string, unknown>[] = [];
        const openOrders = draft.orders.open as Record<string, unknown>[];
        for (const entry of openOrders) {
          const entryId = typeof entry.id === "string" ? entry.id : undefined;
          const exchangeId = typeof entry.orderId === "string" ? entry.orderId : undefined;
          const match = (entryId && byClient.get(entryId)) || (exchangeId && byId.get(exchangeId));

          if (!match) {
            const misses = Number(entry.reconcileMisses ?? 0) + 1;
            entry.reconcileMisses = misses;
            if (misses >= this.missThreshold && entry.status === "pending") {
              entry.status = "unknown";
            }
            updatedOpen.push(entry);
            continue;
          }

          entry.reconcileMisses = 0;
          entry.orderId = match.orderId ?? entry.orderId;
          const status = normalizeStatus(match.status);
          entry.status = status;

          if (status === "filled" && !entry.fillRecorded) {
            entry.fillRecorded = true;
            draft.orders.fills.unshift({
              id: match.orderId ?? entryId,
              ts: now,
              side: (match.side ?? entry.side ?? "UNKNOWN").toString().toUpperCase(),
              size: match.filledSize ?? match.size ?? entry.size,
              price: match.price ?? entry.price,
              status: "filled",
            });
            if (draft.orders.fills.length > 100) {
              draft.orders.fills = draft.orders.fills.slice(0, 100);
            }
          }

          if (status === "filled" || status === "canceled" || status === "rejected" || status === "failed") {
            continue;
          }

          updatedOpen.push(entry);
        }

        if (updatedOpen.length > 100) {
          draft.orders.open = updatedOpen.slice(0, 100);
        } else {
          draft.orders.open = updatedOpen;
        }
      });
    } catch (error) {
      metrics.incrementCounter("order_reconciliation_errors_total");
      this.logger.warn("Order reconciliation failed", { err: error instanceof Error ? error : undefined });
    }
  }
}

function extractOrders(response: unknown): NormalizedOrder[] {
  const rows: unknown[] = [];
  if (Array.isArray(response)) {
    rows.push(...response);
  } else if (response && typeof response === "object") {
    const obj = response as { data?: unknown; results?: unknown; orders?: unknown };
    const list = obj.data ?? obj.results ?? obj.orders;
    if (Array.isArray(list)) {
      rows.push(...list);
    }
  }
  return rows.map((row) => normalizeOrder(row)).filter((row) => row !== null) as NormalizedOrder[];
}

function normalizeOrder(row: unknown): NormalizedOrder | null {
  if (!row || typeof row !== "object") {
    return null;
  }
  const obj = row as Record<string, unknown>;
  return {
    orderId: toString(obj.order_id ?? obj.orderId ?? obj.id),
    clientOrderId: toString(obj.client_order_id ?? obj.clientOrderId),
    status: toString(obj.status ?? obj.state ?? obj.result),
    filledSize: toNumber(obj.filled_size ?? obj.filledSize ?? obj.size_filled ?? obj.filled),
    price: toNumber(obj.price ?? obj.avg_price ?? obj.avgPrice),
    size: toNumber(obj.size ?? obj.quantity),
    side: toString(obj.side ?? obj.outcome),
  };
}

function normalizeStatus(status?: string): string {
  if (!status) {
    return "unknown";
  }
  const value = status.toLowerCase();
  // Check 'part' before 'fill' so 'partially_filled' returns 'partial'
  if (value.includes("part")) {
    return "partial";
  }
  if (value.includes("fill")) {
    return "filled";
  }
  if (value.includes("cancel")) {
    return "canceled";
  }
  if (value.includes("reject")) {
    return "rejected";
  }
  if (value.includes("fail")) {
    return "failed";
  }
  if (value.includes("open") || value.includes("live") || value.includes("active")) {
    return "open";
  }
  return value;
}

function toString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  return undefined;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}
