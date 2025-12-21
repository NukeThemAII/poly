/**
 * Minimal dashboard test - isolates components to find runtime error
 */
import "dotenv/config";
import { getConfig } from "../src/config/env.js";
import { createLogger } from "../src/ops/logger.js";
import { MarketScanner } from "../src/services/market_scanner.js";

async function main() {
    const logger = createLogger({ fields: { component: "test" } });

    try {
        logger.info("Loading config...");
        const config = getConfig();
        logger.info("Config loaded", {
            autoScan: config.autoScan,
            dryRun: config.dryRun,
            marketId: config.marketId ? "set" : "empty",
        });

        if (config.autoScan) {
            logger.info("Testing market scanner...");
            const scanner = new MarketScanner({
                gammaApiBase: config.gammaApiUrl,
            });
            const market = await scanner.scanForBestMarket();
            if (market) {
                logger.info("Market found!", {
                    question: market.question.substring(0, 50),
                    conditionId: market.conditionId.substring(0, 20),
                });
            } else {
                logger.error("No market found");
            }
        }

        logger.info("Test completed successfully!");
    } catch (error) {
        logger.error("Test failed", {
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
        });
        process.exit(1);
    }
}

main();
