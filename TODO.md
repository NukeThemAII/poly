# TODO
Last updated: 2025-12-21

## Done
- [x] Bootstrap docs: README.md, TODO.md, LOG.md
- [x] Create repo scaffold per AGENTS.md layout
- [x] Add .env.example with all required variables
- [x] Add watcher skeleton wired to config, clients, WS, and state store
- [x] Add decision recorder scaffolding
- [x] Wire gabagool decisions into watcher and add dashboard runner
- [x] Add order executor wired to signing + CLOB REST
- [x] Add merge executor SDK wrapper
- [x] Add run scripts for watcher and dashboard
- [x] Add live runner and order builder integration
- [x] Add package.json and tsconfig for build/run workflow
- [x] Add kill switch check in watcher
- [x] Add initial dashboard UI and admin wallet scaffolding
- [x] Add UI emergency stop endpoint and spread indicator (Completed 2025-12-20)
- [x] Add auto-scan market discovery (GAMMA API) with MARKET_ID=AUTO
- [x] Add cleanup executor hooks and order pending handling (requires further validation)

## Next up (MVP)
- [x] Implement config schema and env validation
- [x] Add structured logger + metrics scaffolding
- [x] Implement token bucket rate limiter with jittered backoff
- [x] Build CLOB REST client wrapper (typed requests, retries)
- [x] Build CLOB WS client (market channel + reconnect)
- [x] Build Data-API client (positions, trades)
- [x] Implement signing wrapper using official SDK
- [x] Implement state store (in-memory) with snapshots
- [x] Implement gabagool strategy core math and decision engine
- [x] Implement legging cleanup manager state machine
- [x] Implement merge recycler and accounting updates
- [x] Implement reconciliation loop (positions vs local state)
- [x] Implement dashboard API + WS/SSE gateway
- [x] Build initial Web UI pages (overview, market, bot state, orders, recycling, risk, inspector, logs, health, wallet)
- [x] Add basic preflight script (env + connectivity + kill switch)
- [x] Add circuit breaker scaffolding (API failures + stale WS)
- [x] Extend preflight: USDC balance, allowance, gas, signer checks
- [x] Wire circuit breaker status into UI + health endpoints
- [x] Implement pending order reconciliation (CLOB /orders endpoint)
  - Note: still need to confirm response schema and add user-channel reconciliation.

## Tests
- [x] Unit tests: math (bpsToDecimal, calcPairedQty, calcAvgPairCost, calcLockedProfit, calcSkewRatio)
- [x] Unit tests: fees (estimateTakerFee, estimateMakerFee)
- [x] Unit tests: risk (evaluateRisk, canTradeSide, skewDirection)
- [x] Unit tests: gabagool decision engine (hold conditions, buy selection)
- [x] Unit tests: cleanup manager (partial fills)
- [x] Unit tests: circuit breaker and stale data breaker
- [x] Unit tests: order reconciler (status normalization, order extraction)
- [x] Unit tests: market scanner (outcome parsing, token mapping, filtering)
- [ ] Unit tests: merge recycler thresholds and accounting
- [ ] Soak test plan and fixture replay harness

## Ops and deployment
- [ ] systemd service files and install script
- [x] run scripts for watcher, dashboard, and live
- [ ] Optional reverse proxy recipe (TLS + Basic Auth)

## Open questions / research
- [ ] Confirm current WS market channel payloads and subscription schema
- [ ] Validate Gamma auto-scan mapping (conditionId vs market_id, YES/NO token order)
- [ ] Confirm CLOB /orders response schema for status + fill fields
- [ ] Confirm merge/split SDK calls and required contracts
- [ ] Validate rate limits for CLOB REST and Data-API
- [ ] Confirm any required L2 headers or nonce handling details
- [ ] Decide deposit/withdraw flow: wallet-to-wallet USDC transfer (no proxy) vs protocol deposit/withdraw (requires Polymarket proxy/adapter contracts/SDK)
- [ ] Track Polymarket endpoint docs + rate limits for implementation: https://docs.polymarket.com/quickstart/introduction/endpoints
- [ ] Review Polymarket GitHub for SDK/contract references: https://github.com/polymarket

## Notes (Rate limits summary)
- Cloudflare throttling: requests over limit are delayed/queued, not dropped; burst allowances apply; sliding windows.
- CLOB REST base: https://clob.polymarket.com/
- Data API base: https://data-api.polymarket.com/
- CLOB WS base: wss://ws-subscriptions-clob.polymarket.com/ws/
- RTDS base: wss://ws-live-data.polymarket.com

## Nice-to-have improvements
- [ ] SQLite persistence for bot state + history
- [ ] Risk budgets per market and adaptive edge tuning
- [ ] Latency SLOs and p95/p99 tracking in UI
- [ ] Pluggable strategy interface for multi-market rotation
- [ ] Wire wallet connector UX (RainbowKit or wagmi) and admin-only actions
- [ ] Add on-chain balance/allowance endpoints for UI
