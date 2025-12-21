# Code Audit (Codex)
Date: 2025-12-21
Scope: Core trading loop, clients, services, dashboard API/UI, scripts, and tests.

## Findings (ordered by severity)
- High: CLOB WS is opened but no market subscription is ever sent, so live order book updates never arrive; the system falls back to REST polling only (`src/runner/watcher.ts:170-177`, `src/clients/clob_ws.ts:41-92`).
- High: Legging cleanup is only recorded, not executed; partial fills create incidents but there is no unwind/chase order submission or timeout loop (`src/services/cleanup_manager.ts:66-123`, `src/runner/watcher.ts:436-450`).
- High: Order results are treated as filled if an `order_id` exists, even if the order is just accepted/open; this can inflate inventory and locked-profit accounting (`src/services/order_executor.ts:169-170`, `src/runner/watcher.ts:426-435`).
- High: Preflight checks and circuit breakers are missing; startup does not verify balances/allowances or halt on stale WS/data failures (`scripts/preflight.sh`, `src/ops/health.ts`, `src/runner/watcher.ts:174-177`).
- Medium: `ORDER_SUBMIT_MODE` is parsed but never used; no batch leg submission or pairing logic exists (`src/config/schema.ts:105-107`, `src/runner/watcher.ts:391-457`).
- Medium: Decision idempotency key ignores best-ask/bid sizes; depth changes at the same price will not re-trigger decisions (`src/runner/watcher.ts:726-737`).
- Medium: Live fill accounting ignores fees; `costTotal` and `lockedProfit` can be optimistic (`src/runner/watcher.ts:428-433`, `src/strategies/gabagool.ts:46-66`).
- Low: Admin enforcement is UI-only; server accepts any local request (or any basic-auth user) for kill-switch, and does not verify `DASHBOARD_ADMIN_ADDRESS` (`src/server/api.ts:126-218`, `src/ui/app.js:198-236`).
- Low: Optional modules remain stubs (RTDS, backtest, health ops), and tests do not cover cleanup/merge/reconciliation/state store (`src/clients/rtds_ws.ts`, `src/runner/backtest.ts`, `src/ops/health.ts`, `tests/unit/*`).

## Recent additions observed
- Unit tests added for math, fees, risk, and gabagool decisioning (`tests/unit/*`).
- A status report was added (`REPORT.md`).

## Current readiness
- Safe for DRY_RUN/PAPER validation with REST polling.
- Not ready for live trading until WS subscription, cleanup execution, preflight, circuit breakers, and order-result handling are corrected.

## Recommendations (short list)
1. Implement WS market subscriptions and use WS-first book updates; keep REST as fallback.
2. Execute cleanup actions (unwind/chase) with timeouts and slippage budgets, and test them.
3. Treat `order_id` as “accepted/open” until fills are confirmed; reconcile via `/orders` or user channel.
4. Build `scripts/preflight.sh` and enforce it at startup; add stale-WS and error-rate circuit breakers.
5. Wire `ORDER_SUBMIT_MODE` into a paired-leg executor (batch when possible), or remove the config.
