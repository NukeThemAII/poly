import { describe, it, expect } from "vitest";
import {
    evaluateGabagoolDecision,
    GabagoolInput,
    GabagoolParams,
} from "../../src/strategies/gabagool";
import { MarketSnapshot, PositionState } from "../../src/domain/types";

const defaultParams: GabagoolParams = {
    lotSizeShares: 10,
    edgeBps: 100, // 1% edge required
    profitBufferUsdc: 1.0,
    maxUsdcExposure: 5000,
    maxSharesPerOrder: 50,
    maxSlippageBps: 25,
    skewMin: 0.5,
    skewMax: 2.0,
};

const balancedState: PositionState = {
    qYes: 10,
    qNo: 10,
    costTotal: 19, // avg pair cost = 1.9 per pair, below $1 parity
};

function createSnapshot(
    bestAskYes: number | null,
    bestAskNo: number | null,
    sizeYes = 100,
    sizeNo = 100
): MarketSnapshot {
    return {
        marketId: "test-market",
        tokenIdYes: "yes-token",
        tokenIdNo: "no-token",
        ts: Date.now(),
        bestAskYes: bestAskYes !== null ? { price: bestAskYes, size: sizeYes } : undefined,
        bestAskNo: bestAskNo !== null ? { price: bestAskNo, size: sizeNo } : undefined,
        bestBidYes: undefined,
        bestBidNo: undefined,
    };
}

describe("evaluateGabagoolDecision", () => {
    it("returns hold when no YES liquidity", () => {
        const input: GabagoolInput = {
            snapshot: createSnapshot(null, 0.45),
            state: balancedState,
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).toBe("hold");
        expect(decision.reason).toContain("no_liquidity");
    });

    it("returns hold when no NO liquidity", () => {
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, null),
            state: balancedState,
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).toBe("hold");
        expect(decision.reason).toContain("no_liquidity");
    });

    it("returns hold when depth insufficient", () => {
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, 0.45, 5, 5), // only 5 shares available, lot size is 10
            state: balancedState,
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).toBe("hold");
        expect(decision.reason).toContain("insufficient_depth");
    });

    it("returns hold when edge not met", () => {
        // YES @ 0.55, NO @ 0.55 -> combined = 1.10, way above $1 threshold
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.55, 0.55),
            state: { qYes: 0, qNo: 0, costTotal: 0 },
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).toBe("hold");
        expect(decision.reason).toContain("edge_not_met");
    });

    it("returns buy action when edge condition met", () => {
        // YES @ 0.45, NO @ 0.45 -> combined = 0.90, below 0.99 threshold
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, 0.45),
            state: { qYes: 0, qNo: 0, costTotal: 0 },
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).not.toBe("hold");
        expect(["buy_yes", "buy_no"]).toContain(decision.action);
        expect(decision.selected).toBeDefined();
    });

    it("holds when profit is already locked", () => {
        // Already have locked profit >= profitBuffer and no improvement possible
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.55, 0.55), // edge not met
            state: { qYes: 100, qNo: 100, costTotal: 95 }, // locked profit = 100 - 95 = 5
            params: { ...defaultParams, profitBufferUsdc: 1.0 },
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.action).toBe("hold");
    });

    it("includes all candidates in decision", () => {
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, 0.45),
            state: balancedState,
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        expect(decision.candidates).toHaveLength(2);
        expect(decision.candidates.map((c) => c.side)).toContain("YES");
        expect(decision.candidates.map((c) => c.side)).toContain("NO");
    });

    it("selects candidate that improves locked profit most", () => {
        // Skewed toward YES, buying NO should be preferred
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, 0.45),
            state: { qYes: 20, qNo: 10, costTotal: 28 },
            params: defaultParams,
        };
        const decision = evaluateGabagoolDecision(input);
        if (decision.action !== "hold") {
            expect(decision.selected?.side).toBe("NO");
        }
    });
});

describe("candidate evaluation", () => {
    it("calculates correct metrics for buy", () => {
        const input: GabagoolInput = {
            snapshot: createSnapshot(0.45, 0.45),
            state: { qYes: 0, qNo: 0, costTotal: 0 },
            params: { ...defaultParams, lotSizeShares: 10 },
        };
        const decision = evaluateGabagoolDecision(input);
        const yesCandidate = decision.candidates.find((c) => c.side === "YES");

        expect(yesCandidate).toBeDefined();
        if (yesCandidate) {
            expect(yesCandidate.size).toBe(10);
            expect(yesCandidate.price).toBe(0.45);
            expect(yesCandidate.notional).toBe(4.5); // 10 * 0.45
        }
    });
});
