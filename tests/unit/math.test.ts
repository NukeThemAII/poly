import { describe, it, expect } from "vitest";
import {
  TINY,
  bpsToDecimal,
  clamp,
  calcPairedQty,
  calcAvgPairCost,
  calcLockedProfit,
  calcSkewRatio,
} from "../../src/domain/math";

describe("bpsToDecimal", () => {
  it("converts 100 bps to 0.01", () => {
    expect(bpsToDecimal(100)).toBe(0.01);
  });

  it("converts 0 bps to 0", () => {
    expect(bpsToDecimal(0)).toBe(0);
  });

  it("converts 10000 bps to 1", () => {
    expect(bpsToDecimal(10_000)).toBe(1);
  });
});

describe("clamp", () => {
  it("returns value when within range", () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });

  it("returns min when value below range", () => {
    expect(clamp(-5, 0, 10)).toBe(0);
  });

  it("returns max when value above range", () => {
    expect(clamp(15, 0, 10)).toBe(10);
  });
});

describe("calcPairedQty", () => {
  it("returns min of qYes and qNo", () => {
    expect(calcPairedQty(10, 5)).toBe(5);
    expect(calcPairedQty(5, 10)).toBe(5);
    expect(calcPairedQty(10, 10)).toBe(10);
  });

  it("returns 0 when one side is 0", () => {
    expect(calcPairedQty(10, 0)).toBe(0);
    expect(calcPairedQty(0, 10)).toBe(0);
  });
});

describe("calcAvgPairCost", () => {
  it("calculates average pair cost correctly", () => {
    expect(calcAvgPairCost(100, 10)).toBe(10);
    expect(calcAvgPairCost(50, 5)).toBe(10);
  });

  it("uses TINY denominator when pairedQty is 0", () => {
    const result = calcAvgPairCost(100, 0);
    expect(result).toBe(100 / TINY);
  });

  it("returns 0 when costTotal is 0", () => {
    expect(calcAvgPairCost(0, 10)).toBe(0);
  });
});

describe("calcLockedProfit", () => {
  it("returns positive profit when cost < payout", () => {
    // 10 paired shares, payout = $10, cost = $9.50 -> profit = $0.50
    expect(calcLockedProfit(10, 10, 9.5)).toBe(0.5);
  });

  it("returns negative when cost > payout", () => {
    // 10 paired shares, payout = $10, cost = $10.50 -> profit = -$0.50
    expect(calcLockedProfit(10, 10, 10.5)).toBe(-0.5);
  });

  it("returns zero when cost equals payout", () => {
    expect(calcLockedProfit(10, 10, 10)).toBe(0);
  });

  it("uses min of qYes/qNo for payout calculation", () => {
    // 10 YES, 5 NO -> paired = 5, payout = $5
    expect(calcLockedProfit(10, 5, 4.5)).toBe(0.5);
  });
});

describe("calcSkewRatio", () => {
  it("returns 1 when both sides are 0", () => {
    expect(calcSkewRatio(0, 0)).toBe(1);
  });

  it("returns Infinity when qNo is 0 and qYes > 0", () => {
    expect(calcSkewRatio(10, 0)).toBe(Number.POSITIVE_INFINITY);
  });

  it("returns correct ratio for normal values", () => {
    expect(calcSkewRatio(10, 10)).toBe(1);
    expect(calcSkewRatio(10, 5)).toBe(2);
    expect(calcSkewRatio(5, 10)).toBe(0.5);
  });
});
