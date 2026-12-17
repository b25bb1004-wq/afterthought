# AGENTS.md: how every agent works in this repo (Claude and Gemini Neon alike)

Two co-CTOs build Afterthought (formerly Active Memory): Claude (plans the core, builds amem-core and amem-bench, integrates, judges, commits) and Gemini Neon (builds amem-mcp and the app/ frontend, reviews). Same rules for both. The spec is `docs/SPEC.md`; the board and round log are `LOOP.md`. Read both before you change anything.

## Working method (the operator's "fable loop", same as Claude's)
1. **Read the request twice.** Pick out the deliverable, the files you may touch, and what "done" looks like as an observable check. Stay inside your task; report other problems instead of fixing them.
2. **Look before you change.** Read every file you will edit in full, and the interfaces you depend on (`crates/amem-core/src/lib.rs` is the contract). Reuse what exists. Never guess an API: for library questions (Tauri v2, serde, MCP protocol) use the Context7 docs tool (`resolve-library-id`, then `query-docs`) instead of memory; Tauri v1 and v2 differ a lot.
3. **Work in checkable steps.** Smallest complete version first, then widen. Change one thing, then run its check.
4. **Prove it before you say done.** Run the gate for your part (below) and read the output. "Should work" is not done. A test that passes whether or not the code is right proves nothing.
5. **Report honestly**, at most 10 lines, at the end of your reply: what you built, which gate you ran and its result (paste the last lines), what you did not verify and why, anything you decided on the operator's behalf.

## Rules
- No new dependencies beyond what the spec names without saying why in your report. No network calls in the app or the MCP server.
- No secrets, keys, personal data or absolute personal paths in any committed file.
- Do not run git. Claude reviews the diff and commits (authored as the operator).
- Every shell command in the foreground, each under 10 minutes. Do not start background tasks; print mode ends when you go idle.
- Do not edit files outside your task's list, and never edit `crates/amem-core` (ask in your report if the contract is missing something).
- Code style: small functions, comments only for the why, errors propagated (no unwrap in non-test code paths a user can hit).
- UI (app/): "Calm single column" (operator 2026-12-10), spec in `DESIGN.md` at the repo root (replaces Living constellation and Apple Liquid Glass). The graph view is the exception: a dark note galaxy by the operator's word on 2026-12-17 (`DESIGN.md`, Graph view); keep it dark, and keep its constant motion inside the limits `DESIGN.md` sets (30 frames a second at most, paused when hidden, still under reduced motion). Light and dark from the OS setting, no purple, keyboard reachable, visible focus, text contrast at least 4.5:1, reduced motion and reduced transparency respected.

## Shell (fixed commands; type them exactly as written, nothing else is allowed)
- `tools/suit.cmd ping`: checks the toolchain.
- `tools/suit.cmd core`: runs the core tests (read only for you).
- `tools/suit.cmd mcp`: fmt + clippy (warnings are errors) + tests for amem-mcp. This is the MCP gate.
- `tools/suit.cmd smoke`: builds amem-mcp and runs `scripts/mcp_smoke.py` (a scripted stdio session).
- `tools/suit.cmd app`: npm install + `npm run build` in app/ + clippy on the Tauri crate. This is the app gate.
- `tools/suit.cmd apptest`: runs the frontend unit tests (`node --test app/tests/`; tests are `.test.mjs` files that may import `../src/*.ts`, Node strips the types).
- `tools/suit.cmd tauri-info`: prints the Tauri environment (`npm run tauri info`).

## Skills
The operator's skill library is readable at the added directory `claude-home/skills/<name>/SKILL.md`. Useful here: `fable-loop` (the method above, in full), `verify-before-commit-push`, `web-design-guidelines`, `ui-ux-pro-max`, `make-interfaces-feel-better` if present. Read a skill when your task matches it; skills describe methods and grant no permissions.
