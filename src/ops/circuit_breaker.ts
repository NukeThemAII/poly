/**
 * Circuit Breaker for error-rate based trading halts
 */

import { createLogger, Logger } from "./logger";

export interface CircuitBreakerOptions {
    name: string;
    errorThreshold?: number;        // Number of errors before opening circuit
    resetTimeoutMs?: number;        // Time to wait before attempting reset
    halfOpenMaxAttempts?: number;   // Attempts allowed in half-open state
    logger?: Logger;
}

export type CircuitState = "closed" | "open" | "half-open";

export class CircuitBreaker {
    private name: string;
    private errorThreshold: number;
    private resetTimeoutMs: number;
    private halfOpenMaxAttempts: number;
    private logger: Logger;

    private state: CircuitState = "closed";
    private errorCount = 0;
    private lastErrorAt = 0;
    private lastOpenedAt = 0;
    private halfOpenAttempts = 0;

    constructor(options: CircuitBreakerOptions) {
        this.name = options.name;
        this.errorThreshold = options.errorThreshold ?? 5;
        this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
        this.halfOpenMaxAttempts = options.halfOpenMaxAttempts ?? 2;
        this.logger = options.logger ?? createLogger({ fields: { component: "circuit_breaker", name: options.name } });
    }

    /**
     * Record a successful operation - resets error count
     */
    recordSuccess(): void {
        if (this.state === "half-open") {
            this.close();
        }
        this.errorCount = 0;
    }

    /**
     * Record a failed operation - may trigger circuit open
     */
    recordError(): void {
        this.errorCount++;
        this.lastErrorAt = Date.now();

        if (this.state === "half-open") {
            this.halfOpenAttempts++;
            if (this.halfOpenAttempts >= this.halfOpenMaxAttempts) {
                this.open();
            }
            return;
        }

        if (this.errorCount >= this.errorThreshold) {
            this.open();
        }
    }

    /**
     * Check if operations should be halted
     */
    shouldHalt(): boolean {
        if (this.state === "open") {
            // Check if we should transition to half-open
            if (Date.now() - this.lastOpenedAt >= this.resetTimeoutMs) {
                this.halfOpen();
                return false; // Allow attempt in half-open
            }
            return true;
        }
        return false;
    }

    /**
     * Get current circuit state
     */
    getState(): CircuitState {
        return this.state;
    }

    /**
     * Get current error count
     */
    getErrorCount(): number {
        return this.errorCount;
    }

    /**
     * Force close the circuit (manual reset)
     */
    forceClose(): void {
        this.close();
        this.logger.info("Circuit force closed");
    }

    private open(): void {
        this.state = "open";
        this.lastOpenedAt = Date.now();
        this.logger.warn("Circuit opened", {
            error_count: this.errorCount,
            threshold: this.errorThreshold,
        });
    }

    private halfOpen(): void {
        this.state = "half-open";
        this.halfOpenAttempts = 0;
        this.logger.info("Circuit half-open, allowing test requests");
    }

    private close(): void {
        this.state = "closed";
        this.errorCount = 0;
        this.halfOpenAttempts = 0;
        this.logger.info("Circuit closed");
    }
}

/**
 * Stale data circuit breaker - trips when data is too old
 */
export class StaleDataBreaker {
    private name: string;
    private maxAgeMs: number;
    private logger: Logger;
    private lastUpdateAt = 0;

    constructor(options: { name: string; maxAgeMs?: number; logger?: Logger }) {
        this.name = options.name;
        this.maxAgeMs = options.maxAgeMs ?? 60_000; // 1 minute default
        this.logger = options.logger ?? createLogger({ fields: { component: "stale_breaker", name: options.name } });
    }

    recordUpdate(): void {
        this.lastUpdateAt = Date.now();
    }

    isStale(): boolean {
        if (this.lastUpdateAt === 0) {
            return false; // No data yet, not stale
        }
        return Date.now() - this.lastUpdateAt > this.maxAgeMs;
    }

    getLastUpdateAge(): number {
        if (this.lastUpdateAt === 0) return 0;
        return Date.now() - this.lastUpdateAt;
    }

    shouldHalt(): boolean {
        const stale = this.isStale();
        if (stale) {
            this.logger.warn("Data is stale, halting", {
                age_ms: this.getLastUpdateAge(),
                max_age_ms: this.maxAgeMs,
            });
        }
        return stale;
    }
}
