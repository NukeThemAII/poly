import { DataApiClient } from "../clients/data_api";
import { QueryParams } from "../clients/clob_rest";
import { calcAvgPairCost, calcLockedProfit, calcPairedQty } from "../domain/math";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import { InMemoryStateStore } from "./state_store";

export interface ReconcilerOptions {
  dataApi: DataApiClient;
  store: InMemoryStateStore;
  marketId?: string;
  tokenIdYes?: string;
  tokenIdNo?: string;
  requestParams?: QueryParams;
  authHeaders?: Record<string, string>;
  intervalMs?: number;
  onSuccess?: () => void;
  onError?: (error: Error) => void;
  logger?: Logger;
}

export class Reconciler {
  private dataApi: DataApiClient;
  private store: InMemoryStateStore;
  private marketId?: string;
  private tokenIdYes?: string;
  private tokenIdNo?: string;
  private requestParams?: QueryParams;
  private authHeaders?: Record<string, string>;
  private intervalMs: number;
  private onSuccess?: () => void;
  private onError?: (error: Error) => void;
  private logger: Logger;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: ReconcilerOptions) {
    this.dataApi = options.dataApi;
    this.store = options.store;
    this.marketId = options.marketId;
    this.tokenIdYes = options.tokenIdYes;
    this.tokenIdNo = options.tokenIdNo;
    this.requestParams = options.requestParams;
    this.authHeaders = options.authHeaders;
    this.intervalMs = options.intervalMs ?? 15_000;
    this.onSuccess = options.onSuccess;
    this.onError = options.onError;
    this.logger = options.logger ?? createLogger({ fields: { component: "reconciler" } });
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

  /**
   * Update market IDs (used by auto-scan feature)
   */
  setMarketIds(marketId: string, tokenIdYes: string, tokenIdNo: string): void {
    this.marketId = marketId;
    this.tokenIdYes = tokenIdYes;
    this.tokenIdNo = tokenIdNo;
  }

  async reconcile(): Promise<void> {
    const params: QueryParams = { ...this.requestParams };
    if (this.marketId && !hasParam(params, "market_id")) {
      params.market_id = this.marketId;
    }

    try {
      const response = await this.dataApi.getPositions(params, this.authHeaders);
      metrics.incrementCounter("reconciliations_total");

      const positions = extractPositions(response);
      const yesPosition = findPosition(positions, this.tokenIdYes, "YES");
      const noPosition = findPosition(positions, this.tokenIdNo, "NO");
      const qYes = extractSize(yesPosition);
      const qNo = extractSize(noPosition);

      const costYes = extractCost(yesPosition, qYes);
      const costNo = extractCost(noPosition, qNo);
      const hasCost = costYes !== undefined || costNo !== undefined;
      const costTotal = hasCost ? (costYes ?? 0) + (costNo ?? 0) : undefined;

      const now = new Date().toISOString();
      this.store.update((draft) => {
        draft.apiInspector.rest["positions"] = {
          ts: now,
          endpoint: "/positions",
          request: params,
          response,
        };
        draft.health.lastReconciledAt = now;
        draft.bot.qYes = qYes;
        draft.bot.qNo = qNo;
        if (costTotal !== undefined) {
          draft.bot.costTotal = costTotal;
        }
        draft.bot.pairedQty = calcPairedQty(draft.bot.qYes, draft.bot.qNo);
        draft.bot.avgPairCost = calcAvgPairCost(draft.bot.costTotal, draft.bot.pairedQty);
        draft.bot.lockedProfit = calcLockedProfit(draft.bot.qYes, draft.bot.qNo, draft.bot.costTotal);
      });
      this.onSuccess?.();
    } catch (error) {
      metrics.incrementCounter("reconciliation_errors_total");
      this.logger.warn("Reconciliation failed", { err: error instanceof Error ? error : undefined });
      if (error instanceof Error) {
        this.onError?.(error);
      } else {
        this.onError?.(new Error("Unknown reconciliation error"));
      }
    }
  }
}

function hasParam(params: QueryParams, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(params, key);
}

function extractPositions(response: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(response)) {
    return response as Array<Record<string, unknown>>;
  }
  if (response && typeof response === "object") {
    const maybe = response as { positions?: unknown; data?: unknown };
    if (Array.isArray(maybe.positions)) {
      return maybe.positions as Array<Record<string, unknown>>;
    }
    if (Array.isArray(maybe.data)) {
      return maybe.data as Array<Record<string, unknown>>;
    }
  }
  return [];
}

function findPosition(
  positions: Array<Record<string, unknown>>,
  tokenId?: string,
  outcome?: string,
): Record<string, unknown> | undefined {
  if (tokenId) {
    const match = positions.find((pos) => normalizeId(pos.token_id) === tokenId);
    if (match) {
      return match;
    }
    const alt = positions.find((pos) => normalizeId(pos.tokenId) === tokenId);
    if (alt) {
      return alt;
    }
  }
  if (outcome) {
    return positions.find((pos) => {
      const value = pos.outcome ?? pos.side;
      return typeof value === "string" && value.toUpperCase() === outcome;
    });
  }
  return undefined;
}

function normalizeId(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  return undefined;
}

function extractSize(position?: Record<string, unknown>): number {
  if (!position) {
    return 0;
  }
  const size = getNumber(position, ["size", "quantity", "shares", "position", "balance"]);
  return size ?? 0;
}

function extractCost(position: Record<string, unknown> | undefined, size: number): number | undefined {
  if (!position) {
    return undefined;
  }
  const cost = getNumber(position, ["cost_total", "cost", "cost_usdc", "costUSDC"]);
  if (cost !== undefined) {
    return cost;
  }
  const avg = getNumber(position, ["avg_price", "avgPrice", "price"]);
  if (avg !== undefined) {
    return avg * size;
  }
  return undefined;
}

function getNumber(
  position: Record<string, unknown>,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const value = position[key];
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
