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
  logger?: Logger;
}

export class CleanupManager {
  private store: InMemoryStateStore;
  private mode: CleanupMode;
  private timeoutMs: number;
  private unwindMaxLossUsdc: number;
  private logger: Logger;

  constructor(options: CleanupManagerOptions) {
    this.store = options.store;
    this.mode = options.mode;
    this.timeoutMs = options.timeoutMs;
    this.unwindMaxLossUsdc = options.unwindMaxLossUsdc;
    this.logger = options.logger ?? createLogger({ fields: { component: "cleanup" } });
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
}

function createId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `leg_${Date.now()}_${rand}`;
}
