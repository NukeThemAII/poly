import { CleanupMode } from "../config/schema";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import { InMemoryStateStore } from "./state_store";

export type CleanupStatus = "pending" | "in_progress" | "resolved" | "failed";
export type CleanupActionType = "unwind" | "chase";

export interface LegFill {
  side: "YES" | "NO";
  size: number;
  price: number;
  orderId?: string;
}

export interface CleanupPricing {
  bestBidYes?: number;
  bestBidNo?: number;
  bestAskYes?: number;
  bestAskNo?: number;
}

export interface CleanupAction {
  type: CleanupActionType;
  side: "YES" | "NO";
  size: number;
  limitPrice?: number;
  timeInForce: "IOC" | "FOK";
  maxLossUsdc?: number;
}

export interface LeggingIncident {
  id: string;
  ts: string;
  status: CleanupStatus;
  mode: CleanupMode;
  filledLeg: LegFill;
  missingSide: "YES" | "NO";
  actions: CleanupAction[];
  notes?: string;
}

export interface CleanupManagerOptions {
  store: InMemoryStateStore;
  mode: CleanupMode;
  timeoutMs: number;
  unwindMaxLossUsdc: number;
  executor?: CleanupExecutor;
  logger?: Logger;
}

export interface CleanupExecutor {
  executeAction(action: CleanupAction): Promise<{ success: boolean; orderId?: string; error?: string }>;
}

export class CleanupManager {
  private store: InMemoryStateStore;
  private mode: CleanupMode;
  private timeoutMs: number;
  private unwindMaxLossUsdc: number;
  private executor?: CleanupExecutor;
  private logger: Logger;

  constructor(options: CleanupManagerOptions) {
    this.store = options.store;
    this.mode = options.mode;
    this.timeoutMs = options.timeoutMs;
    this.unwindMaxLossUsdc = options.unwindMaxLossUsdc;
    this.executor = options.executor;
    this.logger = options.logger ?? createLogger({ fields: { component: "cleanup" } });
  }

  setExecutor(executor: CleanupExecutor): void {
    this.executor = executor;
  }

  recordPartialFill(fill: LegFill, pricing?: CleanupPricing): LeggingIncident {
    const incident: LeggingIncident = {
      id: createId(),
      ts: new Date().toISOString(),
      status: "pending",
      mode: this.mode,
      filledLeg: fill,
      missingSide: fill.side === "YES" ? "NO" : "YES",
      actions: [],
    };

    const action = this.planAction(incident, pricing);
    if (action) {
      incident.actions.push(action);
    }

    this.store.update((draft) => {
      draft.orders.leggingIncidents.unshift(incident);
      draft.orders.leggingIncidents = draft.orders.leggingIncidents.slice(0, 50);
    });

    metrics.incrementCounter("cleanup_events_total", { mode: this.mode });
    this.logger.warn("Legging incident recorded", {
      incident_id: incident.id,
      side: fill.side,
      size: fill.size,
    });

    return incident;
  }

  planAction(incident: LeggingIncident, pricing?: CleanupPricing): CleanupAction | undefined {
    if (incident.mode === "unwind") {
      const limitPrice = incident.filledLeg.side === "YES" ? pricing?.bestBidYes : pricing?.bestBidNo;
      return {
        type: "unwind",
        side: incident.filledLeg.side,
        size: incident.filledLeg.size,
        limitPrice,
        timeInForce: "IOC",
        maxLossUsdc: this.unwindMaxLossUsdc,
      };
    }

    if (incident.mode === "chase") {
      const limitPrice = incident.missingSide === "YES" ? pricing?.bestAskYes : pricing?.bestAskNo;
      return {
        type: "chase",
        side: incident.missingSide,
        size: incident.filledLeg.size,
        limitPrice,
        timeInForce: "IOC",
        maxLossUsdc: this.unwindMaxLossUsdc,
      };
    }

    return undefined;
  }

  markIncident(incidentId: string, status: CleanupStatus, notes?: string): void {
    this.store.update((draft) => {
      const incident = draft.orders.leggingIncidents.find((item) => item.id === incidentId);
      if (!incident) {
        return;
      }
      incident.status = status;
      incident.notes = notes;
    });
  }

  shouldTimeout(incident: LeggingIncident): boolean {
    const started = Date.parse(incident.ts);
    return Number.isFinite(started) && Date.now() - started > this.timeoutMs;
  }

  /**
   * Execute cleanup action for a legging incident
   */
  async executeCleanup(incident: LeggingIncident): Promise<void> {
    if (!this.executor) {
      this.logger.warn("No cleanup executor configured, skipping execution", {
        incident_id: incident.id,
      });
      return;
    }

    if (incident.status !== "pending" || incident.actions.length === 0) {
      return;
    }

    this.markIncident(incident.id, "in_progress");
    const action = incident.actions[0];

    try {
      this.logger.info("Executing cleanup action", {
        incident_id: incident.id,
        action_type: action.type,
        side: action.side,
        size: action.size,
      });

      const result = await this.executor.executeAction(action);

      if (result.success) {
        this.markIncident(incident.id, "resolved", `Order ${result.orderId ?? "submitted"}`);
        metrics.incrementCounter("cleanup_resolved_total", { mode: this.mode, type: action.type });
        this.logger.info("Cleanup action succeeded", {
          incident_id: incident.id,
          order_id: result.orderId,
        });
      } else {
        this.markIncident(incident.id, "failed", result.error ?? "Unknown error");
        metrics.incrementCounter("cleanup_failed_total", { mode: this.mode, type: action.type });
        this.logger.warn("Cleanup action failed", {
          incident_id: incident.id,
          error: result.error,
        });
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.markIncident(incident.id, "failed", errorMsg);
      metrics.incrementCounter("cleanup_failed_total", { mode: this.mode, type: action.type });
      this.logger.error("Cleanup action threw error", {
        incident_id: incident.id,
        err: error instanceof Error ? error : undefined,
      });
    }
  }

  /**
   * Process all pending incidents that haven't timed out
   */
  async processPendingIncidents(): Promise<void> {
    const state = this.store.getState();
    const incidents = state.orders.leggingIncidents as LeggingIncident[];
    for (const incident of incidents) {
      if (incident.status !== "pending") {
        continue;
      }
      if (this.shouldTimeout(incident)) {
        this.markIncident(incident.id, "failed", "timeout");
        metrics.incrementCounter("cleanup_failed_total", { mode: this.mode, type: incident.mode });
        continue;
      }
      await this.executeCleanup(incident);
    }
  }
}

function createId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `leg_${Date.now()}_${rand}`;
}
