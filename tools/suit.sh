#!/usr/bin/env bash
# Fixed command set for agent workers: agy print mode only allows exact command strings,
# so each subcommand here is one allowed string in tools/agy_settings.json.
set -uo pipefail
cd "$(dirname "$0")/.."
export CARGO_BUILD_JOBS=4 # RAM: a GPU job shares this machine
T="timeout 900"
case "${1:-}" in
  ping) echo "suit ok: $(cargo --version) | node $(node --version)" ;;
  core) $T cargo test -p amem-core 2>&1 | tail -40 ;;
  mcp) $T cargo fmt -p amem-mcp && $T cargo clippy -p amem-mcp --all-targets -- -D warnings 2>&1 | tail -60 && $T cargo test -p amem-mcp 2>&1 | tail -40 ;;
  smoke) $T cargo build -p amem-mcp -q 2>&1 | tail -20 && $T python scripts/mcp_smoke.py ;;
  app) (cd app && $T npm install --no-audit --no-fund 2>&1 | tail -5 && $T npm run build 2>&1 | tail -30) && $T cargo clippy -p active-memory-app -- -D warnings 2>&1 | tail -60 ;;
  semcore) $T cargo test -p amem-core --features semantic 2>&1 | tail -40 ;;
  semclippy) $T cargo clippy -p amem-core -p amem-bench --features semantic --all-targets -- -D warnings 2>&1 | tail -60 ;;
  apptest) $T node --test "app/tests/*.test.mjs" 2>&1 | tail -40 ;;
  tauri-info) (cd app && $T npm run tauri info 2>&1 | tail -40) ;;
  *) echo "usage: tools/suit.cmd ping|core|semcore|semclippy|mcp|smoke|app|apptest|tauri-info"; exit 2 ;;
esac
