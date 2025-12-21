#!/bin/bash
#
# Preflight checks for Polymarket Gabagool Bot
# Run this before starting the bot to verify system readiness
#
set -e

echo "=== Polymarket Bot Preflight Checks ==="
echo ""

# Check required environment variables
echo "1. Checking environment variables..."
REQUIRED_VARS=(
  "CLOB_REST_URL"
  "DATA_API_URL"
  "CLOB_WS_URL"
)

for var in "${REQUIRED_VARS[@]}"; do
  if [ -z "${!var}" ]; then
    echo "   ERROR: $var is not set"
    exit 1
  fi
  echo "   ✓ $var is set"
done

# Check market configuration
if [ "$MARKET_ID" = "AUTO" ] || [ -z "$MARKET_ID" ]; then
  echo "   ✓ MARKET_ID=AUTO (will auto-discover)"
  if [ -z "$GAMMA_API_URL" ]; then
    echo "   ERROR: GAMMA_API_URL is required for auto-discovery"
    exit 1
  fi
else
  echo "   ✓ MARKET_ID is set: ${MARKET_ID:0:20}..."
  if [ -z "$TOKEN_ID_YES" ] || [ -z "$TOKEN_ID_NO" ]; then
    echo "   ERROR: MARKET_ID is set but TOKEN_ID_YES or TOKEN_ID_NO is missing"
    exit 1
  fi
fi

# Check API connectivity
echo ""
echo "2. Checking API connectivity..."

CLOB_HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "${CLOB_REST_URL}/ok" 2>/dev/null || echo "000")
if [ "$CLOB_HEALTH" = "200" ]; then
  echo "   ✓ CLOB REST API is reachable"
else
  echo "   WARNING: CLOB REST API returned status $CLOB_HEALTH"
fi

DATA_HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "${DATA_API_URL}/ok" 2>/dev/null || echo "000")
if [ "$DATA_HEALTH" = "200" ]; then
  echo "   ✓ Data API is reachable"
else
  echo "   WARNING: Data API returned status $DATA_HEALTH"
fi

if [ "$MARKET_ID" = "AUTO" ] || [ -z "$MARKET_ID" ]; then
  GAMMA_HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "${GAMMA_API_URL}/markets?limit=1" 2>/dev/null || echo "000")
  if [ "$GAMMA_HEALTH" = "200" ]; then
    echo "   ✓ Gamma API is reachable"
  else
    echo "   WARNING: Gamma API returned status $GAMMA_HEALTH"
  fi
fi

# Check mode configuration
echo ""
echo "3. Checking trading mode..."
if [ "$DRY_RUN" = "true" ]; then
  echo "   ✓ DRY_RUN mode enabled (no real orders)"
elif [ "$PAPER_MODE" = "true" ]; then
  echo "   ✓ PAPER_MODE enabled (simulated orders)"
elif [ "$I_UNDERSTAND_LIVE_TRADING" = "true" ]; then
  echo "   ⚠ LIVE TRADING ENABLED - Real orders will be placed!"
else
  echo "   ✓ Default mode (DRY_RUN unless explicitly configured)"
fi

# Check Node.js
echo ""
echo "4. Checking Node.js..."
NODE_VERSION=$(node --version 2>/dev/null || echo "not found")
if [ "$NODE_VERSION" = "not found" ]; then
  echo "   ERROR: Node.js is not installed"
  exit 1
fi
echo "   ✓ Node.js version: $NODE_VERSION"

# Check npm dependencies
echo ""
echo "5. Checking dependencies..."
if [ -d "node_modules" ]; then
  echo "   ✓ node_modules exists"
else
  echo "   ERROR: node_modules not found. Run 'npm install' first."
  exit 1
fi

# Check kill switch
echo ""
echo "6. Checking kill switch..."
KILL_FILE="${KILL_SWITCH_FILE:-/tmp/polymarket-bot.kill}"
if [ -f "$KILL_FILE" ]; then
  echo "   ERROR: Kill switch is active at $KILL_FILE"
  echo "   Remove this file to allow bot startup"
  exit 1
fi
echo "   ✓ No kill switch active"

# On-chain checks via SDK (balance/allowance/gas)
echo ""
if command -v node >/dev/null 2>&1; then
  node "$(dirname "$0")/preflight_checks.mjs"
else
  echo "   WARNING: Node.js not found; skipping on-chain checks"
fi

# Summary
echo ""
echo "=== Preflight Checks Passed ==="
echo ""
echo "Ready to start the bot. Use one of:"
echo "  npm run dashboard   # Paper trading with UI"
echo "  npm run watcher     # DRY_RUN mode"
echo "  npm run live        # Live trading (requires I_UNDERSTAND_LIVE_TRADING=true)"
