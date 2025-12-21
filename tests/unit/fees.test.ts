import { describe, it, expect } from "vitest";
import {
    FeeModel,
    DEFAULT_FEES,
    estimateTakerFee,
    estimateMakerFee,
} from "../../src/domain/fees";

describe("DEFAULT_FEES", () => {
    it("has zero fees by default", () => {
        expect(DEFAULT_FEES.makerBps).toBe(0);
        expect(DEFAULT_FEES.takerBps).toBe(0);
        expect(DEFAULT_FEES.flatFeeUsdc).toBe(0);
    });
});

describe("estimateTakerFee", () => {
    it("returns 0 with default fees", () => {
        expect(estimateTakerFee(100)).toBe(0);
        expect(estimateTakerFee(1000)).toBe(0);
    });

    it("calculates fee correctly with taker bps", () => {
        const fees: FeeModel = { makerBps: 0, takerBps: 100, flatFeeUsdc: 0 };
        // 100 bps = 1%, so 1% of 100 = 1
        expect(estimateTakerFee(100, fees)).toBe(1);
        expect(estimateTakerFee(1000, fees)).toBe(10);
    });

    it("includes flat fee", () => {
        const fees: FeeModel = { makerBps: 0, takerBps: 0, flatFeeUsdc: 0.5 };
        expect(estimateTakerFee(100, fees)).toBe(0.5);
    });

    it("combines bps and flat fee", () => {
        const fees: FeeModel = { makerBps: 0, takerBps: 100, flatFeeUsdc: 0.5 };
        // 1% of 100 = 1, plus flat 0.5 = 1.5
        expect(estimateTakerFee(100, fees)).toBe(1.5);
    });
});

describe("estimateMakerFee", () => {
    it("returns 0 with default fees", () => {
        expect(estimateMakerFee(100)).toBe(0);
    });

    it("calculates fee correctly with maker bps", () => {
        const fees: FeeModel = { makerBps: 50, takerBps: 100, flatFeeUsdc: 0 };
        // 50 bps = 0.5%, so 0.5% of 100 = 0.5
        expect(estimateMakerFee(100, fees)).toBe(0.5);
    });

    it("includes flat fee", () => {
        const fees: FeeModel = { makerBps: 50, takerBps: 0, flatFeeUsdc: 0.25 };
        // 0.5% of 100 = 0.5, plus flat 0.25 = 0.75
        expect(estimateMakerFee(100, fees)).toBe(0.75);
    });
});
