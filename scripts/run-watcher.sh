#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENTRY="$ROOT_DIR/src/runner/watcher_cli.ts"
PREFLIGHT="$ROOT_DIR/scripts/preflight.sh"

if [[ -x "$PREFLIGHT" ]]; then
  "$PREFLIGHT"
else
  echo "Warning: preflight script not executable at $PREFLIGHT" >&2
fi

if [[ -x "$ROOT_DIR/node_modules/.bin/tsx" ]]; then
  exec "$ROOT_DIR/node_modules/.bin/tsx" "$ENTRY"
fi

if command -v tsx >/dev/null 2>&1; then
  exec tsx "$ENTRY"
fi

if [[ -x "$ROOT_DIR/node_modules/.bin/ts-node" ]]; then
  exec "$ROOT_DIR/node_modules/.bin/ts-node" "$ENTRY"
fi

if command -v ts-node >/dev/null 2>&1; then
  exec ts-node "$ENTRY"
fi

echo "No TypeScript runner found (tsx/ts-node). Install one or build the project first." >&2
exit 1
