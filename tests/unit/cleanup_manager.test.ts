import { describe, it, expect } from "vitest";
import { CleanupManager } from "../../src/services/cleanup_manager";
import { createInitialState, InMemoryStateStore } from "../../src/services/state_store";

describe("CleanupManager", () => {
  it("records unwind action for partial fill", () => {
    const store = new InMemoryStateStore(createInitialState());
    const manager = new CleanupManager({
      store,
      mode: "unwind",
      timeoutMs: 1000,
      unwindMaxLossUsdc: 5,
    });

    const incident = manager.recordPartialFill(
      { side: "YES", size: 10, price: 0.45, orderId: "ord-1" },
      { bestBidYes: 0.44, bestBidNo: 0.55 },
    );

    expect(incident.missingSide).toBe("NO");
    expect(incident.actions).toHaveLength(1);
    expect(incident.actions[0].type).toBe("unwind");
    expect(incident.actions[0].side).toBe("YES");
    expect(incident.actions[0].limitPrice).toBe(0.44);
  });

  it("records chase action for partial fill", () => {
    const store = new InMemoryStateStore(createInitialState());
    const manager = new CleanupManager({
      store,
      mode: "chase",
      timeoutMs: 1000,
      unwindMaxLossUsdc: 5,
    });

    const incident = manager.recordPartialFill(
      { side: "YES", size: 10, price: 0.45, orderId: "ord-2" },
      { bestAskNo: 0.56 },
    );

    expect(incident.missingSide).toBe("NO");
    expect(incident.actions).toHaveLength(1);
    expect(incident.actions[0].type).toBe("chase");
    expect(incident.actions[0].side).toBe("NO");
    expect(incident.actions[0].limitPrice).toBe(0.56);
  });

  it("executes cleanup and marks incident resolved", async () => {
    const store = new InMemoryStateStore(createInitialState());
    const manager = new CleanupManager({
      store,
      mode: "unwind",
      timeoutMs: 1000,
      unwindMaxLossUsdc: 5,
      executor: {
        executeAction: async () => ({ success: true, orderId: "cleanup-1" }),
      },
    });

    const incident = manager.recordPartialFill(
      { side: "YES", size: 5, price: 0.4, orderId: "ord-3" },
      { bestBidYes: 0.39 },
    );

    await manager.executeCleanup(incident);
    const stored = store.getState().orders.leggingIncidents[0] as { status?: string; notes?: string };
    expect(stored.status).toBe("resolved");
    expect(stored.notes).toContain("cleanup-1");
  });

  it("marks incidents failed on timeout", async () => {
    const store = new InMemoryStateStore(createInitialState());
    const manager = new CleanupManager({
      store,
      mode: "unwind",
      timeoutMs: 10,
      unwindMaxLossUsdc: 5,
    });

    store.update((draft) => {
      draft.orders.leggingIncidents.push({
        id: "leg-timeout",
        ts: new Date(Date.now() - 60_000).toISOString(),
        status: "pending",
        mode: "unwind",
        filledLeg: { side: "YES", size: 1, price: 0.4 },
        missingSide: "NO",
        actions: [],
      });
    });

    await manager.processPendingIncidents();
    const stored = store.getState().orders.leggingIncidents[0] as { status?: string; notes?: string };
    expect(stored.status).toBe("failed");
    expect(stored.notes).toBe("timeout");
  });
});
