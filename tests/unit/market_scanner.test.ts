import { describe, it, expect } from "vitest";

describe("MarketScanner outcome parsing", () => {
    // Test the outcome normalization logic
    const parseOutcomes = (outcomes: string[]): { yesIndex: number; noIndex: number } | null => {
        if (outcomes.length !== 2) {
            return null;
        }
        const normalized = outcomes.map((o) => o.toLowerCase().trim());
        const yesIndex = normalized.indexOf("yes");
        const noIndex = normalized.indexOf("no");
        if (yesIndex === -1 || noIndex === -1) {
            return null;
        }
        return { yesIndex, noIndex };
    };

    it("returns indices for standard Yes/No order", () => {
        const result = parseOutcomes(["Yes", "No"]);
        expect(result).toEqual({ yesIndex: 0, noIndex: 1 });
    });

    it("returns indices for reversed No/Yes order", () => {
        const result = parseOutcomes(["No", "Yes"]);
        expect(result).toEqual({ yesIndex: 1, noIndex: 0 });
    });

    it("handles lowercase outcomes", () => {
        const result = parseOutcomes(["yes", "no"]);
        expect(result).toEqual({ yesIndex: 0, noIndex: 1 });
    });

    it("handles uppercase outcomes", () => {
        const result = parseOutcomes(["YES", "NO"]);
        expect(result).toEqual({ yesIndex: 0, noIndex: 1 });
    });

    it("handles mixed case outcomes", () => {
        const result = parseOutcomes(["yEs", "nO"]);
        expect(result).toEqual({ yesIndex: 0, noIndex: 1 });
    });

    it("handles outcomes with trailing spaces", () => {
        const result = parseOutcomes(["Yes ", " No"]);
        expect(result).toEqual({ yesIndex: 0, noIndex: 1 });
    });

    it("returns null for non-binary markets", () => {
        const result = parseOutcomes(["Yes", "No", "Maybe"]);
        expect(result).toBeNull();
    });

    it("returns null for single outcome", () => {
        const result = parseOutcomes(["Yes"]);
        expect(result).toBeNull();
    });

    it("returns null for invalid outcomes", () => {
        const result = parseOutcomes(["Win", "Lose"]);
        expect(result).toBeNull();
    });

    it("returns null for empty outcomes", () => {
        const result = parseOutcomes([]);
        expect(result).toBeNull();
    });
});

describe("MarketScanner token ID mapping", () => {
    // Simulates the token mapping logic
    const mapTokens = (
        tokenIds: string[],
        yesIndex: number,
        noIndex: number
    ): { tokenIdYes: string; tokenIdNo: string } => {
        return {
            tokenIdYes: tokenIds[yesIndex],
            tokenIdNo: tokenIds[noIndex],
        };
    };

    it("maps tokens for Yes/No order (Yes=0, No=1)", () => {
        const result = mapTokens(["token_A", "token_B"], 0, 1);
        expect(result).toEqual({ tokenIdYes: "token_A", tokenIdNo: "token_B" });
    });

    it("maps tokens for No/Yes order (Yes=1, No=0)", () => {
        const result = mapTokens(["token_A", "token_B"], 1, 0);
        expect(result).toEqual({ tokenIdYes: "token_B", tokenIdNo: "token_A" });
    });
});

describe("MarketScanner filtering criteria", () => {
    const shouldIncludeMarket = (
        market: {
            enableOrderBook: boolean;
            acceptingOrders: boolean;
            negRisk: boolean;
            liquidity: number;
            volume24hr: number;
            spread: number;
        },
        minLiquidity = 10000,
        minVolume24hr = 1000,
        maxSpread = 0.05
    ): boolean => {
        if (!market.enableOrderBook || !market.acceptingOrders) {
            return false;
        }
        if (market.negRisk) {
            return false;
        }
        if (market.liquidity < minLiquidity) {
            return false;
        }
        if (market.volume24hr < minVolume24hr) {
            return false;
        }
        if (market.spread > maxSpread) {
            return false;
        }
        return true;
    };

    it("includes market meeting all criteria", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: true,
            negRisk: false,
            liquidity: 50000,
            volume24hr: 5000,
            spread: 0.02,
        });
        expect(result).toBe(true);
    });

    it("excludes market without order book", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: false,
            acceptingOrders: true,
            negRisk: false,
            liquidity: 50000,
            volume24hr: 5000,
            spread: 0.02,
        });
        expect(result).toBe(false);
    });

    it("excludes market not accepting orders", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: false,
            negRisk: false,
            liquidity: 50000,
            volume24hr: 5000,
            spread: 0.02,
        });
        expect(result).toBe(false);
    });

    it("excludes neg-risk markets", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: true,
            negRisk: true,
            liquidity: 50000,
            volume24hr: 5000,
            spread: 0.02,
        });
        expect(result).toBe(false);
    });

    it("excludes markets with low liquidity", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: true,
            negRisk: false,
            liquidity: 5000,
            volume24hr: 5000,
            spread: 0.02,
        });
        expect(result).toBe(false);
    });

    it("excludes markets with low volume", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: true,
            negRisk: false,
            liquidity: 50000,
            volume24hr: 500,
            spread: 0.02,
        });
        expect(result).toBe(false);
    });

    it("excludes markets with high spread", () => {
        const result = shouldIncludeMarket({
            enableOrderBook: true,
            acceptingOrders: true,
            negRisk: false,
            liquidity: 50000,
            volume24hr: 5000,
            spread: 0.10,
        });
        expect(result).toBe(false);
    });
});
