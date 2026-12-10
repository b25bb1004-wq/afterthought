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
  nemotron) # Neon plans, Nemotron codes: run default-profile Hermes one-shot on the brief Neon wrote
    [ -s briefs/nemotron_task.md ] || { echo "briefs/nemotron_task.md missing or empty"; exit 2; }
    timeout 1500 "$LOCALAPPDATA/hermes/bin/hermes.exe" -z "$(cat briefs/nemotron_task.md)" > briefs/nemotron_task.out 2>&1
    echo "hermes exit $?"; tail -c 3000 briefs/nemotron_task.out ;;
  h1test) # self-test for scripts/recall_check.py on a scratch db built from docs/ (installed release server)
    EXE="$LOCALAPPDATA/Active Memory/amem-mcp.exe"; DB="$TEMP/h1_scratch.db"; Q="$TEMP/h1_q.txt"
    rm -f "$DB" "$DB-wal" "$DB-shm"; "$EXE" --db "$DB" --import docs >/dev/null 2>&1
    printf 'how is the benchmark scored
what does the desktop app look like
' > "$Q"
    $T python scripts/recall_check.py --exe "$EXE" --db "$DB" --queries "$Q" --k 3 --json "$TEMP/h1_out.json"; echo "exit(plain)=$?"
    $T python scripts/recall_check.py --exe "$EXE" --db "$DB" --queries "$Q" --k 3 --mode meaning; echo "exit(mode)=$?" ;;
  apptest) $T node --test "app/tests/*.test.mjs" 2>&1 | tail -40 ;;
  tauri-info) (cd app && $T npm run tauri info 2>&1 | tail -40) ;;
  *) echo "usage: tools/suit.cmd ping|core|semcore|semclippy|mcp|smoke|app|apptest|nemotron|h1test|tauri-info"; exit 2 ;;
esac
