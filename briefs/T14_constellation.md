# Task T14 for Gemini Neon: "Living constellation" redesign of the desktop app

Read `AGENTS.md`, then `DESIGN.md` (the full visual spec, operator-approved; follow it exactly), then `PRODUCT.md`. Read and write only files inside this repo. Every shell command in the foreground, each under 15 minutes. Facts below are already verified; do not go and check system files.

This is a REDESIGN: keep every function, control, keyboard shortcut and behaviour the app has today (search, Ctrl+K palette, recent list, open/read/edit/save/delete, wikilinks, connections with link/unlink, comes to mind with reasons, dwell-based use, learned toast, session trail, graph view, import folder, re-sync, connect AI modal, stats, light/dark from the OS, reduced motion, reduced transparency). Replace the look: the Apple Liquid Glass styling (wallpaper, glass panes, system blue) goes away completely.

Files you may edit: everything under `app/src/` (styles.css may be rewritten), `app/index.html`, `app/tests/*.test.mjs` (add tests; do not weaken existing asserts), `app/src-tauri/Cargo.toml`, `app/src-tauri/src/*.rs`. Nothing else (not crates/, not docs, not tools).

## Assets already in place
- Fonts: `app/src/fonts.css` holds @font-face rules for Geist (variable, 400-600), Instrument Serif (400 + italic) and Geist Mono 400, files in `app/src/fonts/`. Import it from styles.css (`@import "./fonts.css";`) or link it in index.html. No other fonts, no CDN.

## Build
1. Restyle the shell per DESIGN.md: left rail, sky workspace with the floating note sheet, Comes to mind list on the right. Both palettes (night / star atlas) as CSS custom properties switched by `prefers-color-scheme`. Theme selection colour, caret, scrollbars, focus rings. Empty, loading and error states as DESIGN.md says.
2. The sky (`app/src/sky.ts`, new): a `<canvas>` behind the sheet. Deterministic star dust (seeded PRNG), memory stars for the open note and its comes-to-mind suggestions, filaments, the draw-in plus one pulse on open/refresh, amber glow on a learned event, slow twinkle that stops when `document.hidden` or after 20 s without input, click a star = open that note, hover sync with the Comes to mind list. Device-pixel-ratio aware, resizes with the window. Pure functions for layout and the PRNG exported so they can be unit-tested. Cap the frame loop at 30 fps and stop it completely when nothing animates.
3. Search modes: a segmented control under the search box (Keyword / Meaning / Hybrid). `api.search(query, k, mode)` passes `mode`; new `api.searchModes(): Promise<string[]>` calls Tauri command `search_modes`. Meaning and Hybrid are disabled (with a tooltip "Needs the local model in <data dir>/models/potion-base-8M") when the list lacks them. Remember the last mode in localStorage. `mock.ts` must support all three modes (meaning = any word overlap ignoring case, fine for the mock) and report all three.
4. Tauri backend (`app/src-tauri`): enable amem-core feature `semantic` (`amem-core = { ..., features = ["semantic"] }`). API you can rely on (built and tested in T12): `amem_core::Embedder::load(dir: &Path) -> anyhow::Result<Embedder>`, `Store::search_semantic(&self, e: &Embedder, q: &str, k: usize)`, `Store::search_hybrid(...)`, both returning `Vec<Hit>` like `Store::search`. Model folder: env `AMEM_MODEL` if set, else `<folder of default_db_path()>/models/potion-base-8M`; load lazily on first use and cache it in the app state (Mutex<Option<Embedder>>). `search` command gains `mode: Option<String>` (absent = keyword, unknown value = error string). New command `search_modes` returns `["keyword"]` plus `"meaning","hybrid"` when the model folder exists. Register it.
5. Tests: add `app/tests/sky.test.mjs`: PRNG is deterministic for a seed; star layout places N stars with no two closer than 24 px inside the given rect; filament list matches the suggestions (one per suggestion, colour class by reason kind). Keep every existing test green.

## Gates (all must pass)
- `tools/suit.cmd apptest`
- `tools/suit.cmd app` (npm build + clippy -D warnings on the Tauri crate)

Report at most 10 lines: files changed, gate output tails, what you could not do. Claude will drive the real app and the browser mock, screenshot night and star-atlas themes, check reduced motion, idle CPU and contrast, and judge against DESIGN.md.
