/**
 * Test script for market scanner - standalone, no local imports
 */

interface GammaMarket {
    id: string;
    question: string;
    conditionId: string;
    slug: string;
    outcomes: string;
    outcomePrices: string;
    volume: string;
    liquidity: string;
    active: boolean;
    closed: boolean;
    enableOrderBook: boolean;
    acceptingOrders: boolean;
    clobTokenIds: string;
    spread?: number;
    volume24hr?: number;
    negRisk: boolean;
}

async function main() {
    console.log("Fetching active markets from Polymarket Gamma API...\n");

    const response = await fetch(
        "https://gamma-api.polymarket.com/markets?closed=false&active=true&limit=50"
    );

    if (!response.ok) {
        console.error(`API error: ${response.status} ${response.statusText}`);
        process.exit(1);
    }

    const markets: GammaMarket[] = await response.json();
    console.log(`Total markets fetched: ${markets.length}\n`);

    // Filter for suitable binary markets
    const suitable: Array<{
        question: string;
        conditionId: string;
        tokenIdYes: string;
        tokenIdNo: string;
        liquidity: number;
        spread: number;
        volume24hr: number;
    }> = [];

    for (const market of markets) {
        // Must have order book enabled
        if (!market.enableOrderBook || !market.acceptingOrders) continue;
        if (market.negRisk) continue;

        try {
            const outcomes: string[] = JSON.parse(market.outcomes);
            if (outcomes.length !== 2 || !outcomes.includes("Yes") || !outcomes.includes("No")) continue;

            const tokenIds: string[] = JSON.parse(market.clobTokenIds);
            if (tokenIds.length !== 2) continue;

            const liquidity = parseFloat(market.liquidity);
            const spread = market.spread ?? 0.1;
            const volume24hr = market.volume24hr ?? 0;

            // Apply filters: min $10k liquidity, min $1k 24h vol, max 5% spread
            if (liquidity < 10000) continue;
            if (volume24hr < 1000) continue;
            if (spread > 0.05) continue;

            suitable.push({
                question: market.question,
                conditionId: market.conditionId,
                tokenIdYes: tokenIds[0],
                tokenIdNo: tokenIds[1],
                liquidity,
                spread,
                volume24hr,
            });
        } catch {
            continue;
        }
    }

    console.log(`Suitable markets for Gabagool: ${suitable.length}\n`);

    if (suitable.length === 0) {
        console.log("No suitable markets found!");
        process.exit(0);
    }

    // Sort by spread (ascending)
    suitable.sort((a, b) => a.spread - b.spread);

    // Show top 5
    console.log("=== Top 5 Markets by Spread ===\n");
    for (let i = 0; i < Math.min(5, suitable.length); i++) {
        const m = suitable[i];
        console.log(`${i + 1}. ${m.question.substring(0, 60)}...`);
        console.log(`   Liquidity: $${m.liquidity.toLocaleString()}`);
        console.log(`   Spread: ${(m.spread * 100).toFixed(2)}%`);
        console.log(`   24h Volume: $${m.volume24hr.toLocaleString()}`);
        console.log("");
    }

    // Show .env values for best market
    const best = suitable[0];
    console.log("=== .env Configuration for Best Market ===\n");
    console.log(`MARKET_ID=${best.conditionId}`);
    console.log(`TOKEN_ID_YES=${best.tokenIdYes}`);
    console.log(`TOKEN_ID_NO=${best.tokenIdNo}`);
}

main().catch((err) => {
    console.error("Error:", err);
    process.exit(1);
});
