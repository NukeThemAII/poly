# Polymarket Gabagool Bot

Production-grade Polymarket CLOB trading bot that implements the Gabagool (Dutch Book) arbitrage strategy and ships with a live Web UI dashboard.

Status: core strategy + UI are implemented with unit tests for math/risk/decisioning; preflight is basic and on-chain checks are pending.

## Why this exists
- Run a reliable, long-lived bot with strict risk controls and idempotent behavior.
- Surface everything the bot sees and does: books, prices, raw API responses, orders, fills, PnL, and health.
- Make legging risk and capital recycling first-class, observable workflows.

## Key principles
- Safety rails first: dry-run, paper mode, max exposure, circuit breakers, kill switch.
- No secrets in git: keys via env vars or .env (gitignored).
- Idempotent decisions: same snapshot should not create duplicate orders.
- Observability: structured logs, metrics, health endpoints, and UI.
- Respect rate limits: token bucket + jittered backoff, prefer WS streams.
- Secure UI: bind to localhost by default, auth when exposed.

## Current capabilities
- Live decision loop with gabagool strategy, reconciliation, and merge recycling hooks.
- Structured logging, metrics, and state store backing the dashboard API.
- Live runner wiring for SDK signing and order/merge execution (schema finalization pending).
- Dashboard UI served from the API with SSE live updates and debug-only panels.
- Admin-only Emergency Stop button (writes kill switch file via dashboard API).
- Auto-scan mode (GAMMA API) to select an active binary market when MARKET_ID=AUTO.

## Audit
The most recent audit is captured in `AUDIT.md`. We agree with the priority on UI and tests and are actively closing those gaps.

## Agent handoff (project status)
Use this as a quick start for new agents reviewing the repo.

Implemented and working:
- Watcher loop with gabagool decisioning, WS + REST market ingestion, reconciliation, merge recycler, and structured state store.
- Auto-scan mode (`MARKET_ID=AUTO`) selects a binary market via Gamma and updates watcher + reconciler.
- Cleanup manager records legging incidents and executes unwind/chase actions in LIVE if an executor is set.
- Circuit breakers gate trading on REST failures, reconciliation errors, and stale WS data; state is exposed in UI/health.
- Pending order reconciliation polls CLOB `/orders` to update open-order statuses.
- Dashboard API serves UI + SSE updates; UI shows bot state, books, risk, inspector, and circuit breaker status.
- Preflight checks (env/connectivity/kill switch + USDC balance/allowance + Polygon gas).

Known gaps and risks:
- WS subscription schema and Gamma token ordering need confirmation against current Polymarket docs.
- Pending orders are tracked; fills still need user-channel or ledger reconciliation for definitive fills.
- `ORDER_SUBMIT_MODE=batch` is not wired to a paired-leg executor yet.
- On-chain merge execution uses SDK wrapper but no confirmations or retries.
- Unit tests exist for math/fees/risk/gabagool; service-level tests are missing.
- systemd install scripts and reverse proxy recipes remain TBD.

Recommended next actions:
1) Verify WS channel payloads + auto-scan mapping (conditionId vs market_id, YES/NO token IDs).
2) Implement order reconciliation for pending/open orders using CLOB ledger endpoints or user WS channel.
3) Add tests for cleanup manager, merge recycler, reconciliation, and circuit breakers.

## Strategy overview (Gabagool / Dutch Book)
Binary market with YES/NO tokens, each settles at $1.00. The bot seeks pairs whose combined cost is below $1.00 (after fees) to lock profit.

Core quantities:
- q_yes, q_no: inventory in shares
- cost_total: total USDC spent for active exposure
- paired_qty = min(q_yes, q_no)
- avg_pair_cost = cost_total / max(paired_qty, tiny)

Trade only when:
- avg_pair_cost <= 1.00 - edge_bps

Locked profit condition:
- payout_worst = min(q_yes, q_no) * 1.00
- locked_profit = payout_worst - cost_total

## Execution lifecycle and legging risk
YES/NO legs are non-atomic. The bot must detect partial fills and enter cleanup mode.

State machine:
```
IDLE -> SUBMIT_LEGS -> (BOTH_FILLED | ONE_FILLED) -> (RECYCLE | CLEANUP) -> IDLE
```

Cleanup modes:
- unwind (default): neutralize exposure immediately with IOC sell
- chase: attempt missing leg within loss/time budget, else unwind

The UI surfaces legging incidents, which leg filled first, cleanup actions, and realized slippage.

## Capital recycling (merge)
Holding YES + NO pairs locks collateral. The bot merges matched pairs to recycle USDC.

- mergeable = min(q_yes, q_no)
- if mergeable >= MERGE_THRESHOLD_SHARES, execute merge
- after merge, accounting reflects only active risk

UI shows merge queue and history (tx hash, gas, amount recycled).

## Architecture
- Trading daemon (watcher): WS market data, strategy decisions, order placement, reconciliation, merge
- Dashboard API: aggregates bot state and raw API snapshots, serves UI + WS/SSE
- Web UI: live order book, bot state, decisions, orders/fills, risk status, logs, and metrics

Data flow:
```
CLOB WS (market) -> Trading Daemon -> State Store -> Dashboard API -> Web UI
CLOB REST / Data-API / RTDS -> Trading Daemon -> State Store -> Dashboard API
Merge (on-chain) <-> Trading Daemon
```

## Configuration (env vars)
The bot is configured via environment variables (no secrets in git). A .env.example is included.

Endpoints:
- CLOB_REST_URL
- DATA_API_URL
- GAMMA_API_URL
- CLOB_WS_URL
- RTDS_WS_URL
- POLYGON_RPC_URL

Target market:
- MARKET_ID
- TOKEN_ID_YES
- TOKEN_ID_NO
Note: set MARKET_ID=AUTO to enable auto-discovery (requires GAMMA_API_URL).

Auth:
- POLYMARKET_API_KEY
- POLYMARKET_PRIVATE_KEY
- SIGNING_BACKEND (sdk|raw)

Modes:
- DRY_RUN
- PAPER_MODE
- I_UNDERSTAND_LIVE_TRADING

Strategy:
- LOT_SIZE_SHARES
- EDGE_BPS
- PROFIT_BUFFER_USDC
- TIME_IN_FORCE (IOC|FOK)
- ORDER_SUBMIT_MODE (batch|single)

Legging / cleanup:
- CLEANUP_MODE (unwind|chase)
- CLEANUP_TIMEOUT_MS
- UNWIND_MAX_LOSS_USDC

Capital recycling:
- MERGE_THRESHOLD_SHARES

Risk limits:
- MAX_USDC_EXPOSURE
- MAX_SHARES_PER_ORDER
- MAX_ORDERS_PER_MIN
- MAX_SLIPPAGE_BPS
- SKEW_MIN
- SKEW_MAX
- KILL_SWITCH_FILE

Dashboard:
- DASHBOARD_BIND
- DASHBOARD_PORT
- DASHBOARD_AUTH_MODE (off|basic)
- DASHBOARD_BASIC_USER
- DASHBOARD_BASIC_PASS
- DASHBOARD_ADMIN_ADDRESS

## Preflight checks
The bundled preflight script validates:
- required env vars and mode flags
- basic API connectivity (CLOB/Data/Gamma)
- Node.js + node_modules presence
- kill switch inactive
On-chain checks run via the SDK:
- USDC balance + allowance via CLOB `/balance-allowance`
- Polygon gas balance via `POLYGON_RPC_URL`

## Run (local)
Requires Node.js 18+ and a TypeScript runner (tsx recommended).

Commands:
```
npm install
npm run watcher   # watcher only (dry/paper/live depending on env)
npm run dashboard # watcher + dashboard API (SSE/WS)
npm run live      # live runner with SDK signing + order execution
npm run typecheck
```

Dashboard URL:
- http://127.0.0.1:8787/

Shell wrappers (no npm):
```
./scripts/run-watcher.sh
./scripts/run-dashboard.sh
./scripts/run-live.sh
```

Notes:
- The live runner expects @polymarket/clob-client and ws to be installed.
- Live trading still requires I_UNDERSTAND_LIVE_TRADING=true and valid keys.
- Dashboard debug panels are hidden unless Debug is toggled on in the UI.
- Shell scripts run `scripts/preflight.sh` before starting the runner.
- If tsx fails with an EPERM on /tmp/tsx-0/*.pipe, run `node --import tsx src/runner/watcher_cli.ts` (or `paper.ts`/`live.ts`) directly.

## Project layout
```
/polymarket-bot
  /src
    /config
    /clients
    /domain
    /strategies
    /services
    /server
    /ui
    /runner
    /ops
  /scripts
  /tests
  README.md
  AGENTS.md
  .env.example
  package.json
  tsconfig.json
  docker-compose.yml
```

## Admin & wallet access (UI)
- Set `DASHBOARD_ADMIN_ADDRESS` to the admin wallet address (0x...).
- The UI can connect to a browser wallet (MetaMask/Rainbow) and will show Admin Mode when the connected wallet matches the configured admin address.
- Deposit/withdraw actions are UI placeholders until wired to on-chain adapters.
- Emergency stop (admin-only) uses `POST /admin/kill-switch` and respects dashboard auth/local binding.

## Endpoints & rate limits
Reference docs:
- Polymarket endpoints and rate limits: https://docs.polymarket.com/quickstart/introduction/endpoints
- Polymarket GitHub: https://github.com/polymarket

Bases:
- CLOB REST: https://clob.polymarket.com/
- Data API: https://data-api.polymarket.com/
- CLOB WS: wss://ws-subscriptions-clob.polymarket.com/ws/
- RTDS: wss://ws-live-data.polymarket.com

Notes:
- Rate limits are enforced by Cloudflare throttling (delayed/queued rather than dropped).
- Some endpoints allow bursts; limits reset on sliding windows.

## Testing
Required tests include:
- locked-profit math
- fee model
- decision selection correctness
- risk constraints enforcement
- idempotency (same snapshot -> same decision)
- cleanup manager correctness
- merge recycler correctness

Soak tests include 24h paper-mode with WS disconnect storms and partial fill replays.

## Deployment (Ubuntu VPS)
- systemd services for watcher and dashboard
- restart on failure, logs to journald
- optional reverse proxy (Caddy/Nginx) with TLS + Basic Auth

## Disclaimer
This repository is for educational and research purposes. Trading is risky. Use at your own risk.
