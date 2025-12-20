import { metrics } from "../ops/metrics";

export interface TokenBucketConfig {
  capacity: number;
  refillPerSecond: number;
}

export interface RateLimiterConfig extends TokenBucketConfig {
  name?: string;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  jitterRatio?: number;
}

export interface RateLimiterState {
  tokens: number;
  capacity: number;
  refillPerSecond: number;
  lastRefillAt: number;
  last429At?: number;
  backoffMs: number;
  cooldownUntil: number;
}

export class TokenBucket {
  private tokens: number;
  private lastRefillAt: number;

  constructor(private readonly config: TokenBucketConfig) {
    this.tokens = config.capacity;
    this.lastRefillAt = Date.now();
  }

  getState(): Pick<RateLimiterState, "tokens" | "capacity" | "refillPerSecond" | "lastRefillAt"> {
    this.refill();
    return {
      tokens: this.tokens,
      capacity: this.config.capacity,
      refillPerSecond: this.config.refillPerSecond,
      lastRefillAt: this.lastRefillAt,
    };
  }

  take(tokens = 1): boolean {
    this.refill();
    if (this.tokens >= tokens) {
      this.tokens -= tokens;
      return true;
    }
    return false;
  }

  async waitForTokens(tokens = 1, signal?: AbortSignal): Promise<void> {
    while (!this.take(tokens)) {
      const deficit = Math.max(tokens - this.tokens, 0);
      const waitMs = Math.ceil((deficit / this.config.refillPerSecond) * 1000);
      await sleep(waitMs, signal);
    }
  }

  private refill() {
    const now = Date.now();
    const elapsedMs = now - this.lastRefillAt;
    if (elapsedMs <= 0) {
      return;
    }
    const refillTokens = (elapsedMs / 1000) * this.config.refillPerSecond;
    this.tokens = Math.min(this.config.capacity, this.tokens + refillTokens);
    this.lastRefillAt = now;
  }
}

export class RateLimiter {
  private bucket: TokenBucket;
  private last429At?: number;
  private backoffMs = 0;
  private cooldownUntil = 0;
  private minBackoffMs: number;
  private maxBackoffMs: number;
  private jitterRatio: number;
  private name: string;

  constructor(config: RateLimiterConfig) {
    this.bucket = new TokenBucket({
      capacity: config.capacity,
      refillPerSecond: config.refillPerSecond,
    });
    this.name = config.name ?? "default";
    this.minBackoffMs = config.minBackoffMs ?? 250;
    this.maxBackoffMs = config.maxBackoffMs ?? 10_000;
    this.jitterRatio = config.jitterRatio ?? 0.2;
  }

  async schedule(tokens = 1, signal?: AbortSignal): Promise<void> {
    await this.waitForCooldown(signal);
    await this.bucket.waitForTokens(tokens, signal);
    this.recordMetrics();
  }

  noteResponse(status: number): void {
    if (status === 429) {
      this.last429At = Date.now();
      this.applyBackoff();
      return;
    }
    if (status >= 500) {
      this.applyBackoff();
      return;
    }
    if (status >= 200 && status < 400) {
      this.resetBackoff();
    }
  }

  noteError(): void {
    this.applyBackoff();
  }

  getState(): RateLimiterState {
    const bucketState = this.bucket.getState();
    return {
      ...bucketState,
      last429At: this.last429At,
      backoffMs: this.backoffMs,
      cooldownUntil: this.cooldownUntil,
    };
  }

  private resetBackoff() {
    this.backoffMs = 0;
    this.cooldownUntil = 0;
  }

  private applyBackoff() {
    const nextBackoff = this.backoffMs === 0 ? this.minBackoffMs : this.backoffMs * 2;
    this.backoffMs = Math.min(nextBackoff, this.maxBackoffMs);
    const jitter = this.backoffMs * this.jitterRatio * Math.random();
    this.cooldownUntil = Date.now() + this.backoffMs + jitter;
    this.recordMetrics();
  }

  private async waitForCooldown(signal?: AbortSignal): Promise<void> {
    const now = Date.now();
    if (now >= this.cooldownUntil) {
      return;
    }
    const waitMs = this.cooldownUntil - now;
    await sleep(waitMs, signal);
  }

  private recordMetrics() {
    const state = this.bucket.getState();
    metrics.setGauge("rate_limiter_tokens", state.tokens, { limiter: this.name });
    metrics.setGauge("rate_limiter_backoff_ms", this.backoffMs, { limiter: this.name });
  }
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, ms);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeout);
        reject(new Error("Sleep aborted"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", onAbort);
        reject(new Error("Sleep aborted"));
      };
      signal.addEventListener("abort", onAbort);
    }
  });
}
