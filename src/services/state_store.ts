export type BotMode = "DRY_RUN" | "PAPER" | "LIVE";

export interface MarketState {
  marketId?: string;
  tokenIdYes?: string;
  tokenIdNo?: string;
  bestAskYes?: number;
  bestAskYesSize?: number;
  bestAskNo?: number;
  bestAskNoSize?: number;
  bestBidYes?: number;
  bestBidYesSize?: number;
  bestBidNo?: number;
  bestBidNoSize?: number;
  midpriceYes?: number;
  midpriceNo?: number;
  midprice?: number;
  lastBook?: unknown;
  lastUpdatedAt?: string;
}

export interface DecisionRecord {
  id: string;
  ts: string;
  action: string;
  reason?: string;
  edgeBps?: number;
  avgPairCost?: number;
  lockedProfit?: number;
  details?: Record<string, unknown>;
}

export interface BotState {
  mode: BotMode;
  qYes: number;
  qNo: number;
  costTotal: number;
  pairedQty: number;
  avgPairCost: number;
  lockedProfit: number;
  edgeBps: number;
  profitBufferUsdc: number;
  lastDecision?: DecisionRecord;
  decisions: DecisionRecord[];
}

export interface OrdersState {
  open: unknown[];
  fills: unknown[];
  leggingIncidents: unknown[];
}

export interface MergeRecord {
  id: string;
  ts: string;
  mergeableShares: number;
  txHash?: string;
  gasUsed?: number;
  amountRecycled?: number;
}

export interface RecyclingState {
  mergeableShares: number;
  history: MergeRecord[];
}

export interface ApiSnapshot {
  ts: string;
  endpoint: string;
  request?: unknown;
  response?: unknown;
}

export interface ApiInspectorState {
  rest: Record<string, ApiSnapshot>;
  ws: Record<string, ApiSnapshot>;
  rtds: Record<string, ApiSnapshot>;
}

export interface RateLimitSnapshot {
  limiter: string;
  tokens: number;
  backoffMs: number;
  last429At?: number;
}

export interface HealthState {
  wsConnected: boolean;
  lastWsMessageAt?: string;
  lastReconciledAt?: string;
  errors: number;
  circuitBreakers: Record<string, CircuitBreakerSnapshot>;
}

export interface CircuitBreakerSnapshot {
  state: string;
  errorCount?: number;
  lastUpdateAgeMs?: number;
}

export interface AppState {
  startedAt: string;
  mode: BotMode;
  market: MarketState;
  bot: BotState;
  orders: OrdersState;
  recycling: RecyclingState;
  apiInspector: ApiInspectorState;
  rateLimits: Record<string, RateLimitSnapshot>;
  health: HealthState;
}

export interface StateStore {
  getState(): AppState;
  setState(next: AppState): void;
  update(mutator: (draft: AppState) => void): AppState;
  subscribe(listener: (state: AppState) => void): () => void;
}

export interface InitialStateOptions {
  mode?: BotMode;
  market?: MarketState;
  bot?: Partial<BotState>;
}

export function createInitialState(options: InitialStateOptions = {}): AppState {
  const mode = options.mode ?? "DRY_RUN";
  return {
    startedAt: new Date().toISOString(),
    mode,
    market: options.market ?? {},
    bot: {
      mode,
      qYes: 0,
      qNo: 0,
      costTotal: 0,
      pairedQty: 0,
      avgPairCost: 0,
      lockedProfit: 0,
      edgeBps: options.bot?.edgeBps ?? 0,
      profitBufferUsdc: options.bot?.profitBufferUsdc ?? 0,
      lastDecision: undefined,
      decisions: [],
      ...options.bot,
    },
    orders: {
      open: [],
      fills: [],
      leggingIncidents: [],
    },
    recycling: {
      mergeableShares: 0,
      history: [],
    },
    apiInspector: {
      rest: {},
      ws: {},
      rtds: {},
    },
    rateLimits: {},
    health: {
      wsConnected: false,
      lastReconciledAt: undefined,
      errors: 0,
      circuitBreakers: {},
    },
  };
}

export class InMemoryStateStore implements StateStore {
  private state: AppState;
  private listeners: Set<(state: AppState) => void> = new Set();

  constructor(initialState: AppState = createInitialState()) {
    this.state = initialState;
  }

  getState(): AppState {
    return this.state;
  }

  setState(next: AppState): void {
    this.state = next;
    this.emit();
  }

  update(mutator: (draft: AppState) => void): AppState {
    const draft = cloneState(this.state);
    mutator(draft);
    this.state = draft;
    this.emit();
    return this.state;
  }

  subscribe(listener: (state: AppState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

function cloneState(state: AppState): AppState {
  if (typeof structuredClone === "function") {
    return structuredClone(state);
  }
  return JSON.parse(JSON.stringify(state)) as AppState;
}
