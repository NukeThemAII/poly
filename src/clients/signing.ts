import { createLogger, Logger } from "../ops/logger";
import { SigningBackend } from "../config/schema";

export type OrderToSign = Record<string, unknown>;

export interface SignedOrder {
  signature: string;
  order: OrderToSign;
  payload?: Record<string, unknown>;
}

export interface SigningClient {
  getAddress(): Promise<string>;
  getChainId(): Promise<number>;
  getNonce(): Promise<number>;
  signOrder(order: OrderToSign): Promise<SignedOrder>;
}

export interface SdkClientLike {
  signOrder(order: OrderToSign): Promise<SignedOrder>;
  getAddress?(): Promise<string>;
  getChainId?(): Promise<number>;
  getNonce?(): Promise<number>;
}

export interface SigningClientOptions {
  backend: SigningBackend;
  sdkClient?: SdkClientLike;
  logger?: Logger;
}

export function createSigningClient(options: SigningClientOptions): SigningClient {
  if (options.backend === "raw") {
    throw new Error("Raw signing backend is not supported. Use the official SDK.");
  }
  if (!options.sdkClient) {
    throw new Error("SDK client is required for signing backend 'sdk'.");
  }
  return new SdkSigningClient(options.sdkClient, options.logger);
}

class SdkSigningClient implements SigningClient {
  private sdk: SdkClientLike;
  private logger: Logger;

  constructor(sdk: SdkClientLike, logger?: Logger) {
    this.sdk = sdk;
    this.logger = logger ?? createLogger({ fields: { component: "signing" } });
  }

  async getAddress(): Promise<string> {
    if (!this.sdk.getAddress) {
      throw new Error("SDK client does not expose getAddress().");
    }
    return this.sdk.getAddress();
  }

  async getChainId(): Promise<number> {
    if (!this.sdk.getChainId) {
      throw new Error("SDK client does not expose getChainId().");
    }
    return this.sdk.getChainId();
  }

  async getNonce(): Promise<number> {
    if (!this.sdk.getNonce) {
      throw new Error("SDK client does not expose getNonce().");
    }
    return this.sdk.getNonce();
  }

  async signOrder(order: OrderToSign): Promise<SignedOrder> {
    try {
      return await this.sdk.signOrder(order);
    } catch (error) {
      this.logger.warn("Order signing failed", { err: error instanceof Error ? error : undefined });
      throw error;
    }
  }
}
