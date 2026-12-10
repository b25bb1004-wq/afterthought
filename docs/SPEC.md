# Afterthought (formerly Active Memory): spec v1.2 (2026-12-05; v1.1 after Gemini Neon's review in docs/reviews/neon_spec_2026-12-05_raw.md, v1.2 additive spreading after the benchmark)

## What it is
A desktop app (Windows first, Tauri v2) plus an MCP server that gives a person, and the AI tools they use, an **active memory**: when you open or search one memory, related memories "come to mind" on their own, the way one thought pulls up others.

The difference from a notes app or a vector store: related memories are found by **spreading activation** over a graph, and the graph **learns from use**. Memories you open together get a stronger link (Hebbian: fire together, wire together), and links you stop using fade.

Local-first: one SQLite file on the user's machine, no network, no account.

## Honest position (prior art)
The mechanism is published: HeLa-Mem (arXiv 2604.16839, ACL 2026) does Hebbian co-activation, decay and spreading activation for LLM agent memory; SYNAPSE (arXiv 2601.02744) does spreading activation with decay; ACT-R (1990s) had use-based strength, decay and spreading from context. Our contribution is (1) an installable product that a person and their AI clients share, with explanations of why each memory came to mind, and (2) a benchmark ablation that separates learned links from conversation structure. We never claim to have invented the mechanism.

## Layout (Cargo workspace, toolchain pinned to stable MSVC in rust-toolchain.toml)
```
crates/amem-core   library: store, search, graph, activation, Hebbian learning, markdown import
crates/amem-mcp    binary: MCP server over stdio (JSON-RPC 2.0), uses amem-core on the same DB file
crates/amem-bench  binary: LoCoMo retrieval benchmark (writes JSON lines; scored by scripts/score.py)
app/               Tauri v2 desktop app, vanilla TypeScript + Vite frontend, src-tauri uses amem-core
docs/              SPEC.md (this), EXPLAINER.md (one page, how it works and why the numbers are what they are)
```

## Data model (SQLite, WAL mode, foreign keys on)
- `memories(id INTEGER PK, title TEXT, body TEXT, source TEXT NULL, created_at INT ms, updated_at INT ms, uses INT default 0)`
- `memories_fts` FTS5 table over (title, body), kept in sync by triggers; search ranks with bm25().
- `edges(a INT, b INT, kind TEXT CHECK(kind IN ('link','hebb')), weight REAL, count INT, last_at INT ms, PRIMARY KEY(a,b,kind))`. Stored once per unordered pair with a < b; treated as undirected.
- `uses(id INT, session TEXT, at INT ms)`: every open by the app or an AI client.

## Core API
The contract is the public surface of `crates/amem-core/src/lib.rs` (types, `Store` methods, `default_db_path()`, `now_ms()`); read it, do not copy it. Behaviour other crates rely on:
- `add` never counts as a use; callers decide when to `touch`.
- `search` and `recall` never fail on odd input or an empty query; they return an empty list.
- `link(a, a)` is a no-op; `update`, `delete` and `touch` on a missing id return an error.
- `unlink(a, b)` = "not related": removes every edge between them and blocks Hebbian re-learning; an explicit `link` clears the block, a folder re-import does not.
- `Cue { query, open_ids, exclude_ids, exclude_seeds }`; `Suggestion` has `snippet`; `Reason.kind` is `linked | used_together | matches_search | via` (via = the bridge node of a multi-hop suggestion).
- `Edge.weight` is the effective (decayed) weight at the `now` passed in.
- `data_version()` changes when another process commits: the app polls it about every 1.5 s to refresh.
- Writes use `BEGIN IMMEDIATE` so the app and several MCP servers can share one WAL file. `Store` is `Send`; wrap it in a `Mutex` in Tauri.

## Mechanism (exact, so the benchmark and the explainer match the code)
1. **Hebbian update** (`touch_at`): record the use; for each distinct other memory j used in the same session within `window_min` minutes (at most the last `window_uses` uses), update the `hebb` edge: `w = w_old * exp(-(now - last_at) / tau)`, then `w = w + eta * (1 - w)`, `count += 1`, `last_at = now`. Weights stay in (0, 1]. No self edges.
2. **Effective weight** at time now: link edges `w_link * weight`; hebb edges `w_hebb * weight * exp(-(now - last_at)/tau)`. Edges of both kinds between the same pair add up.
3. **Seeds** `a0`: open ids (1.0 each) and the top `seed_hits` FTS hits (`score / max_score`) are normalised separately, then mixed `beta_open * open + (1 - beta_open) * query` (beta_open 0.7), so one open note is not drowned by 20 hits.
4. **Spreading** (v2, additive, ACT-R style; `steps` hops, `g = 1 - alpha`): `a = a0 + g P^T a0 + g^2 (P^T)^2 a0 + ...`, where P is the effective weight matrix row-normalised over each node's neighbours. Spreading only adds, so a memory never loses its own score by having links. Only the subgraph reachable within `steps` hops is loaded. v1 was personalised PageRank (`a = alpha a0 + (1 - alpha) P^T a`, edgeless nodes keep their mass); the LoCoMo benchmark showed it made used (linked) memories sink, so it remains only as the ablation `Params.conserve_mass` / `amem-bench --v1` (results/locomo_v1_ppr_r10.txt).
5. **Output**: rank by `a` (optionally `a / degree^hub_penalty` for non-seeds; default 0, the benchmark decides). Drop `exclude_ids`, and all seeds if `exclude_seeds`. Reasons: up to two strongest direct edges from a seed (`linked`, `used_together` with count), `matches_search` for search seeds, else `via` the predecessor that sent the node the most mass.

## MCP server (amem-mcp)
- stdio JSON-RPC 2.0, MCP protocol: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`. Hand-written with serde_json (no SDK), logs to stderr only.
- DB path: `--db <path>`, else env `AMEM_DB`, else the same default the app uses (`%APPDATA%/active-memory/memory.db`; on macOS/Linux the platform data dir).
- Session id: one per server process (`mcp-<pid>-<start ms>`), so an AI's opens in one conversation wire together.
- Tools:
  - `memory_search {query, k=5}` → hits plus `comes_to_mind` (recall with the query as cue, exclude hit ids, k=5). Does not count as use.
  - `memory_open {id}` → full memory plus `comes_to_mind` (recall from this id). Counts as use (touch).
  - `memory_add {title, body}` → new id. Not a use (batch adds by an AI must not wire together).
  - `memory_link {a, b}` → static link.
  - `memory_unlink {a, b}` → "not related".
- Tag the session with the client name from `initialize` (`mcp-<clientName>-<pid>-<ms>`) so the app can show which AI used what.
- Results as MCP text content holding pretty JSON.

## Desktop app (app/, Tauri v2)
- Three panes: left = search box + results / recent list; centre = the open memory (title and body editable, save, delete); right = **Comes to mind** panel: suggestions with an activation bar and reason chips ("used together 4x with X", "linked from Y"). Clicking one opens it, which is a use.
- Top bar: New memory, Import folder (markdown or Obsidian vault; `[[wikilinks]]` become links), Connect AI (shows the MCP config JSON for Claude Desktop / Claude Code / Cursor with the real exe and DB paths, copy button), stats.
- Light and dark theme from the OS setting; calm, readable, no neon glow. Keyboard: Ctrl+K search, Ctrl+N new, Esc back to search.
- The app session id is one per app run. Opening a memory counts as a use only after 5 s on screen or an edit, so skimming does not wire junk links. Clicking a suggestion opens it (same rule).
- Each suggestion has a "Not related" (x) button = `unlink`.
- Live refresh: poll `data_version` every 1.5 s; when it changes, reload the list and the Comes to mind panel (MCP writes appear without a restart).
- Re-sync folder button = re-import the last folder (idempotent by file path).
- No graph view in v1: `neighbors` shows as a list under the open memory.
- Tauri commands mirror the core API (`search`, `open_memory` = get + touch + recall, `add_memory`, `update_memory`, `delete_memory`, `recall`, `list_recent`, `import_dir`, `stats`, `neighbors`, `mcp_config`).

## Benchmark (amem-bench, LoCoMo)
- Each conversation turn (`dia_id` like `D1:3`) is one memory, text `"<speaker>: <text>"`. Questions in file order are the stream; 10 conversations, 1986 questions. Evidence ids are split on spaces and semicolons; malformed ones dropped and counted.
- Metric: evidence recall@k (k = 5 and 10) and full recall (all evidence in top k), per category (1 multi-hop, 2 temporal, 3 open-domain, 4 single-hop, 5 adversarial). Every arm returns exactly k items.
- Arms: `bm25`; `bm25_adj` (top hits interleaved with their neighbouring turns until k); `spread_adj` (spreading over adjacency links only); `hebb_gold` (spreading over Hebbian edges learned from earlier questions' gold evidence, no adjacency); `spread_adj_hebb_gold`; `spread_adj_hebb_self` (feedback = the arm's own top 3, realistic). Time = question index (one step per question, tau large) so decay does not dominate.
- Prequential: question q is answered before its own feedback is applied (assert in code). Hebbian arms run over 5 question orders (file order and 4 shuffles).
- Added after review: `freq` baseline (ACT-R base level: BM25 plus a boost by how often a memory was used before, no pairwise edges) to separate pairwise learning from popularity; `dense` (bge-small or MiniLM on CPU) and `hybrid` (RRF of BM25 and dense) baselines; `hebb_gold` is reported as an oracle upper bound only; category 5 (adversarial) reported separately and excluded from totals and from self-feedback.
- Second benchmark, where reuse really recurs: **git co-change** on 2 to 3 public repos. Each file is a memory, import statements are links, each multi-file commit in time order is one event (real timestamps, so decay is tested). Tasks: open one changed file, predict the others; commit message, predict the files. Touch after scoring.
- Scoring: `scripts/score.py`, cluster bootstrap by conversation (questions within a conversation share the graph) plus per-conversation agreement. A claim needs the CI to exclude 0 and most conversations to agree.
- Known ceiling, measured before building: only 161 of 1898 gold evidence pairs (8.5%) were co-used by an earlier question, so learned links can help at most a small part of LoCoMo.

## Quality bar (each item is checked, not assumed)
1. `cargo test -p amem-core` passes, including: Hebbian update math, decay, no self edges, PPR mass conserved, exclusion, via reasons, unlink blocks, data_version across connections, delete cascades, FTS sync after update, wikilink import.
2. `cargo clippy --workspace -- -D warnings` clean.
3. MCP server answers a scripted stdio session (initialize, tools/list, add, search, open, unlink, error cases) with valid JSON-RPC; tested by `scripts/mcp_smoke.py`.
4. Desktop app builds (`npm run tauri build`) and runs; the flow import, search, open, comes-to-mind, edit works, checked by screenshots in light and dark theme.
5. Benchmark runs end to end on CPU, writes per-question results, the scorer prints a table with CIs; prequential assert holds.
6. README with install, MCP setup and the benchmark table with real numbers; EXPLAINER.md one page.
7. No personal data in the repo; no network calls in the app or server.
