import { createLogger, Logger } from "../ops/logger";
import { RateLimiter } from "./rate_limit";
import { QueryParams, RestClient } from "./clob_rest";

export interface DataApiClientOptions {
  baseUrl: string;
  rateLimiter: RateLimiter;
  defaultHeaders?: Record<string, string>;
  logger?: Logger;
}

export class DataApiClient {
  private client: RestClient;

  constructor(options: DataApiClientOptions) {
    this.client = new RestClient({
      baseUrl: options.baseUrl,
      rateLimiter: options.rateLimiter,
      defaultHeaders: options.defaultHeaders,
      logger: options.logger ?? createLogger({ fields: { component: "data_api" } }),
      clientName: "data_api",
    });
  }

  getPositions(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/positions", query: params, headers });
  }

  getClosedPositions(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/closed-positions", query: params, headers });
  }

  getTrades(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/trades", query: params, headers });
  }
}
