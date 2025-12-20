import { EventEmitter } from "events";
import { createLogger, Logger } from "../ops/logger";
import { metrics } from "../ops/metrics";

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event?: unknown) => void) | null;
  onclose: ((event?: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface CLOBWsClientOptions {
  url: string;
  createWebSocket?: WebSocketFactory;
  logger?: Logger;
  reconnectMinDelayMs?: number;
  reconnectMaxDelayMs?: number;
}

export interface WsMessage<T = unknown> {
  raw: unknown;
  data?: T;
}

export class CLOBWsClient extends EventEmitter {
  private url: string;
  private createWebSocket: WebSocketFactory;
  private logger: Logger;
  private socket: WebSocketLike | null = null;
  private reconnectAttempts = 0;
  private reconnectMinDelayMs: number;
  private reconnectMaxDelayMs: number;
  private shouldReconnect = true;
  private subscriptions: unknown[] = [];

  constructor(options: CLOBWsClientOptions) {
    super();
    this.url = options.url;
    this.createWebSocket = options.createWebSocket ?? defaultWebSocketFactory();
    this.logger = options.logger ?? createLogger({ fields: { component: "clob_ws" } });
    this.reconnectMinDelayMs = options.reconnectMinDelayMs ?? 500;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 10_000;
  }

  connect(): void {
    this.shouldReconnect = true;
    this.openSocket();
  }

  close(code?: number, reason?: string): void {
    this.shouldReconnect = false;
    this.socket?.close(code, reason);
  }

  isOpen(): boolean {
    return this.socket?.readyState === 1;
  }

  sendJson(payload: unknown): void {
    this.sendRaw(JSON.stringify(payload));
  }

  subscribe(payload: unknown, remember = true): void {
    if (remember) {
      this.subscriptions.push(payload);
    }
    if (this.isOpen()) {
      this.sendJson(payload);
    }
  }

  sendRaw(payload: string): void {
    if (!this.socket || !this.isOpen()) {
      throw new Error("WebSocket is not open.");
    }
    this.socket.send(payload);
  }

  private openSocket(): void {
    this.socket = this.createWebSocket(this.url);
    this.socket.onopen = () => {
      this.reconnectAttempts = 0;
      metrics.incrementCounter("ws_connections_total", { client: "clob_ws" });
      this.logger.info("CLOB WS connected", { url: this.url });
      if (this.subscriptions.length > 0) {
        for (const payload of this.subscriptions) {
          this.sendJson(payload);
        }
      }
      this.emit("open");
    };

    this.socket.onmessage = (event) => {
      const parsed = parseMessage(event.data);
      this.emit("message", parsed);
    };

    this.socket.onerror = (event) => {
      this.logger.warn("CLOB WS error", { url: this.url, err: event as Error });
      this.emit("error", event);
    };

    this.socket.onclose = (event) => {
      this.logger.warn("CLOB WS closed", { url: this.url, event });
      this.emit("close", event);
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    const delay = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectMinDelayMs * Math.pow(2, this.reconnectAttempts),
    );
    this.reconnectAttempts += 1;
    metrics.incrementCounter("ws_reconnects_total", { client: "clob_ws" });
    this.logger.info("CLOB WS reconnect scheduled", { delay_ms: delay });
    setTimeout(() => this.openSocket(), delay);
  }
}

function parseMessage(data: unknown): WsMessage {
  if (typeof data === "string") {
    try {
      return { raw: data, data: JSON.parse(data) };
    } catch {
      return { raw: data };
    }
  }
  return { raw: data };
}

function defaultWebSocketFactory(): WebSocketFactory {
  if (typeof WebSocket === "undefined") {
    throw new Error("No WebSocket implementation available. Provide createWebSocket.");
  }
  return (url: string) => new WebSocket(url) as WebSocketLike;
}
