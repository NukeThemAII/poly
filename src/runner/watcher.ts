import { existsSync } from "fs";
import { getConfig } from "../config/env";
import { Config } from "../config/schema";
import { CLOBRestClient } from "../clients/clob_rest";
import { CLOBWsClient, WebSocketFactory, WsMessage } from "../clients/clob_ws";
import { DataApiClient } from "../clients/data_api";
import { RateLimiter } from "../clients/rate_limit";
import { CircuitBreaker, StaleDataBreaker } from "../ops/circuit_breaker";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import {
  BotMode,
  createInitialState,
  InMemoryStateStore,
  RateLimitSnapshot,
} from "../services/state_store";
import { DecisionRecorder } from "../services/decision_recorder";
import { CleanupExecutor, CleanupManager } from "../services/cleanup_manager";
import { OrderReconciler } from "../services/order_reconciler";
import { Reconciler } from "../services/reconciliation";
import { MergeExecutor, MergeRecycler } from "../services/merge_recycler";
import { MarketScanner } from "../services/market_scanner";
import { evaluateGabagoolDecision, GabagoolParams } from "../strategies/gabagool";
import { MarketSnapshot, PriceSize, Side } from "../domain/types";
import { calcAvgPairCost, calcLockedProfit, calcPairedQty } from "../domain/math";
import { DEFAULT_FEES } from "../domain/fees";
import { OrderExecutor, OrderIntent } from "../services/order_executor";

export interface WatcherOptions {
  config?: Config;
  logger?: Logger;
  stateStore?: InMemoryStateStore;
  createWebSocket?: WebSocketFactory;
  orderExecutor?: OrderExecutor;
  orderAuthHeaders?: Record<string, string> | (() => Record<string, string>);
  mergeExecutor?: MergeExecutor;
  decisionCooldownMs?: number;
  bookPollMs?: number;
}

export class Watcher {
  private config: Config;
  private logger: Logger;
  private store: InMemoryStateStore;
  private decisionRecorder: DecisionRecorder;
  private clobLimiter: RateLimiter;
  private dataLimiter: RateLimiter;
  private clobRest: CLOBRestClient;
  private dataApi: DataApiClient;
  private clobWs: CLOBWsClient;
  private orderReconciler: OrderReconciler;
  private bookBreaker: CircuitBreaker;
  private reconcileBreaker: CircuitBreaker;
  private wsStaleBreaker: StaleDataBreaker;
  private cleanupManager: CleanupManager;
  private reconciler: Reconciler;
  private mergeRecycler: MergeRecycler;
  private orderExecutor?: OrderExecutor;
  private decisionCooldownMs: number;
  private bookPollMs: number;
  private lastDecisionKey?: string;
  private lastDecisionAt = 0;
  private cleanupTimerStarted = false;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private running = false;
  private wsEnabled = false;
  private orderAuthHeaders?: Record<string, string> | (() => Record<string, string>);

  constructor(options: WatcherOptions = {}) {
    this.config = options.config ?? getConfig();
    this.logger = options.logger ?? createLogger({ fields: { component: "watcher" } });
    this.bookBreaker = new CircuitBreaker({
      name: "clob_rest",
      logger: this.logger.child({ component: "circuit_breaker", target: "clob_rest" }),
    });
    this.reconcileBreaker = new CircuitBreaker({
      name: "data_api",
      logger: this.logger.child({ component: "circuit_breaker", target: "data_api" }),
    });
    this.wsStaleBreaker = new StaleDataBreaker({
      name: "clob_ws",
      maxAgeMs: 60_000,
      logger: this.logger.child({ component: "stale_breaker", target: "clob_ws" }),
    });

    const mode = resolveMode(this.config);
    const state = createInitialState({
      mode,
      market: {
        marketId: this.config.marketId,
        tokenIdYes: this.config.tokenIdYes,
        tokenIdNo: this.config.tokenIdNo,
      },
      bot: {
        edgeBps: this.config.edgeBps,
        profitBufferUsdc: this.config.profitBufferUsdc,
      },
    });

    this.store = options.stateStore ?? new InMemoryStateStore(state);
    this.decisionRecorder = new DecisionRecorder({ store: this.store });
    this.orderExecutor = options.orderExecutor;
    this.orderAuthHeaders = options.orderAuthHeaders;
    this.decisionCooldownMs = options.decisionCooldownMs ?? 500;
    this.bookPollMs = options.bookPollMs ?? 15_000;

    this.clobLimiter = new RateLimiter({
      name: "clob_rest",
      capacity: this.config.maxOrdersPerMin,
      refillPerSecond: this.config.maxOrdersPerMin / 60,
    });
    this.dataLimiter = new RateLimiter({
      name: "data_api",
      capacity: Math.max(1, Math.ceil(this.config.maxOrdersPerMin / 2)),
      refillPerSecond: Math.max(1, Math.ceil(this.config.maxOrdersPerMin / 2)) / 60,
    });

    this.clobRest = new CLOBRestClient({
      baseUrl: this.config.clobRestUrl,
      rateLimiter: this.clobLimiter,
      logger: this.logger.child({ component: "clob_rest" }),
    });

    this.dataApi = new DataApiClient({
      baseUrl: this.config.dataApiUrl,
      rateLimiter: this.dataLimiter,
      logger: this.logger.child({ component: "data_api" }),
    });

    this.clobWs = new CLOBWsClient({
      url: this.config.clobWsUrl,
      createWebSocket: options.createWebSocket,
      logger: this.logger.child({ component: "clob_ws" }),
    });

    this.orderReconciler = new OrderReconciler({
      clobRest: this.clobRest,
      store: this.store,
      marketId: this.config.marketId,
      authHeaders: this.orderAuthHeaders,
      logger: this.logger.child({ component: "order_reconciler" }),
    });

    this.cleanupManager = new CleanupManager({
      store: this.store,
      mode: this.config.cleanupMode,
      timeoutMs: this.config.cleanupTimeoutMs,
      unwindMaxLossUsdc: this.config.unwindMaxLossUsdc,
      logger: this.logger.child({ component: "cleanup" }),
    });

    this.reconciler = new Reconciler({
      dataApi: this.dataApi,
      store: this.store,
      marketId: this.config.marketId,
      tokenIdYes: this.config.tokenIdYes,
      tokenIdNo: this.config.tokenIdNo,
      onSuccess: () => this.reconcileBreaker.recordSuccess(),
      onError: () => this.reconcileBreaker.recordError(),
      logger: this.logger.child({ component: "reconciler" }),
    });

    this.mergeRecycler = new MergeRecycler({
      store: this.store,
      thresholdShares: this.config.mergeThresholdShares,
      executor: options.mergeExecutor,
      logger: this.logger.child({ component: "merge" }),
    });
  }

  getStateStore(): InMemoryStateStore {
    return this.store;
  }

  getClients() {
    return {
      clobRest: this.clobRest,
      dataApi: this.dataApi,
      clobWs: this.clobWs,
      cleanupManager: this.cleanupManager,
      reconciler: this.reconciler,
      mergeRecycler: this.mergeRecycler,
    };
  }

  setOrderExecutor(executor: OrderExecutor): void {
    this.orderExecutor = executor;
    if (this.orderAuthHeaders) {
      this.orderReconciler.setAuthHeaders(this.orderAuthHeaders);
    }
    if (this.running) {
      this.ensureCleanupProcessing();
      this.startOrderReconcilerIfLive();
    }
  }

  setMergeExecutor(executor: MergeExecutor): void {
    this.mergeRecycler.setExecutor(executor);
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;

    if (existsSync(this.config.killSwitchFile)) {
      this.logger.error("Kill switch active", { path: this.config.killSwitchFile });
      throw new Error("Kill switch active");
    }

    // Auto-scan for markets if configured
    if (this.config.autoScan) {
      this.logger.info("Auto-scan mode enabled, discovering markets...");
      const scanner = new MarketScanner({
        gammaApiBase: this.config.gammaApiUrl,
        logger: this.logger.child({ component: "market_scanner" }),
      });
      const market = await scanner.scanForBestMarket();
      if (!market) {
        this.logger.error("No suitable markets found during auto-scan");
        throw new Error("No suitable markets found for trading");
      }
      // Update config with discovered market
      (this.config as { marketId: string }).marketId = market.conditionId;
      (this.config as { tokenIdYes: string }).tokenIdYes = market.tokenIdYes;
      (this.config as { tokenIdNo: string }).tokenIdNo = market.tokenIdNo;

      // Update store with discovered market
      this.store.update((draft) => {
        draft.market.marketId = market.conditionId;
        draft.market.tokenIdYes = market.tokenIdYes;
        draft.market.tokenIdNo = market.tokenIdNo;
      });

      // Update reconciler with discovered market IDs
      this.reconciler.setMarketIds(market.conditionId, market.tokenIdYes, market.tokenIdNo);
      this.orderReconciler.setMarketId(market.conditionId);

      this.logger.info("Market selected", {
        question: market.question.substring(0, 60),
        marketId: market.conditionId.substring(0, 20) + "...",
        liquidity: `$${market.liquidity.toLocaleString()}`,
        spread: `${(market.spread * 100).toFixed(2)}%`,
      });
    }

    this.attachWsHandlers();

    // Only connect WebSocket if we have API credentials (required for auth)
    // In DRY_RUN mode without credentials, we rely on REST polling
    if (this.config.polymarketApiKey && this.config.polymarketPrivateKey) {
      this.wsEnabled = true;
      this.clobWs.connect();
      this.wsStaleBreaker.recordUpdate();

      // Subscribe to order book updates for the market (Polymarket format)
      this.clobWs.subscribe({
        type: "MARKET",
        assets_ids: [this.config.tokenIdYes, this.config.tokenIdNo],
      });
    } else {
      this.logger.info("WebSocket skipped: no API credentials (using REST polling)", {
        mode: this.store.getState().mode,
      });
      // Mark WS as "ok" since we're intentionally not using it
      this.store.update((draft) => {
        draft.health.wsConnected = false;
      });
    }

    this.reconciler.start();
    this.ensureCleanupProcessing();
    this.startOrderReconcilerIfLive();

    this.timers.push(setInterval(() => this.updateRateLimitState(), 1000));
    this.timers.push(setInterval(() => this.checkKillSwitch(), 2000));
    this.timers.push(setInterval(() => void this.mergeRecycler.evaluateAndMerge(), 10_000));
    this.timers.push(setInterval(() => void this.refreshBooks(), this.bookPollMs));

    void this.refreshBooks();
    this.mergeRecycler.updateMergeable();

    this.decisionRecorder.record({
      action: "system_start",
      reason: "watcher boot",
    });

    this.logger.info("Watcher started", {
      mode: this.store.getState().mode,
      market_id: this.config.marketId,
    });
  }

  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }
    this.running = false;
    for (const timer of this.timers) {
      clearInterval(timer);
    }
    this.timers = [];
    this.clobWs.close(1000, "shutdown");
    this.reconciler.stop();
    this.orderReconciler.stop();
    this.decisionRecorder.record({
      action: "system_stop",
      reason: "watcher shutdown",
    });
    this.logger.info("Watcher stopped");
  }

  private attachWsHandlers(): void {
    this.clobWs.on("open", () => {
      this.store.update((draft) => {
        draft.health.wsConnected = true;
      });
    });

    this.clobWs.on("message", (message: WsMessage) => {
      const payload = message.data ?? message.raw;
      this.wsStaleBreaker.recordUpdate();
      this.handleMarketMessage(payload, "ws");
      this.store.update((draft) => {
        draft.health.lastWsMessageAt = new Date().toISOString();
        draft.apiInspector.ws["clob"] = {
          ts: draft.health.lastWsMessageAt,
          endpoint: "clob",
          response: payload,
        };
      });
    });

    this.clobWs.on("close", () => {
      this.store.update((draft) => {
        draft.health.wsConnected = false;
      });
    });

    this.clobWs.on("error", () => {
      this.store.update((draft) => {
        draft.health.errors += 1;
      });
      metrics.incrementCounter("ws_errors_total", { client: "clob_ws" });
    });
  }

  private async refreshBooks(): Promise<void> {
    if (!this.config.tokenIdYes && !this.config.tokenIdNo) {
      return;
    }
    await Promise.all([
      this.fetchBook(this.config.tokenIdYes, "YES"),
      this.fetchBook(this.config.tokenIdNo, "NO"),
    ]);
  }

  private async fetchBook(tokenId: string | undefined, side: Side): Promise<void> {
    if (!tokenId) {
      return;
    }
    const params: Record<string, string> = { token_id: tokenId };
    if (this.config.marketId) {
      params.market_id = this.config.marketId;
    }

    try {
      const response = await this.clobRest.getBook(params);
      this.bookBreaker.recordSuccess();
      const now = new Date().toISOString();
      this.store.update((draft) => {
        draft.apiInspector.rest[`/book_${side.toLowerCase()}`] = {
          ts: now,
          endpoint: "/book",
          request: params,
          response,
        };
      });
      this.handleMarketMessage(response, "rest", side);
    } catch (error) {
      this.bookBreaker.recordError();
      this.logger.warn("Book refresh failed", {
        side,
        err: error instanceof Error ? error : undefined,
      });
    }
  }

  private handleMarketMessage(payload: unknown, source: "ws" | "rest", overrideSide?: Side): void {
    const bookUpdate = extractBookUpdate(payload);
    if (!bookUpdate) {
      return;
    }

    const side = overrideSide ?? resolveSide(bookUpdate, this.config.tokenIdYes, this.config.tokenIdNo);
    if (!side) {
      return;
    }

    const bids = normalizeLevels(bookUpdate.bids);
    const asks = normalizeLevels(bookUpdate.asks);
    const bestBid = findBestBid(bids);
    const bestAsk = findBestAsk(asks);
    const midprice = bestBid && bestAsk ? (bestBid.price + bestAsk.price) / 2 : undefined;

    this.store.update((draft) => {
      draft.market.lastUpdatedAt = new Date().toISOString();
      draft.market.lastBook = {
        side,
        source,
        bids,
        asks,
      };
      if (side === "YES") {
        draft.market.bestBidYes = bestBid?.price;
        draft.market.bestAskYes = bestAsk?.price;
        draft.market.bestBidYesSize = bestBid?.size;
        draft.market.bestAskYesSize = bestAsk?.size;
        draft.market.midpriceYes = midprice;
      } else {
        draft.market.bestBidNo = bestBid?.price;
        draft.market.bestAskNo = bestAsk?.price;
        draft.market.bestBidNoSize = bestBid?.size;
        draft.market.bestAskNoSize = bestAsk?.size;
        draft.market.midpriceNo = midprice;
      }
      if (draft.market.midpriceYes !== undefined && draft.market.midpriceNo !== undefined) {
        draft.market.midprice = (draft.market.midpriceYes + draft.market.midpriceNo) / 2;
      }
    });

    this.evaluateDecisionIfReady(source);
  }

  private evaluateDecisionIfReady(trigger: string): void {
    const state = this.store.getState();
    const snapshot = buildSnapshotFromState(state);
    if (!snapshot) {
      return;
    }

    const now = Date.now();
    if (now - this.lastDecisionAt < this.decisionCooldownMs) {
      return;
    }

    const breakerReasons = this.checkCircuitBreakers();
    if (breakerReasons.length > 0) {
      this.lastDecisionAt = now;
      this.decisionRecorder.record({
        action: "hold",
        reason: `circuit_breaker:${breakerReasons.join("|")}`,
        details: {
          trigger,
          breakers: breakerReasons,
        },
      });
      return;
    }

    const decisionKey = buildDecisionKey(snapshot, state.bot);
    if (decisionKey === this.lastDecisionKey) {
      return;
    }

    const params: GabagoolParams = {
      lotSizeShares: this.config.lotSizeShares,
      edgeBps: this.config.edgeBps,
      profitBufferUsdc: this.config.profitBufferUsdc,
      maxUsdcExposure: this.config.maxUsdcExposure,
      maxSharesPerOrder: this.config.maxSharesPerOrder,
      maxSlippageBps: this.config.maxSlippageBps,
      skewMin: this.config.skewMin,
      skewMax: this.config.skewMax,
    };

    const decision = evaluateGabagoolDecision({
      snapshot,
      state: {
        qYes: state.bot.qYes,
        qNo: state.bot.qNo,
        costTotal: state.bot.costTotal,
      },
      params,
      fees: DEFAULT_FEES,
    });

    this.lastDecisionKey = decisionKey;
    this.lastDecisionAt = now;

    this.decisionRecorder.record({
      action: decision.action,
      reason: decision.reason,
      edgeBps: this.config.edgeBps,
      avgPairCost: state.bot.avgPairCost,
      lockedProfit: state.bot.lockedProfit,
      details: {
        trigger,
        candidates: decision.candidates,
      },
    });

    if (decision.action === "hold" || !decision.selected) {
      return;
    }

    void this.executeDecision(decision.selected, snapshot);
  }

  private async executeDecision(candidate: { side: Side; size: number; price: number; totalCost: number }): Promise<void> {
    const mode = this.store.getState().mode;
    const intent: OrderIntent = {
      side: candidate.side,
      size: candidate.size,
      price: candidate.price,
      timeInForce: this.config.timeInForce,
      tokenId: candidate.side === "YES" ? this.config.tokenIdYes : this.config.tokenIdNo,
      marketId: this.config.marketId,
      clientOrderId: createClientOrderId(candidate.side),
    };

    this.recordOrderIntent(intent, mode);

    if (mode === "DRY_RUN") {
      metrics.incrementCounter("orders_simulated_total", { mode: "dry_run" });
      return;
    }

    if (mode === "PAPER") {
      this.simulateFill(intent, candidate.totalCost);
      metrics.incrementCounter("orders_simulated_total", { mode: "paper" });
      return;
    }

    if (!this.orderExecutor) {
      this.logger.warn("Order executor not configured; skipping live order", {
        side: intent.side,
      });
      this.markOrderFailed(intent.clientOrderId, "no_executor");
      return;
    }

    metrics.incrementCounter("orders_sent_total", { mode: "live" });

    try {
      const result = await this.orderExecutor.submit(intent);
      if (result.status === "filled") {
        const filledSize = result.filledSize ?? intent.size;
        const totalCost = filledSize * intent.price;
        this.simulateFill(
          { ...intent, size: filledSize },
          totalCost,
          { live: true, orderId: result.orderId },
        );
      } else if (result.status === "partial") {
        this.cleanupManager.recordPartialFill(
          {
            side: intent.side,
            size: result.filledSize ?? 0,
            price: intent.price,
            orderId: result.orderId,
          },
          {
            bestBidYes: this.store.getState().market.bestBidYes,
            bestBidNo: this.store.getState().market.bestBidNo,
            bestAskYes: this.store.getState().market.bestAskYes,
            bestAskNo: this.store.getState().market.bestAskNo,
          },
        );
      } else if (result.status === "pending") {
        this.markOrderPending(intent.clientOrderId, result.orderId);
      } else {
        this.markOrderFailed(intent.clientOrderId, "rejected");
      }
    } catch (error) {
      this.markOrderFailed(intent.clientOrderId, "error");
      this.logger.warn("Live order failed", { err: error instanceof Error ? error : undefined });
    }
  }

  private recordOrderIntent(intent: OrderIntent, mode: BotMode, source: "strategy" | "cleanup" = "strategy"): void {
    const entry = {
      id: intent.clientOrderId,
      ts: new Date().toISOString(),
      status: mode === "DRY_RUN" ? "simulated" : "submitted",
      mode,
      source,
      side: intent.side,
      size: intent.size,
      price: intent.price,
      timeInForce: intent.timeInForce,
      tokenId: intent.tokenId,
    };

    this.store.update((draft) => {
      draft.orders.open.unshift(entry);
      if (draft.orders.open.length > 100) {
        draft.orders.open = draft.orders.open.slice(0, 100);
      }
    });
  }

  private simulateFill(
    intent: OrderIntent,
    totalCost: number,
    metadata: { live?: boolean; orderId?: string } = {},
  ): void {
    this.store.update((draft) => {
      if (intent.clientOrderId) {
        const open = draft.orders.open.find((item) => item.id === intent.clientOrderId);
        if (open) {
          open.status = "filled";
        }
      }
      if (intent.side === "YES") {
        draft.bot.qYes += intent.size;
      } else {
        draft.bot.qNo += intent.size;
      }
      draft.bot.costTotal += totalCost;
      draft.bot.pairedQty = calcPairedQty(draft.bot.qYes, draft.bot.qNo);
      draft.bot.avgPairCost = calcAvgPairCost(draft.bot.costTotal, draft.bot.pairedQty);
      draft.bot.lockedProfit = calcLockedProfit(draft.bot.qYes, draft.bot.qNo, draft.bot.costTotal);

      draft.orders.fills.unshift({
        id: metadata.orderId ?? intent.clientOrderId,
        ts: new Date().toISOString(),
        side: intent.side,
        size: intent.size,
        price: intent.price,
        status: metadata.live ? "filled" : "simulated",
      });
      if (draft.orders.fills.length > 100) {
        draft.orders.fills = draft.orders.fills.slice(0, 100);
      }
    });

    void this.mergeRecycler.evaluateAndMerge();
  }

  private markOrderFailed(orderId: string | undefined, reason: string): void {
    if (!orderId) {
      return;
    }
    this.store.update((draft) => {
      const entry = draft.orders.open.find((item) => item.id === orderId);
      if (entry) {
        entry.status = "failed";
        entry.reason = reason;
      }
    });
  }

  private markOrderPending(orderId: string | undefined, exchangeOrderId?: string): void {
    this.updateOrderStatus(orderId, "pending", exchangeOrderId);
  }

  private updateOrderStatus(orderId: string | undefined, status: string, exchangeOrderId?: string): void {
    if (!orderId) {
      return;
    }
    this.store.update((draft) => {
      const entry = draft.orders.open.find((item) => item.id === orderId);
      if (entry) {
        entry.status = status;
        if (exchangeOrderId) {
          entry.orderId = exchangeOrderId;
        }
      }
    });
  }

  private ensureCleanupProcessing(): void {
    if (this.cleanupTimerStarted) {
      return;
    }
    if (!this.orderExecutor) {
      return;
    }
    if (this.store.getState().mode !== "LIVE") {
      return;
    }
    this.cleanupManager.setExecutor(this.createCleanupExecutor());
    this.timers.push(setInterval(() => void this.cleanupManager.processPendingIncidents(), 2000));
    this.cleanupTimerStarted = true;
  }

  private startOrderReconcilerIfLive(): void {
    if (this.store.getState().mode !== "LIVE") {
      return;
    }
    this.orderReconciler.start();
  }

  private createCleanupExecutor(): CleanupExecutor {
    return {
      executeAction: async (action) => {
        if (!this.orderExecutor) {
          return { success: false, error: "no_executor" };
        }
        if (!action.limitPrice || !Number.isFinite(action.limitPrice)) {
          return { success: false, error: "missing_limit_price" };
        }
        const intent: OrderIntent = {
          side: action.side,
          size: action.size,
          price: action.limitPrice,
          timeInForce: action.timeInForce,
          tokenId: action.side === "YES" ? this.config.tokenIdYes : this.config.tokenIdNo,
          marketId: this.config.marketId,
          clientOrderId: `cleanup_${action.type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        };

        this.recordOrderIntent(intent, this.store.getState().mode, "cleanup");

        try {
          const result = await this.orderExecutor.submit(intent);
          if (result.status === "pending") {
            this.markOrderPending(intent.clientOrderId, result.orderId);
            return { success: true, orderId: result.orderId };
          }
          if (result.status === "filled" || result.status === "partial") {
            this.updateOrderStatus(intent.clientOrderId, result.status, result.orderId);
            return { success: true, orderId: result.orderId };
          }
          return { success: false, orderId: result.orderId, error: "order_rejected" };
        } catch (error) {
          return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
    };
  }

  private checkCircuitBreakers(): string[] {
    const reasons: string[] = [];
    if (this.bookBreaker.shouldHalt()) {
      reasons.push("clob_rest");
    }
    if (this.reconcileBreaker.shouldHalt()) {
      reasons.push("data_api");
    }
    // Skip ws_stale check in DRY_RUN mode - REST polling is sufficient
    // Also skip if WS wasn't enabled (no credentials)
    const isDryRun = this.store.getState().mode === "DRY_RUN";
    if (!isDryRun && this.wsEnabled && this.wsStaleBreaker.shouldHalt()) {
      reasons.push("ws_stale");
    }
    return reasons;
  }

  private buildCircuitBreakerSnapshot(): Record<string, { state: string; errorCount?: number; lastUpdateAgeMs?: number }> {
    const wsStale = this.wsStaleBreaker.isStale();
    return {
      clob_rest: {
        state: this.bookBreaker.getState(),
        errorCount: this.bookBreaker.getErrorCount(),
      },
      data_api: {
        state: this.reconcileBreaker.getState(),
        errorCount: this.reconcileBreaker.getErrorCount(),
      },
      ws_stale: {
        state: wsStale ? "stale" : "ok",
        lastUpdateAgeMs: this.wsStaleBreaker.getLastUpdateAge(),
      },
    };
  }

  private updateRateLimitState(): void {
    const clobState = this.clobLimiter.getState();
    const dataState = this.dataLimiter.getState();
    const breakerSnapshot = this.buildCircuitBreakerSnapshot();
    this.store.update((draft) => {
      draft.rateLimits["clob_rest"] = mapLimiterState("clob_rest", clobState);
      draft.rateLimits["data_api"] = mapLimiterState("data_api", dataState);
      draft.health.circuitBreakers = breakerSnapshot;
    });
  }

  private checkKillSwitch(): void {
    if (!this.running) {
      return;
    }
    if (existsSync(this.config.killSwitchFile)) {
      this.logger.error("Kill switch triggered", { path: this.config.killSwitchFile });
      void this.stop();
    }
  }
}

function resolveMode(config: Config): BotMode {
  if (config.dryRun) {
    return "DRY_RUN";
  }
  if (config.paperMode) {
    return "PAPER";
  }
  return "LIVE";
}

function mapLimiterState(limiter: string, state: RateLimiterStateLike): RateLimitSnapshot {
  return {
    limiter,
    tokens: state.tokens,
    backoffMs: state.backoffMs,
    last429At: state.last429At,
  };
}

interface RateLimiterStateLike {
  tokens: number;
  backoffMs: number;
  last429At?: number;
}

interface BookUpdate {
  bids: unknown[];
  asks: unknown[];
  tokenId?: string;
  outcome?: string;
}

function extractBookUpdate(payload: unknown): BookUpdate | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  const root = payload as Record<string, unknown>;
  const direct = pickBookUpdate(root);
  if (direct) {
    return direct;
  }
  if (root.data && typeof root.data === "object") {
    const nested = pickBookUpdate(root.data as Record<string, unknown>);
    if (nested) {
      return nested;
    }
  }
  if (root.book && typeof root.book === "object") {
    const nested = pickBookUpdate(root.book as Record<string, unknown>);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

function pickBookUpdate(obj: Record<string, unknown>): BookUpdate | undefined {
  if (!Array.isArray(obj.bids) || !Array.isArray(obj.asks)) {
    return undefined;
  }
  return {
    bids: obj.bids as unknown[],
    asks: obj.asks as unknown[],
    tokenId: normalizeId(obj.token_id ?? obj.tokenId ?? obj.asset_id ?? obj.token),
    outcome: typeof obj.outcome === "string" ? obj.outcome : undefined,
  };
}

function normalizeId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function resolveSide(update: BookUpdate, tokenIdYes?: string, tokenIdNo?: string): Side | undefined {
  if (update.tokenId) {
    if (tokenIdYes && update.tokenId === tokenIdYes) {
      return "YES";
    }
    if (tokenIdNo && update.tokenId === tokenIdNo) {
      return "NO";
    }
  }
  if (update.outcome) {
    const outcome = update.outcome.toUpperCase();
    if (outcome === "YES" || outcome === "NO") {
      return outcome as Side;
    }
  }
  return undefined;
}

function normalizeLevels(levels: unknown[]): PriceSize[] {
  const normalized: PriceSize[] = [];
  for (const level of levels) {
    const parsed = parseLevel(level);
    if (parsed) {
      normalized.push(parsed);
    }
  }
  return normalized;
}

function parseLevel(level: unknown): PriceSize | undefined {
  if (!level) {
    return undefined;
  }
  if (Array.isArray(level) && level.length >= 2) {
    const price = Number(level[0]);
    const size = Number(level[1]);
    if (Number.isFinite(price) && Number.isFinite(size)) {
      return { price, size };
    }
    return undefined;
  }
  if (typeof level === "object") {
    const obj = level as Record<string, unknown>;
    const price = Number(obj.price ?? obj.p ?? obj.rate);
    const size = Number(obj.size ?? obj.s ?? obj.quantity);
    if (Number.isFinite(price) && Number.isFinite(size)) {
      return { price, size };
    }
  }
  return undefined;
}

function buildSnapshotFromState(state: ReturnType<InMemoryStateStore["getState"]>): MarketSnapshot | undefined {
  if (state.market.bestAskYes === undefined || state.market.bestAskNo === undefined) {
    return undefined;
  }
  return {
    marketId: state.market.marketId,
    tokenIdYes: state.market.tokenIdYes,
    tokenIdNo: state.market.tokenIdNo,
    bestAskYes:
      state.market.bestAskYes !== undefined
        ? { price: state.market.bestAskYes, size: state.market.bestAskYesSize ?? Number.POSITIVE_INFINITY }
        : undefined,
    bestAskNo:
      state.market.bestAskNo !== undefined
        ? { price: state.market.bestAskNo, size: state.market.bestAskNoSize ?? Number.POSITIVE_INFINITY }
        : undefined,
    bestBidYes:
      state.market.bestBidYes !== undefined
        ? { price: state.market.bestBidYes, size: state.market.bestBidYesSize ?? Number.POSITIVE_INFINITY }
        : undefined,
    bestBidNo:
      state.market.bestBidNo !== undefined
        ? { price: state.market.bestBidNo, size: state.market.bestBidNoSize ?? Number.POSITIVE_INFINITY }
        : undefined,
    midpriceYes: state.market.midpriceYes,
    midpriceNo: state.market.midpriceNo,
    ts: state.market.lastUpdatedAt,
  };
}

function findBestBid(levels: PriceSize[]): PriceSize | undefined {
  let best: PriceSize | undefined;
  for (const level of levels) {
    if (!best || level.price > best.price) {
      best = level;
    }
  }
  return best;
}

function findBestAsk(levels: PriceSize[]): PriceSize | undefined {
  let best: PriceSize | undefined;
  for (const level of levels) {
    if (!best || level.price < best.price) {
      best = level;
    }
  }
  return best;
}

function buildDecisionKey(snapshot: MarketSnapshot, bot: { qYes: number; qNo: number; costTotal: number }): string {
  return [
    snapshot.bestAskYes?.price,
    snapshot.bestAskNo?.price,
    snapshot.bestBidYes?.price,
    snapshot.bestBidNo?.price,
    bot.qYes,
    bot.qNo,
    bot.costTotal,
  ]
    .map((value) => (value === undefined ? "_" : String(value)))
    .join("|");
}

function createClientOrderId(side: Side): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `ord_${side.toLowerCase()}_${Date.now()}_${rand}`;
}
