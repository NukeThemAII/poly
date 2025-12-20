import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { Config } from "../config/schema";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";
import { InMemoryStateStore } from "../services/state_store";

export interface DashboardAuthConfig {
  mode: "off" | "basic";
  user?: string;
  pass?: string;
}

export interface DashboardApiOptions {
  bind: string;
  port: number;
  store: InMemoryStateStore;
  config?: Config;
  auth?: DashboardAuthConfig;
  logger?: Logger;
}

export class DashboardApi {
  private bind: string;
  private port: number;
  private store: InMemoryStateStore;
  private config?: Config;
  private auth: DashboardAuthConfig;
  private logger: Logger;
  private server?: Server;
  private sseClients = new Set<ServerResponse>();
  private unsubscribe?: () => void;

  constructor(options: DashboardApiOptions) {
    this.bind = options.bind;
    this.port = options.port;
    this.store = options.store;
    this.config = options.config;
    this.auth = options.auth ?? { mode: "off" };
    this.logger = options.logger ?? createLogger({ fields: { component: "dashboard_api" } });
  }

  start(): Promise<void> {
    if (this.server) {
      return Promise.resolve();
    }

    this.server = createServer((req, res) => this.route(req, res));
    this.unsubscribe = this.store.subscribe((state) => {
      const payload = JSON.stringify(state);
      for (const client of this.sseClients) {
        sendSse(client, "state", payload);
      }
    });

    return new Promise((resolve) => {
      this.server?.listen(this.port, this.bind, () => {
        this.logger.info("Dashboard API listening", { bind: this.bind, port: this.port });
        resolve();
      });
    });
  }

  getServer(): Server | undefined {
    return this.server;
  }

  stop(): Promise<void> {
    if (!this.server) {
      return Promise.resolve();
    }
    for (const client of this.sseClients) {
      client.end();
    }
    this.sseClients.clear();
    this.unsubscribe?.();
    const server = this.server;
    this.server = undefined;
    return new Promise((resolve) => {
      server.close(() => {
        this.logger.info("Dashboard API stopped");
        resolve();
      });
    });
  }

  private route(req: IncomingMessage, res: ServerResponse): void {
    const url = parseUrl(req.url ?? "/");
    if (!authorize(req, res, this.auth)) {
      return;
    }

    if (req.method === "GET" && url.pathname === "/healthz") {
      return json(res, 200, { status: "ok", ts: new Date().toISOString() });
    }

    if (req.method === "GET" && url.pathname === "/state") {
      return json(res, 200, this.store.getState());
    }

    if (req.method === "GET" && url.pathname === "/metrics") {
      return json(res, 200, metrics.snapshot());
    }

    if (req.method === "GET" && url.pathname === "/config") {
      return json(res, 200, sanitizeConfig(this.config));
    }

    if (req.method === "GET" && url.pathname === "/events") {
      return this.handleSse(req, res);
    }

    json(res, 404, { error: "not_found" });
  }

  private handleSse(_req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write("retry: 1000\n\n");

    this.sseClients.add(res);
    sendSse(res, "state", JSON.stringify(this.store.getState()));

    res.on("close", () => {
      this.sseClients.delete(res);
    });
  }
}

function authorize(req: IncomingMessage, res: ServerResponse, auth: DashboardAuthConfig): boolean {
  if (auth.mode !== "basic") {
    return true;
  }
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Basic ")) {
    unauthorized(res);
    return false;
  }
  const decoded = Buffer.from(header.replace("Basic ", ""), "base64").toString("utf8");
  const [user, pass] = decoded.split(":");
  if (user === auth.user && pass === auth.pass) {
    return true;
  }
  unauthorized(res);
  return false;
}

function unauthorized(res: ServerResponse): void {
  res.statusCode = 401;
  res.setHeader("WWW-Authenticate", "Basic");
  res.end("Unauthorized");
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

function parseUrl(path: string): URL {
  return new URL(path, "http://localhost");
}

function sendSse(res: ServerResponse, event: string, data: string): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${data}\n\n`);
}

function sanitizeConfig(config?: Config): Record<string, unknown> {
  if (!config) {
    return {};
  }
  const {
    polymarketApiKey,
    polymarketPrivateKey,
    dashboardBasicPass,
    ...safe
  } = config;
  return safe;
}
