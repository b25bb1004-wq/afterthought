# Task T15 for Gemini Neon: "Calm single column" redesign (replaces T14's constellation look)

Read `AGENTS.md`, then `DESIGN.md` (rewritten today; the operator picked this direction after rejecting the constellation as "too complicated, represents very old systems"; follow it exactly), then `PRODUCT.md`. Read and write only files inside this repo. Every shell command in the foreground, each under 15 minutes. Facts below are verified; do not go and check system files.

REDESIGN of the look and layout only. Keep every function and shortcut working: search + Ctrl+K palette, search modes (Keyword / Meaning / Hybrid, already wired to the Tauri backend in T14, keep api.ts, mock.ts and app/src-tauri behaviour), recent list, open/read/edit/save/delete, wikilinks, connections with link/unlink, comes to mind with reasons and dismiss, dwell-based use, learned event, session trail, graph view, import folder, re-sync, connect AI modal, stats, light/dark from the OS, reduced motion, reduced transparency.

Files you may edit: `app/src/*` (styles.css may be rewritten), `app/index.html`, `app/tests/*.test.mjs`. You may DELETE `app/src/sky.ts` and `app/tests/sky.test.mjs` (DESIGN.md removes the sky). Do not touch app/src-tauri, crates, docs or tools.

Done means:
1. Layout per DESIGN.md: top bar, drawer (closed by default, Ctrl+\ toggles, overlay below 1100 px, push at 1100 px+, state remembered in localStorage), one centred column with title, meta, body, Comes to mind chips, collapsed Connections. No right panel, no sky, no serif, no gradients, no glass.
2. Palette, type and motion exactly as DESIGN.md (both themes as CSS custom properties under prefers-color-scheme). No requestAnimationFrame loops anywhere in the app after load.
3. Tests: add `app/tests/chips.test.mjs` for a pure helper you export (e.g. from a new `app/src/chips.ts`): reason text for each Reason kind ("used together 6x", "linked", "via X", "matches search"), activation to tint step (4 steps, monotonic, clamps outside 0..1), and max-8 truncation with a "show more" count. Keep every other existing test green (remove only sky tests along with sky.ts).

Gates (all must pass): `tools/suit.cmd apptest`, `tools/suit.cmd app`.

Report at most 10 lines. Claude will screenshot the real browser preview in light and dark at 1280 and 900 px wide and judge against DESIGN.md.
