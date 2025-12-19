# AGENTS.md — Polymarket “Gabagool” (Dutch Book) Arbitrage Bot + Web UI

## Mission
Build a production-grade Polymarket trading bot that implements the **Gabagool / Dutch Book Arbitrage** strategy and ships with a **Web UI dashboard** to inspect:
- live markets/order books/prices the bot consumes,
- raw API responses (CLOB REST / Data-API / WS / RTDS),
- bot decisions, risk state, open orders, fills, PnL, and capital recycling,
- operational health (latency, rate limits, reconnects, errors).

Run reliably on an **Ubuntu VPS** as a long-running service.

Designed for **Codex CLI / Gemini CLI / Antigravity** agent-driven development: clear modularity, strong safety rails, deterministic tests.

---

## Hard Rules (Non-Negotiable)
1. **Safety rails first**: dry-run, paper mode, max exposure, max order rate, circuit breakers, kill switch.
2. **No secrets in git**: keys only via env vars or `.env` (gitignored).
3. **Idempotent behavior**: repeated ticks must not duplicate unintended orders.
4. **Observability**: structured logs + metrics + health endpoints + UI.
5. **Respect platform constraints**: obey rate limits; avoid abusive polling.
6. **Secure the UI**: bind to localhost by default, require auth when exposed.

---

## Critical Execution & Lifecycle Nuances (Read First)
These are the “invisible walls” that kill most CLOB bots if not specified up front.

### 1) Legging Risk (Execution Atomicity)
**Problem:** You cannot buy YES and NO atomically. Two (or more) requests are required.

**Requirements**
- **Time-in-force:** use **IOC (Immediate-Or-Cancel)** or **FOK (Fill-Or-Kill)** for execution legs whenever supported.
- **Batch submit:** if supported, submit both legs using `POST /orders` (batch create) to reduce latency, but **treat it as non-atomic** (one leg can still fill and the other fail).
- **Cleanup mode (mandatory):** if one leg fills and the other fails, the bot must enter a deterministic recovery state.

**Cleanup Mode options (configurable)**
- `CLEANUP_MODE=unwind` (default):
  - Immediately neutralize exposure by selling the filled leg using aggressive pricing + IOC.
  - Accept a small loss as the cost of safety.
- `CLEANUP_MODE=chase`:
  - Aggressively chase the missing leg (within a max slippage/loss budget) to complete the hedge.
  - If budget exceeded or timeout hit, fall back to `unwind`.

**State machine (required)**
- `IDLE → SUBMIT_LEGS → (BOTH_FILLED | ONE_FILLED) → (RECYCLE | CLEANUP) → IDLE`

**UI must show**
- last N legging incidents,
- which leg filled first,
- cleanup actions taken,
- realized slippage/loss for unwind.

### 2) Capital Recycling (Merge Step)
**Problem:** Holding YES+NO until resolution locks collateral and starves the bot of USDC.

**Requirement:** Implement **pair merging** to recycle capital.
- Identify `mergeable = min(q_yes, q_no)`.
- If `mergeable >= MERGE_THRESHOLD_SHARES` (e.g., 10), perform a **Merge** operation to convert matched YES+NO pairs back into collateral (USDC), freeing capital for the next cycle.
- After merge, update accounting so that `cost_total` reflects **active risk**, not already-recycled pairs.

**Implementation note**
- Merge is part of Polymarket’s Conditional Token Framework lifecycle (split/merge/redeem). It is typically an **on-chain action** executed via the protocol’s adapter/contracts and supported by the official SDKs.

**UI must show**
- merge queue (mergeable shares),
- last merge tx hash, gas used, and amount recycled.

### 3) Auth & Signing (EIP-712 / Nonces / L2 Headers)
**Problem:** CLOB orders require cryptographic signing (EIP-712) and correct nonce/chain context.

**Requirements**
- Do **not** implement raw signing from scratch unless absolutely necessary.
- Prefer official clients:
  - **Node/TS:** `@polymarket/clob-client`
  - **Python:** `py-clob-client` (or equivalent)
- SDK must handle:
  - EIP-712 typed data,
  - correct chain ID,
  - nonces,
  - required headers.

**UI must show**
- signer address, chain id,
- last known nonce,
- last signature errors (if any).

### Minor but costly gotchas
- **USDC allowance:** the trading wallet/proxy wallet needs USDC allowance approval for the relevant exchange/proxy contracts before first trade.
- **Rate limits:** Polymarket rate limits can be strict; implement a **Token Bucket** limiter in the API client and surface limit state in UI.

---

## Polymarket Endpoints (Base URLs)
Use these base endpoints (per Polymarket docs):

- **CLOB REST** (all order book REST endpoints, denoted `{clob-endpoint}`):
  - `https://clob.polymarket.com/`
- **Data-API** (user data, holdings, and on-chain activities):
  - `https://data-api.polymarket.com/`
- **CLOB WebSocket** (all CLOB WSS endpoints, denoted `{wss-channel}`):
  - `wss://ws-subscriptions-clob.polymarket.com/ws/`
- **Real Time Data Socket (RTDS)** (real-time data streaming including crypto prices and comments):
  - `wss://ws-live-data.polymarket.com`

### Endpoint Families the Bot/UI Will Use
> Exact params/response shapes must follow the latest docs.

**CLOB Market Data (REST)**
- `GET /book` (single order book)
- `GET /books` (batch)
- `GET /price` / `GET /prices`
- `GET /midprice` / `GET /midprices`

**CLOB Trading (REST)**
- `POST /order` (create)
- `DELETE /order` (cancel)
- `POST /orders` (batch create) — preferred for submitting both legs
- `DELETE /orders` (batch cancel)
- `DELETE /cancel-all`
- `DELETE /cancel-market-orders`

**CLOB Ledger (REST)**
- `GET /orders`, `GET /order`
- `GET /trades`
- `GET /notifications`

**Data-API (REST)**
- `GET /positions`, `GET /closed-positions`, `GET /trades`

**CLOB WebSocket**
- Subscribe to Market Channel for live order book updates (preferred over polling)
- Subscribe to User Channel (if available/needed) for fills/order updates

**RTDS**
- Crypto Prices stream (optional; visualization + heuristics)
- Comments stream (optional; UI-only)

---

## System Architecture (Bot + API + Web UI)

### Components
1. **Trading Daemon (watcher)**
   - Subscribes to CLOB WS market channel for real-time book updates.
   - Runs Gabagool decision engine.
   - Places/cancels orders via CLOB REST.
   - Reconciles positions via Data-API.
   - Triggers **Merge** operations to recycle capital.

2. **Backend API Service (Dashboard API)**
   - Exposes an internal REST API for the Web UI.
   - Aggregates and caches:
     - latest order books / midprices,
     - bot state (inventory, cost, edge, locked-profit),
     - open orders, fills, merge history,
     - raw API “inspector” snapshots.
   - Provides WS/SSE for pushing updates to the UI.

3. **Web UI (Dashboard)**
   - Live view of markets/books/prices and bot decisions.
   - Raw API inspector (see exactly what the bot is receiving).
   - Risk controls, config viewer.
   - Read-only by default.

### Data Flow (ASCII)
```
          CLOB WS (market) ─┐
                            ├─> Trading Daemon ─┬─> State Store ──> Dashboard API ──> Web UI
CLOB REST (book/orders) ────┘                   │
Data-API (positions/trades) ────────────────────┤
RTDS (prices/comments) ─────────────────────────┘

Merge (CTF lifecycle, on-chain) <── Trading Daemon
```

### State Store
- MVP: in-memory store.
- Optional: SQLite (recommended) for persistence + history.

---

## Strategy: Gabagool (Single-Market Dutch Book)
We operate on a single binary market (YES/NO). Each winning share pays **$1** at settlement.

### State
- `q_yes`: YES shares owned
- `q_no`: NO shares owned
- `cost_total`: total USDC spent (including fees) for **active** exposure
- `best_ask_yes`, `best_ask_no`: best executable prices
- `fees_model`: conservative maker/taker fees + misc costs

### Locked-Profit Condition
Worst-case payout at settlement:
- `payout_worst = min(q_yes, q_no) * 1.0`

Locked profit exists when:
- `payout_worst - cost_total >= profit_buffer`

### Practical Target (Average Pair Cost)
- `paired_qty = min(q_yes, q_no)`
- `avg_pair_cost = cost_total / max(paired_qty, tiny)`

Trade only when:
- `avg_pair_cost <= 1.0 - edge_bps`

Start conservative: `EDGE_BPS = 100` (1%) and tune later.

### Execution & Lifecycle Nuances (Critical)
1. **Legging Risk**:
   - Separate YES/NO legs are not atomic.
   - **Requirement**: Use `FOK` (Fill-Or-Kill) where possible; otherwise `IOC`.
   - **Failure State**: If Side A fills but Side B rejects/fails, enter **CLEANUP**:
     - default `unwind`: immediately sell Side A with aggressive pricing + IOC;
     - optional `chase`: attempt to fill Side B within `UNWIND_MAX_LOSS_USDC` and timeout; else unwind.

2. **Capital Recycling (Merging)**:
   - 1 YES + 1 NO is a synthetic dollar, but capital is locked.
   - **Requirement**: Monitor `mergeable = min(q_yes, q_no)`. If `mergeable >= MERGE_THRESHOLD_SHARES`, trigger **Merge** to recycle collateral back to USDC.
   - Accounting must subtract merged pairs from `q_yes/q_no` and reflect recycled collateral so `cost_total` represents *active* risk.

### Decision Engine (per tick)
1. Read market snapshot (prefer WS; fallback REST `/book`).
2. Simulate buying `LOT_SIZE_SHARES` on YES and on NO using IOC/FOK.
3. For each candidate action, compute:
   - new `paired_qty`
   - new `avg_pair_cost`
   - new `locked_profit = payout_worst - cost_total`
4. Choose action that:
   - increases `locked_profit` the most,
   - moves inventory toward balance,
   - remains within risk constraints,
   - respects rate limits.
5. Execute with bounded slippage.
6. After each fill, run:
   - reconciliation (Data-API)
   - merge check (capital recycling)

### Exit
If locked-profit is achieved AND no more favorable actions exist:
- stop trading this market,
- continue merge recycling until exposure is minimal,
- optionally rotate to next market (future iteration).

---

## Web UI Requirements (Must-Have)

### Pages
1. **Overview**
   - mode: DRY_RUN / PAPER / LIVE
   - connected endpoints + WS status
   - locked-profit estimate, exposure, inventory
   - rate limiter status

2. **Market Detail**
   - live order book + best bid/ask + mid
   - last N snapshots

3. **Bot State**
   - q_yes, q_no, cost_total, paired_qty
   - avg_pair_cost, edge_bps, profit_buffer
   - decision history (what/why)

4. **Orders & Fills**
   - open orders, recent fills
   - legging incidents + cleanup actions

5. **Capital Recycling**
   - mergeable shares
   - MERGE_THRESHOLD
   - merge tx history

6. **Risk & Limits**
   - configured limits + current utilization
   - circuit breaker status
   - kill switch status

7. **API Inspector (Raw Data)**
   - last request/response payloads for:
     - `/book`, `/price`, `/midprice`, `/orders`, `/trades`, `/positions`
   - WS last messages
   - RTDS last messages

8. **Logs**
   - tail structured logs

9. **Health & Metrics**
   - latency, reconnect count, error rates
   - request counts per endpoint family

### UI Security
- bind to `127.0.0.1` by default
- if exposed publicly: Basic Auth or session auth + TLS via reverse proxy

---

## Risk Management Requirements

### Limits
- Max exposure per market: `MAX_USDC_EXPOSURE`
- Order size cap: `MAX_SHARES_PER_ORDER`
- Order rate cap: `MAX_ORDERS_PER_MIN`
- Slippage guard: reject if expected price worse than `best_ask * (1 + MAX_SLIPPAGE_BPS)`
- Inventory skew guard: if `q_yes/q_no` outside `[SKEW_MIN, SKEW_MAX]`, only trade toward balance

### Circuit Breakers
Halt trading if:
- API failures exceed rolling threshold
- WS data stale (no updates for N seconds)
- repeated reconciliation failures
- kill switch file exists

### Kill Switch
If `KILL_SWITCH_FILE` exists:
- stop placing orders immediately
- optionally cancel open orders
- exit non-zero

---

## Rate Limits & Throttling (Mandatory)
- Implement a **Token Bucket** limiter per base URL (CLOB REST, Data-API).
- Add **jittered exponential backoff** on 429/5xx.
- Prefer WS subscriptions over polling.
- UI should display:
  - current tokens available,
  - last 429 timestamp,
  - rolling request rate.

---

## Preflight Checks (Mandatory)
Provide a script and runtime checks that:
- verify signer address and chain context
- verify sufficient USDC balance
- verify **USDC allowance** for the required exchange/proxy contracts (and prompt/execute approval if missing)
- verify Polygon gas balance

Deliver `scripts/preflight.sh` and run it on startup (non-destructive checks in DRY_RUN).

---

## Execution Modes
1. **Watcher (recommended)**: long-running daemon using CLOB WS updates.
2. **Cron/Timer (optional)**: maintenance tasks only (log rotate, liveness checks).

---

## Repo Structure
```
/polymarket-bot
  /src
    /config
      env.ts
      schema.ts
    /clients
      clob_rest.ts
      clob_ws.ts
      data_api.ts
      rtds_ws.ts
      signing.ts      # wrapper around official SDK
      rate_limit.ts   # token bucket
    /domain
      types.ts
      math.ts
      risk.ts
      fees.ts
      orderbook.ts
    /strategies
      gabagool.ts
      index.ts
    /services
      state_store.ts
      reconciliation.ts
      decision_recorder.ts
      merge_recycler.ts
      cleanup_manager.ts
    /server
      api.ts
      ws_gateway.ts
    /ui
      (nextjs or vite-react app)
    /runner
      watcher.ts
      paper.ts
      backtest.ts
    /ops
      logger.ts
      metrics.ts
      health.ts
  /scripts
    preflight.sh
    install-service.sh
    run-watcher.sh
    run-dashboard.sh
  /tests
    unit/*.test.ts
    fixtures/*.json
  README.md
  AGENTS.md
  .env.example
  docker-compose.yml
```

Language choice:
- Prefer **TypeScript + Node** for unified backend + UI + websockets.

---

## Configuration (Environment Variables)
Provide `.env.example` with:

### Endpoints
- `CLOB_REST_URL=https://clob.polymarket.com`
- `DATA_API_URL=https://data-api.polymarket.com`
- `CLOB_WS_URL=wss://ws-subscriptions-clob.polymarket.com/ws/`
- `RTDS_WS_URL=wss://ws-live-data.polymarket.com`

### Target
- `MARKET_ID=`
- `TOKEN_ID_YES=`
- `TOKEN_ID_NO=`

### Auth
- `POLYMARKET_API_KEY=`
- `POLYMARKET_PRIVATE_KEY=`
- `SIGNING_BACKEND=sdk`  # sdk|raw (raw discouraged)

### Modes
- `DRY_RUN=true`
- `PAPER_MODE=false`
- `I_UNDERSTAND_LIVE_TRADING=false`

### Strategy
- `LOT_SIZE_SHARES=5`
- `EDGE_BPS=100`
- `PROFIT_BUFFER_USDC=1.00`
- `TIME_IN_FORCE=IOC`  # IOC|FOK
- `ORDER_SUBMIT_MODE=batch`  # batch|single

### Legging / Cleanup
- `CLEANUP_MODE=unwind`  # unwind|chase
- `CLEANUP_TIMEOUT_MS=1500`
- `UNWIND_MAX_LOSS_USDC=10.0`

### Capital Recycling
- `MERGE_THRESHOLD_SHARES=10`

### Risk
- `MAX_USDC_EXPOSURE=5000`
- `MAX_SHARES_PER_ORDER=50`
- `MAX_ORDERS_PER_MIN=30`
- `MAX_SLIPPAGE_BPS=25`
- `SKEW_MIN=0.5`
- `SKEW_MAX=2.0`
- `KILL_SWITCH_FILE=/tmp/polymarket-bot.kill`

### Dashboard
- `DASHBOARD_BIND=127.0.0.1`
- `DASHBOARD_PORT=8787`
- `DASHBOARD_AUTH_MODE=off|basic`
- `DASHBOARD_BASIC_USER=`
- `DASHBOARD_BASIC_PASS=`

---

## Observability
- Structured logs (JSON): market_id, ts, action, side, price, size, locked_profit, avg_pair_cost, q_yes, q_no, cost_total, mergeable
- Metrics:
  - api_requests_total (by endpoint family)
  - rate_limiter_tokens
  - ws_reconnects_total
  - decisions_total (by action)
  - orders_sent / filled / rejected
  - cleanup_events_total
  - merge_events_total
  - locked_profit_estimate
- Health:
  - `GET /healthz` for watcher and dashboard

---

## Testing & Backtesting

### Must-Have Unit Tests
- locked-profit math
- fee model
- decision selection correctness
- risk constraints enforcement
- idempotency (same snapshot → same decision)
- cleanup manager correctness (one leg fill scenarios)
- merge recycler correctness (accounting and thresholds)

### Soak Tests (Required)
- 24h paper-mode run with forced WS disconnect storms
- replay fixtures with simulated partial fills to verify cleanup behavior

---

## Deployment (Ubuntu VPS)

### Services
Provide scripts to install:
- `polymarket-watcher.service`
- `polymarket-dashboard.service`

Both must:
- restart on failure
- write logs to journald
- load env from a safe location

### Reverse Proxy (Optional)
If exposing UI:
- Caddy/Nginx with TLS + Basic Auth

---

## Agent Roles & Work Plan

### Product Owner Agent
- finalize MVP scope: one market, watcher, dashboard read-only
- define acceptance criteria

### Research Agent
- map required endpoints per feature
- confirm WS subscriptions for market updates
- confirm best reconciliation path via Data-API
- identify merge/split mechanics + required contracts/SDK calls

### Architect Agent
- define module interfaces (`Strategy`, `RiskManager`, `Clients`, `StateStore`)
- define UI message schemas

### Backend Dev Agent
- implement clients (REST + WS + Data-API + RTDS)
- implement token bucket limiter
- implement dashboard API + WS gateway

### Frontend Dev Agent
- implement UI pages
- live updates via WS/SSE
- API inspector panels

### Strategy Dev Agent
- implement Gabagool decision engine
- implement **legging cleanup manager**
- implement **merge recycler**

### QA Agent
- unit + scenario tests
- soak tests

### Ops/SRE Agent
- systemd, runbooks, reverse proxy recipe

### Security Agent
- secrets handling, safe defaults, UI auth
- enforce `I_UNDERSTAND_LIVE_TRADING=true`

---

## Definition of Done (MVP)
- watcher runs reliably in DRY_RUN and PAPER for 24h
- dashboard shows live books, bot state, decisions, orders/fills, **cleanup events**, **merge recycling**, and raw API inspector
- risk rails + kill switch + token bucket limiter working
- preflight checks including USDC allowance
- systemd install scripts work on Ubuntu 22.04+
- tests pass
