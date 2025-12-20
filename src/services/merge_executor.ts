import { MergeExecutionResult, MergeExecutor } from "./merge_recycler";
import { createLogger, Logger } from "../ops/logger";

export interface MergeSdkClient {
  merge?: (shares: number) => Promise<unknown>;
  mergePositions?: (shares: number) => Promise<unknown>;
}

export interface MergeExecutorOptions {
  sdk: MergeSdkClient;
  logger?: Logger;
}

export class SdkMergeExecutor implements MergeExecutor {
  private sdk: MergeSdkClient;
  private logger: Logger;

  constructor(options: MergeExecutorOptions) {
    this.sdk = options.sdk;
    this.logger = options.logger ?? createLogger({ fields: { component: "merge_executor" } });
  }

  async execute(mergeableShares: number): Promise<MergeExecutionResult> {
    const handler = this.sdk.merge ?? this.sdk.mergePositions;
    if (!handler) {
      throw new Error("Merge SDK does not expose merge().");
    }
    const response = await handler(mergeableShares);
    return {
      txHash: extractString(response, ["txHash", "transaction_hash", "hash"]),
      gasUsed: extractNumber(response, ["gasUsed", "gas_used"]),
      amountRecycled: extractNumber(response, ["amount", "recycled", "amountRecycled"]),
    };
  }
}

function extractString(response: unknown, keys: string[]): string | undefined {
  if (!response || typeof response !== "object") {
    return undefined;
  }
  const obj = response as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function extractNumber(response: unknown, keys: string[]): number | undefined {
  if (!response || typeof response !== "object") {
    return undefined;
  }
  const obj = response as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}
