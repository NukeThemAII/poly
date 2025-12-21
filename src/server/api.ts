import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { readFile, writeFile } from "fs/promises";
import path from "path";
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

    if (req.method === "GET" && this.maybeServeStatic(url.pathname, res)) {
      return;
    }

    if (req.method === "POST" && url.pathname === "/admin/kill-switch") {
      void this.handleKillSwitch(req, res);
      return;
    }

    if (req.method === "GET" && url.pathname === "/healthz") {
      const state = this.store.getState();
      const breakers = state.health.circuitBreakers ?? {};
      const degraded = Object.values(breakers).some((breaker) => {
        if (!breaker || !breaker.state) {
          return false;
        }
        return breaker.state !== "closed" && breaker.state !== "ok";
      });
      return json(res, 200, {
        status: degraded ? "degraded" : "ok",
        ts: new Date().toISOString(),
        ws: state.health.wsConnected,
        errors: state.health.errors,
        circuit_breakers: breakers,
      });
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

  private async handleKillSwitch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!authorizeAdmin(req, res, this.auth)) {
      return;
    }
    const killPath = this.config?.killSwitchFile;
    if (!killPath) {
      json(res, 400, { error: "kill_switch_path_missing" });
      return;
    }
    try {
      const payload = `kill_switch ${new Date().toISOString()}\n`;
      await writeFile(killPath, payload);
      json(res, 200, { status: "ok", path: killPath });
    } catch (error) {
      json(res, 500, { error: "kill_switch_write_failed" });
      this.logger.warn("Kill switch write failed", { err: error instanceof Error ? error : undefined });
    }
  }

  private maybeServeStatic(pathname: string, res: ServerResponse): boolean {
    const map: Record<string, string> = {
      "/": "index.html",
      "/index.html": "index.html",
      "/styles.css": "styles.css",
      "/app.js": "app.js",
      "/favicon.svg": "favicon.svg",
    };
    const file = map[pathname];
    if (!file) {
      return false;
    }
    void this.serveStaticFile(res, file);
    return true;
  }

  private async serveStaticFile(res: ServerResponse, file: string): Promise<void> {
    try {
      const baseDir = path.resolve(process.cwd(), "src/ui");
      const fullPath = path.join(baseDir, file);
      const data = await readFile(fullPath);
      res.statusCode = 200;
      res.setHeader("content-type", contentTypeFor(file));
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end("Not found");
    }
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

function authorizeAdmin(req: IncomingMessage, res: ServerResponse, auth: DashboardAuthConfig): boolean {
  if (auth.mode === "basic") {
    return true;
  }
  if (isLocalRequest(req)) {
    return true;
  }
  res.statusCode = 403;
  res.end("Forbidden");
  return false;
}

function isLocalRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  if (!address) {
    return false;
  }
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address.startsWith("::ffff:127.0.0.1")
  );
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

function contentTypeFor(file: string): string {
  if (file.endsWith(".html")) {
    return "text/html; charset=utf-8";
  }
  if (file.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (file.endsWith(".js")) {
    return "text/javascript; charset=utf-8";
  }
  if (file.endsWith(".svg")) {
    return "image/svg+xml";
  }
  return "application/octet-stream";
}
