/**
 * Market Scanner Service
 * Auto-discovers and selects active binary markets from Polymarket
 */

import { createLogger, Logger } from "../ops/logger";

export interface GammaMarket {
    id: string;
    question: string;
    conditionId: string;
    slug: string;
    description: string;
    outcomes: string; // JSON array string
    outcomePrices: string; // JSON array string
    volume: string;
    liquidity: string;
    active: boolean;
    closed: boolean;
    enableOrderBook: boolean;
    acceptingOrders: boolean;
    clobTokenIds: string; // JSON array string "[yesTokenId, noTokenId]"
    spread?: number;
    bestBid?: number;
    bestAsk?: number;
    volume24hr?: number;
    negRisk: boolean;
}

export interface ParsedMarket {
    id: string;
    question: string;
    conditionId: string;
    slug: string;
    tokenIdYes: string;
    tokenIdNo: string;
    priceYes: number;
    priceNo: number;
    volume: number;
    liquidity: number;
    spread: number;
    bestBid: number;
    bestAsk: number;
    volume24hr: number;
}

export interface MarketScannerOptions {
    gammaApiBase?: string;
    minLiquidity?: number;
    minVolume24hr?: number;
    maxSpread?: number;
    logger?: Logger;
}

const GAMMA_API_BASE = "https://gamma-api.polymarket.com";

export class MarketScanner {
    private readonly baseUrl: string;
    private readonly minLiquidity: number;
    private readonly minVolume24hr: number;
    private readonly maxSpread: number;
    private readonly logger: Logger;

    constructor(options: MarketScannerOptions = {}) {
        this.baseUrl = options.gammaApiBase ?? GAMMA_API_BASE;
        this.minLiquidity = options.minLiquidity ?? 10000; // $10k min liquidity
        this.minVolume24hr = options.minVolume24hr ?? 1000; // $1k min 24h volume
        this.maxSpread = options.maxSpread ?? 0.05; // 5% max spread
        this.logger = options.logger ?? createLogger({ fields: { component: "market_scanner" } });
    }

    /**
     * Fetch active binary markets from Polymarket Gamma API
     */
    async fetchActiveMarkets(limit = 50): Promise<GammaMarket[]> {
        const url = `${this.baseUrl}/markets?closed=false&active=true&limit=${limit}`;
        this.logger.info("Fetching active markets", { url });

        try {
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`Gamma API error: ${response.status} ${response.statusText}`);
            }
            const markets: GammaMarket[] = await response.json();
            this.logger.info("Fetched markets", { count: markets.length });
            return markets;
        } catch (error) {
            this.logger.error("Failed to fetch markets", { error: String(error) });
            throw error;
        }
    }

    /**
     * Filter markets suitable for Gabagool strategy
     */
    filterForGabagool(markets: GammaMarket[]): ParsedMarket[] {
        const suitable: ParsedMarket[] = [];

        for (const market of markets) {
            // Must have order book enabled and accepting orders
            if (!market.enableOrderBook || !market.acceptingOrders) {
                continue;
            }

            // Must be binary (Yes/No) market, not neg-risk multi-outcome
            if (market.negRisk) {
                continue;
            }

            // Parse outcomes to verify it's binary and map YES/NO ordering
            let outcomes: string[];
            try {
                outcomes = JSON.parse(market.outcomes);
                if (outcomes.length !== 2) {
                    continue;
                }
            } catch {
                continue;
            }

            const normalizedOutcomes = outcomes.map((outcome) => outcome.toLowerCase().trim());
            const yesIndex = normalizedOutcomes.indexOf("yes");
            const noIndex = normalizedOutcomes.indexOf("no");
            if (yesIndex === -1 || noIndex === -1) {
                continue;
            }

            // Parse token IDs
            let tokenIds: string[];
            try {
                tokenIds = JSON.parse(market.clobTokenIds);
                if (tokenIds.length !== outcomes.length) {
                    continue;
                }
            } catch {
                continue;
            }

            // Parse prices
            let prices: string[];
            try {
                prices = JSON.parse(market.outcomePrices);
                if (prices.length !== outcomes.length) {
                    continue;
                }
            } catch {
                continue;
            }

            const liquidity = parseFloat(market.liquidity);
            const volume24hr = parseFloat(String(market.volume24hr ?? 0));
            const spread = market.spread ?? 0.1;

            // Apply filters
            if (liquidity < this.minLiquidity) {
                continue;
            }
            if (volume24hr < this.minVolume24hr) {
                continue;
            }
            if (spread > this.maxSpread) {
                continue;
            }

            suitable.push({
                id: market.id,
                question: market.question,
                conditionId: market.conditionId,
                slug: market.slug,
                tokenIdYes: tokenIds[yesIndex],
                tokenIdNo: tokenIds[noIndex],
                priceYes: parseFloat(prices[yesIndex]),
                priceNo: parseFloat(prices[noIndex]),
                volume: parseFloat(market.volume),
                liquidity,
                spread,
                bestBid: market.bestBid ?? 0,
                bestAsk: market.bestAsk ?? 0,
                volume24hr,
            });
        }

        return suitable;
    }

    /**
     * Select best market for trading based on spread and liquidity
     */
    selectBestMarket(markets: ParsedMarket[]): ParsedMarket | null {
        if (markets.length === 0) {
            return null;
        }

        // Sort by spread (ascending) then liquidity (descending)
        const sorted = [...markets].sort((a, b) => {
            const spreadDiff = a.spread - b.spread;
            if (Math.abs(spreadDiff) > 0.001) {
                return spreadDiff;
            }
            return b.liquidity - a.liquidity;
        });

        return sorted[0];
    }

    /**
     * Scan for the best available market
     */
    async scanForBestMarket(): Promise<ParsedMarket | null> {
        const markets = await this.fetchActiveMarkets(100);
        const suitable = this.filterForGabagool(markets);

        this.logger.info("Scan complete", {
            total: markets.length,
            suitable: suitable.length,
        });

        const best = this.selectBestMarket(suitable);
        if (best) {
            this.logger.info("Selected market", {
                question: best.question.substring(0, 50),
                liquidity: best.liquidity,
                spread: best.spread,
            });
        }

        return best;
    }

    /**
     * Get all suitable markets for rotation
     */
    async getAllSuitableMarkets(): Promise<ParsedMarket[]> {
        const markets = await this.fetchActiveMarkets(100);
        return this.filterForGabagool(markets);
    }
}
