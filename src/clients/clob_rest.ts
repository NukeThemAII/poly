import { metrics } from "../ops/metrics";
import { createLogger, Logger } from "../ops/logger";
import { RateLimiter } from "./rate_limit";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type QueryValue = string | number | boolean;
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

export interface RestRequestOptions {
  method?: HttpMethod;
  path: string;
  query?: QueryParams;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface RestClientOptions {
  baseUrl: string;
  rateLimiter: RateLimiter;
  defaultHeaders?: Record<string, string>;
  logger?: Logger;
  clientName?: string;
}

export class RestError extends Error {
  status: number;
  url: string;
  body: unknown;

  constructor(status: number, url: string, body: unknown) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export class RestClient {
  private baseUrl: string;
  private rateLimiter: RateLimiter;
  private defaultHeaders: Record<string, string>;
  private logger: Logger;
  private clientName: string;

  constructor(options: RestClientOptions) {
    this.baseUrl = options.baseUrl;
    this.rateLimiter = options.rateLimiter;
    this.defaultHeaders = options.defaultHeaders ?? {};
    this.logger = options.logger ?? createLogger({ fields: { component: "rest_client" } });
    this.clientName = options.clientName ?? "rest";
  }

  async request<T = unknown>(options: RestRequestOptions): Promise<T> {
    const method = options.method ?? "GET";
    const url = buildUrl(this.baseUrl, options.path, options.query);

    await this.rateLimiter.schedule(1, options.signal);

    const start = Date.now();
    try {
      const response = await fetch(url, {
        method,
        headers: {
          accept: "application/json",
          ...this.defaultHeaders,
          ...options.headers,
          ...(options.body ? { "content-type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: options.signal,
      });

      const latencyMs = Date.now() - start;
      metrics.incrementCounter("api_requests_total", {
        family: this.clientName,
        method,
      });
      metrics.observeHistogram("api_request_latency_ms", latencyMs, {
        family: this.clientName,
      });

      this.rateLimiter.noteResponse(response.status);

      const responseBody = await parseBody(response);

      if (!response.ok) {
        metrics.incrementCounter("api_errors_total", {
          family: this.clientName,
          method,
          status: String(response.status),
        });
        throw new RestError(response.status, url, responseBody);
      }

      return responseBody as T;
    } catch (error) {
      if (!(error instanceof RestError)) {
        this.rateLimiter.noteError();
        metrics.incrementCounter("api_errors_total", {
          family: this.clientName,
          method,
          status: "network",
        });
      }
      this.logger.warn("REST request failed", {
        url,
        method,
        err: error instanceof Error ? error : undefined,
      });
      throw error;
    }
  }
}

export interface CLOBRestClientOptions {
  baseUrl: string;
  rateLimiter: RateLimiter;
  defaultHeaders?: Record<string, string>;
  logger?: Logger;
}

export class CLOBRestClient {
  private client: RestClient;

  constructor(options: CLOBRestClientOptions) {
    this.client = new RestClient({
      baseUrl: options.baseUrl,
      rateLimiter: options.rateLimiter,
      defaultHeaders: options.defaultHeaders,
      logger: options.logger ?? createLogger({ fields: { component: "clob_rest" } }),
      clientName: "clob_rest",
    });
  }

  getBook(params: QueryParams) {
    return this.client.request({ path: "/book", query: params });
  }

  getBooks(params: QueryParams) {
    return this.client.request({ path: "/books", query: params });
  }

  getPrice(params: QueryParams) {
    return this.client.request({ path: "/price", query: params });
  }

  getPrices(params: QueryParams) {
    return this.client.request({ path: "/prices", query: params });
  }

  getMidprice(params: QueryParams) {
    return this.client.request({ path: "/midprice", query: params });
  }

  getMidprices(params: QueryParams) {
    return this.client.request({ path: "/midprices", query: params });
  }

  createOrder(payload: Record<string, unknown>, headers?: Record<string, string>) {
    return this.client.request({ method: "POST", path: "/order", body: payload, headers });
  }

  createOrders(payload: Record<string, unknown>, headers?: Record<string, string>) {
    return this.client.request({ method: "POST", path: "/orders", body: payload, headers });
  }

  cancelOrder(payload: Record<string, unknown>, headers?: Record<string, string>) {
    return this.client.request({ method: "DELETE", path: "/order", body: payload, headers });
  }

  cancelOrders(payload: Record<string, unknown>, headers?: Record<string, string>) {
    return this.client.request({ method: "DELETE", path: "/orders", body: payload, headers });
  }

  cancelAll(headers?: Record<string, string>) {
    return this.client.request({ method: "DELETE", path: "/cancel-all", headers });
  }

  cancelMarketOrders(payload: Record<string, unknown>, headers?: Record<string, string>) {
    return this.client.request({ method: "DELETE", path: "/cancel-market-orders", body: payload, headers });
  }

  getOrders(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/orders", query: params, headers });
  }

  getOrder(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/order", query: params, headers });
  }

  getTrades(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/trades", query: params, headers });
  }

  getNotifications(params: QueryParams, headers?: Record<string, string>) {
    return this.client.request({ path: "/notifications", query: params, headers });
  }
}

function buildUrl(baseUrl: string, path: string, query?: QueryParams): string {
  const trimmedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${trimmedBase}${normalizedPath}`;
  if (!query || Object.keys(query).length === 0) {
    return url;
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        params.append(key, String(item));
      }
    } else {
      params.append(key, String(value));
    }
  }
  return `${url}?${params.toString()}`;
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
