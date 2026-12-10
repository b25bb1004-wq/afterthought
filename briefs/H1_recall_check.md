# Task H1 for Gemini Neon as PLANNER and CHECKER (Nemotron writes the code)

Operator rule for this task: you (Neon) plan and check; Nemotron (Hermes Agent) writes the code. You must NOT create or edit `scripts/recall_check.py` yourself. Read and write only files inside this repo. Every shell command in the foreground.

Files you may write: `briefs/nemotron_task.md` only. Nemotron will create `scripts/recall_check.py`.
Commands you may run (exactly): `tools/suit.cmd nemotron` (runs Nemotron one-shot on the brief you wrote, prints the tail of its output) and `tools/suit.cmd h1test` (the acceptance test).

## The goal you plan for
A standard-library Python 3 script `scripts/recall_check.py` that asks the amem-mcp MCP server a list of questions and prints the top hits, so a person can compare search modes side by side.

Usage: `python scripts/recall_check.py --exe <amem-mcp.exe> --db <file.db> --queries <txt, one question per line> [--k 5] [--mode keyword|meaning|hybrid] [--json <out.json>]`
- Start the server: [exe, "--db", db], stdin/stdout pipes, UTF-8 text, JSON-RPC 2.0 over newline-delimited stdio, same handshake and tools/call shape as `scripts/mcp_smoke.py` (read it and put the exact message shapes into your brief, because Nemotron should copy them).
- Per non-empty question: tool `memory_search` with {"query", "k"}, plus "mode" only when --mode is given. If the server rejects or errors on mode, print one clear line that the server does not support --mode and exit 2.
- The tool result text is JSON with "hits" (each has "id", "title") and "comes_to_mind". Print the question, then `  1. <title> (id N)` lines, then `  comes to mind: <title>, <title>`.
- --json writes a list of {"query", "mode", "hits": [titles], "comes_to_mind": [titles]}.
- Always terminate the server (also on error). Exit 0 on success. Print nothing from the db except titles and ids.

## Your loop
1. Read `scripts/mcp_smoke.py` and `AGENTS.md`. Write `briefs/nemotron_task.md`: a complete coding brief for Nemotron. It must say: write every path with forward slashes (its terminal is bash); create exactly one file, `scripts/recall_check.py`; do not edit other files, do not commit, do not build Rust; the exact JSON-RPC shapes; the acceptance behaviour above; finish with a report of at most 8 lines.
2. Run `tools/suit.cmd nemotron`.
3. Run `tools/suit.cmd h1test`. Pass = both questions print hits, `exit(plain)=0`, and the --mode run prints the unsupported-mode line with `exit(mode)=2`.
4. Read `scripts/recall_check.py` yourself and review it against the goal (process always terminated, no db content beyond titles and ids, standard library only).
5. If anything fails, rewrite `briefs/nemotron_task.md` naming the exact defect and the fix, and go to step 2. At most 2 fix rounds, then stop and report.

Report at most 10 lines: rounds used, h1test result, review findings, what Nemotron got wrong (if anything). Claude reruns h1test and reads the code before PASS.
