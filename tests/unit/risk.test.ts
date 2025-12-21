import { describe, it, expect } from "vitest";
import {
    RiskLimits,
    RiskContext,
    evaluateRisk,
    canTradeSide,
    skewDirection,
} from "../../src/domain/risk";

const defaultLimits: RiskLimits = {
    maxUsdcExposure: 1000,
    maxSharesPerOrder: 50,
    maxSlippageBps: 100,
    skewMin: 0.5,
    skewMax: 2.0,
};

const defaultState: RiskContext = {
    qYes: 10,
    qNo: 10,
    costTotal: 100,
};

describe("evaluateRisk", () => {
    it("returns ok when all limits are satisfied", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.5,
            size: 10,
            bestAsk: 0.5,
            limits: defaultLimits,
            state: defaultState,
        });
        expect(result.ok).toBe(true);
        expect(result.reasons).toHaveLength(0);
    });

    it("rejects when size exceeds max shares", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.5,
            size: 100, // exceeds maxSharesPerOrder of 50
            bestAsk: 0.5,
            limits: defaultLimits,
            state: defaultState,
        });
        expect(result.ok).toBe(false);
        expect(result.reasons).toContain("size_exceeds_max_shares");
    });

    it("rejects when max exposure would be exceeded", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.5,
            size: 50,
            bestAsk: 0.5,
            limits: defaultLimits,
            state: { qYes: 10, qNo: 10, costTotal: 980 }, // 980 + 25 > 1000
        });
        expect(result.ok).toBe(false);
        expect(result.reasons).toContain("max_exposure_exceeded");
    });

    it("rejects when slippage guard triggers", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.55, // 10% above bestAsk, exceeds 1% maxSlippageBps
            size: 10,
            bestAsk: 0.5,
            limits: defaultLimits,
            state: defaultState,
        });
        expect(result.ok).toBe(false);
        expect(result.reasons).toContain("slippage_guard");
    });

    it("rejects when skew guard triggers", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.5,
            size: 10,
            bestAsk: 0.5,
            limits: defaultLimits,
            state: { qYes: 100, qNo: 10, costTotal: 100 }, // skew ratio = 10, buying more YES
        });
        expect(result.ok).toBe(false);
        expect(result.reasons).toContain("skew_guard");
    });

    it("collects multiple failure reasons", () => {
        const result = evaluateRisk({
            side: "YES",
            price: 0.6,
            size: 100,
            bestAsk: 0.5,
            limits: defaultLimits,
            state: { qYes: 100, qNo: 10, costTotal: 980 },
        });
        expect(result.ok).toBe(false);
        expect(result.reasons.length).toBeGreaterThan(1);
    });
});

describe("canTradeSide", () => {
    it("allows trading when balanced", () => {
        expect(canTradeSide("YES", 10, 10, defaultLimits)).toBe(true);
        expect(canTradeSide("NO", 10, 10, defaultLimits)).toBe(true);
    });

    it("only allows NO when skew ratio > max", () => {
        // qYes=30, qNo=10 -> ratio=3, exceeds skewMax=2
        expect(canTradeSide("YES", 30, 10, defaultLimits)).toBe(false);
        expect(canTradeSide("NO", 30, 10, defaultLimits)).toBe(true);
    });

    it("only allows YES when skew ratio < min", () => {
        // qYes=10, qNo=30 -> ratio=0.33, below skewMin=0.5
        expect(canTradeSide("YES", 10, 30, defaultLimits)).toBe(true);
        expect(canTradeSide("NO", 10, 30, defaultLimits)).toBe(false);
    });
});

describe("skewDirection", () => {
    it("returns balanced when ratio is within bounds", () => {
        expect(skewDirection(10, 10, 0.5, 2.0)).toBe("balanced");
        expect(skewDirection(15, 10, 0.5, 2.0)).toBe("balanced"); // ratio = 1.5
    });

    it("returns yes when skewed toward YES", () => {
        expect(skewDirection(30, 10, 0.5, 2.0)).toBe("yes"); // ratio = 3
    });

    it("returns no when skewed toward NO", () => {
        expect(skewDirection(10, 30, 0.5, 2.0)).toBe("no"); // ratio = 0.33
    });
});
