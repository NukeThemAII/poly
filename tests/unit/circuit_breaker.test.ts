import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CircuitBreaker, StaleDataBreaker } from "../../src/ops/circuit_breaker";

describe("CircuitBreaker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens after reaching error threshold", () => {
    const breaker = new CircuitBreaker({ name: "test", errorThreshold: 2, resetTimeoutMs: 1000 });
    breaker.recordError();
    expect(breaker.shouldHalt()).toBe(false);
    breaker.recordError();
    expect(breaker.getState()).toBe("open");
    expect(breaker.shouldHalt()).toBe(true);
  });

  it("transitions to half-open after timeout and closes on success", () => {
    const breaker = new CircuitBreaker({ name: "test", errorThreshold: 1, resetTimeoutMs: 1000 });
    breaker.recordError();
    expect(breaker.getState()).toBe("open");
    expect(breaker.shouldHalt()).toBe(true);

    vi.setSystemTime(new Date("2025-01-01T00:00:02Z"));
    expect(breaker.shouldHalt()).toBe(false);
    expect(breaker.getState()).toBe("half-open");

    breaker.recordSuccess();
    expect(breaker.getState()).toBe("closed");
  });
});

describe("StaleDataBreaker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flags stale data after max age", () => {
    const breaker = new StaleDataBreaker({ name: "ws", maxAgeMs: 1000 });
    breaker.recordUpdate();
    expect(breaker.shouldHalt()).toBe(false);

    vi.setSystemTime(new Date("2025-01-01T00:00:02Z"));
    expect(breaker.shouldHalt()).toBe(true);
  });
});
