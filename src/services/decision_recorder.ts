import { metrics } from "../ops/metrics";
import { DecisionRecord, InMemoryStateStore } from "./state_store";

export interface DecisionInput {
  action: string;
  reason?: string;
  edgeBps?: number;
  avgPairCost?: number;
  lockedProfit?: number;
  details?: Record<string, unknown>;
}

export interface DecisionRecorderOptions {
  store: InMemoryStateStore;
  maxEntries?: number;
}

export class DecisionRecorder {
  private store: InMemoryStateStore;
  private maxEntries: number;

  constructor(options: DecisionRecorderOptions) {
    this.store = options.store;
    this.maxEntries = options.maxEntries ?? 200;
  }

  record(input: DecisionInput): DecisionRecord {
    const record: DecisionRecord = {
      id: createId(),
      ts: new Date().toISOString(),
      action: input.action,
      reason: input.reason,
      edgeBps: input.edgeBps,
      avgPairCost: input.avgPairCost,
      lockedProfit: input.lockedProfit,
      details: input.details,
    };

    this.store.update((draft) => {
      draft.bot.lastDecision = record;
      draft.bot.decisions.unshift(record);
      if (draft.bot.decisions.length > this.maxEntries) {
        draft.bot.decisions = draft.bot.decisions.slice(0, this.maxEntries);
      }
    });

    metrics.incrementCounter("decisions_total", { action: input.action });
    return record;
  }
}

function createId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `dec_${Date.now()}_${rand}`;
}
