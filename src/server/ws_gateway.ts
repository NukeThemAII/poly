import { createLogger, Logger } from "../ops/logger";
import { InMemoryStateStore } from "../services/state_store";

export interface WsClientLike {
  send(data: string): void;
  readyState: number;
}

export interface WsServerLike {
  on(event: "connection", handler: (client: WsClientLike) => void): void;
  clients?: Set<WsClientLike>;
}

export interface WsGatewayOptions {
  store: InMemoryStateStore;
  logger?: Logger;
}

export class WsGateway {
  private store: InMemoryStateStore;
  private logger: Logger;
  private server?: WsServerLike;
  private unsubscribe?: () => void;
  private clients = new Set<WsClientLike>();

  constructor(options: WsGatewayOptions) {
    this.store = options.store;
    this.logger = options.logger ?? createLogger({ fields: { component: "ws_gateway" } });
  }

  attach(server: WsServerLike): void {
    this.server = server;
    server.on("connection", (client) => {
      this.logger.info("WS client connected");
      this.clients.add(client);
      if (typeof (client as { on?: (event: string, handler: () => void) => void }).on === "function") {
        (client as { on: (event: string, handler: () => void) => void }).on("close", () => {
          this.clients.delete(client);
        });
      }
      this.send(client, { type: "state", data: this.store.getState() });
    });
  }

  start(): void {
    if (!this.server) {
      this.logger.warn("WS gateway start called without server");
      return;
    }
    if (this.unsubscribe) {
      return;
    }
    this.unsubscribe = this.store.subscribe((state) => {
      this.broadcast({ type: "state", data: state });
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  broadcast(payload: unknown): void {
    if (!this.server) {
      return;
    }
    const data = JSON.stringify(payload);
    const targets = this.server.clients ?? this.clients;
    for (const client of targets) {
      this.send(client, payload, data);
    }
  }

  private send(client: WsClientLike, payload: unknown, data?: string): void {
    if (client.readyState !== 1) {
      return;
    }
    const serialized = data ?? JSON.stringify(payload);
    client.send(serialized);
  }
}
