import { calcAvgPairCost, calcLockedProfit, calcPairedQty } from "../domain/math";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import { InMemoryStateStore, MergeRecord } from "./state_store";

export interface MergeExecutionResult {
  txHash?: string;
  gasUsed?: number;
  amountRecycled?: number;
  simulated?: boolean;
}

export interface MergeExecutor {
  execute(mergeableShares: number): Promise<MergeExecutionResult>;
}

export interface MergeRecyclerOptions {
  store: InMemoryStateStore;
  thresholdShares: number;
  executor?: MergeExecutor;
  logger?: Logger;
  maxHistory?: number;
}

export class MergeRecycler {
  private store: InMemoryStateStore;
  private thresholdShares: number;
  private executor?: MergeExecutor;
  private logger: Logger;
  private maxHistory: number;
  private busy = false;

  constructor(options: MergeRecyclerOptions) {
    this.store = options.store;
    this.thresholdShares = options.thresholdShares;
    this.executor = options.executor;
    this.logger = options.logger ?? createLogger({ fields: { component: "merge" } });
    this.maxHistory = options.maxHistory ?? 50;
  }

  setExecutor(executor?: MergeExecutor): void {
    this.executor = executor;
  }

  updateMergeable(): number {
    const state = this.store.getState();
    const mergeable = Math.min(state.bot.qYes, state.bot.qNo);
    metrics.setGauge("mergeable_shares", mergeable);
    this.store.update((draft) => {
      draft.recycling.mergeableShares = mergeable;
    });
    return mergeable;
  }

  async evaluateAndMerge(): Promise<MergeRecord | undefined> {
    if (this.busy) {
      return undefined;
    }
    const mergeable = this.updateMergeable();
    if (mergeable < this.thresholdShares) {
      return undefined;
    }

    this.busy = true;
    const record: MergeRecord = {
      id: createId(),
      ts: new Date().toISOString(),
      mergeableShares: mergeable,
    };

    try {
      let result: MergeExecutionResult | undefined;
      if (this.executor) {
        result = await this.executor.execute(mergeable);
      } else {
        result = { simulated: true };
      }

      record.txHash = result?.txHash;
      record.gasUsed = result?.gasUsed;
      record.amountRecycled = result?.amountRecycled;

      this.applyMergeAccounting(mergeable);
      this.store.update((draft) => {
        draft.recycling.history.unshift(record);
        draft.recycling.history = draft.recycling.history.slice(0, this.maxHistory);
      });

      metrics.incrementCounter("merge_events_total");
      this.logger.info("Merge executed", {
        mergeable_shares: mergeable,
        simulated: result?.simulated ?? false,
      });

      return record;
    } catch (error) {
      this.logger.warn("Merge failed", { err: error instanceof Error ? error : undefined });
      return undefined;
    } finally {
      this.busy = false;
      this.updateMergeable();
    }
  }

  private applyMergeAccounting(mergeable: number): void {
    this.store.update((draft) => {
      if (mergeable <= 0) {
        return;
      }
      const pairedQty = calcPairedQty(draft.bot.qYes, draft.bot.qNo);
      if (pairedQty <= 0) {
        return;
      }
      const avgPairCost = calcAvgPairCost(draft.bot.costTotal, pairedQty);
      const reduction = avgPairCost * mergeable;

      draft.bot.qYes = Math.max(0, draft.bot.qYes - mergeable);
      draft.bot.qNo = Math.max(0, draft.bot.qNo - mergeable);
      draft.bot.costTotal = Math.max(0, draft.bot.costTotal - reduction);
      draft.bot.pairedQty = calcPairedQty(draft.bot.qYes, draft.bot.qNo);
      draft.bot.avgPairCost = calcAvgPairCost(draft.bot.costTotal, draft.bot.pairedQty);
      draft.bot.lockedProfit = calcLockedProfit(draft.bot.qYes, draft.bot.qNo, draft.bot.costTotal);

      draft.recycling.mergeableShares = Math.min(draft.bot.qYes, draft.bot.qNo);
    });
  }
}

function createId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `merge_${Date.now()}_${rand}`;
}
