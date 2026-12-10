<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/mark-dark.svg">
    <img src="docs/brand/mark-light.svg" width="120" alt="Afterthought logo: a dot linked to a ring">
  </picture>
</p>

<h1 align="center">Afterthought</h1>

<p align="center"><b>The note you need comes to mind on its own.</b><br>
A local memory for you and your AI assistant that learns which notes belong together.</p>

<sub>Formerly Active Memory (renamed 2026-12-10). Internal names (`amem-*` crates, `amem-mcp.exe`, the `active-memory` data folder and MCP server name) are unchanged.</sub>

A local memory for you and your AI. Open a note and related notes come to mind on their own, ranked by the links you made and by what you have used together, with the reason shown in words.

![Open a note, related notes come to mind; open one and the link is learned](docs/screenshots/demo.gif)

![Afterthought, light theme](docs/screenshots/app_light.png)

![Graph view: linked notes in grey, links learned from use in coral](docs/screenshots/graph_light.png)

- **Desktop app** (Windows, Tauri v2): one note at a time in a calm single column, with search on Ctrl+K, your notes in a slim drawer, and *Comes to mind* as chips under the note, each with its reason ("Used together 4x with X", "Linked from X"). Import an Obsidian or markdown folder; `[[wikilinks]]` become links.
- **MCP server** (`amem-mcp`): Claude Desktop, Claude Code or Cursor can search, open, add and link memories. What the AI opens counts as use, so you and your assistant train the same memory.
- **Local only**: one SQLite file, full-text search, no network, no account.

How it works, and what the benchmarks did and did not show: [docs/EXPLAINER.md](docs/EXPLAINER.md) (one page).

## Install (Windows)
Download `Afterthought_0.1.0_x64-setup.exe` from [Releases](https://github.com/b25bb1004-wq/afterthought/releases/latest), run it, open the app and import a folder (an Obsidian vault works) or write a memory. The installer is not code-signed yet, so Windows SmartScreen may warn: click *More info*, then *Run anyway*. Only want the MCP server? `amem-mcp.exe` is attached to the release on its own. Or build from source (below).

**Connect your AI:** the app's *Connect AI* button shows ready-to-paste snippets. For Claude Code, with the default per-user install (Command Prompt syntax):

```
claude mcp add active-memory -- "%LOCALAPPDATA%\Afterthought\amem-mcp.exe" --db "%APPDATA%\active-memory\memory.db"
```

MCP tools: `memory_search`, `memory_open` (records a use and returns what comes to mind), `memory_add`, `memory_link`, `memory_unlink` ("not related": removes the edge and stops it being relearned).

**Notes folder as the source of truth:** `amem-mcp --import <folder>` (re)imports a markdown folder or Obsidian vault. It keeps ids and learned links for files it has seen before, and removes memories whose file is gone (deleted, renamed, or moved into a dot-folder). Start the server with `--vault <folder>` to enable `memory_write`, which writes `<folder>/<subfolder>/<title>.md` and indexes it in the same call (it refuses paths outside the folder).

## Build from source
Needs Rust (the pinned stable MSVC toolchain installs itself from `rust-toolchain.toml`), Node 20+, and the MSVC build tools with the Windows SDK.

```
bash tools/build_installer.sh        # release amem-mcp as a sidecar + NSIS installer
cargo test -p amem-core -p amem-mcp  # 12 core tests, 6 MCP tests
python scripts/mcp_smoke.py          # scripted stdio MCP session (11 checks)
cd app && npm install && npm run dev # UI in a browser with an in-memory mock
```

## Search by meaning (optional)

Keyword search (SQLite FTS5, bm25) is the default. `amem-mcp` can also rank by meaning with a small local embedding model: [model2vec potion-base-8M](https://huggingface.co/minishlab/potion-base-8M) (30 MB, MIT, CPU only, no network at run time). Download its three files (`config.json`, `model.safetensors`, `tokenizer.json`) into `models/potion-base-8M/` inside the data folder, next to `memory.db`; or pass `--model <dir>`, or set `AMEM_MODEL`. Then `memory_search` takes `"mode": "keyword" | "meaning" | "hybrid"` (hybrid is reciprocal rank fusion of the two).

Why keyword stays the default: on LoCoMo (1535 questions, recall@10) meaning-only scored 0.484 against 0.590 for keyword, and hybrid tied keyword (+0.3 points, 95% CI -1.6 to +2.4). On the author's own 487-note vault, hybrid found 1 of 10 hand-picked questions that keyword missed and ranked 1 more higher; the other 8 were unchanged. It helps most when you remember the idea but not the words.

## Benchmarks
Recall@10 (share of the needed items found in the top 10). Brackets are 95% confidence intervals from a bootstrap over clusters (conversations, or blocks of 200 commits), and the last column counts clusters where the arm won/lost/tied. Raw scores: `results/`.

**Git co-change** (flask, fastapi, ripgrep; 4008 commits replayed in order; open one file of a commit, predict the others, learning only from earlier commits):

| Ranking | R@10 | Comparison |
|---|---|---|
| Same folder, then recent | 33.8 | |
| Most often changed | 36.9 | |
| Most recently changed | 41.3 | |
| Raw co-change counts (classic co-change mining) | 58.7 | +21.8 [+18.3, +25.5] over most often, 73/0/0 |
| Hebbian co-use links | 59.4 | +0.7 [+0.2, +1.3] over raw counts |
| Hebbian links + 30-day fading | **61.6** | +2.9 [+1.5, +4.3] over raw counts, 51/22 blocks |
| Hebbian + fading + 3-hop spreading (app default) | 61.1 | spreading -0.5 vs direct links |

**LoCoMo** (10 long chat histories, 1535 questions, adversarial category excluded):

| Ranking | R@10 | vs keyword search |
|---|---|---|
| BM25 keyword search | 59.0 | |
| + neighbouring turns | 64.0 | +5.0 [+3.1, +7.3], 10/0/0 |
| + spreading over neighbouring turns | 64.1 | +5.1 [+4.0, +6.3], 10/0/0 |
| + learned links, realistic feedback | 58.7 | -0.3 [-0.8, +0.2] |
| + learned links, perfect feedback | 60.2 | +1.2 [+0.7, +1.7], but popularity alone gives +0.8 |

Reading: learning which items go together is mostly co-occurrence counting, and it pays off where use repeats (a codebase), not where it rarely does (only 8.5% of LoCoMo's needed turn pairs were ever used together earlier). What the Hebbian form adds over plain counts is fading of old links (+2.9). Multi-hop spreading added nothing in either benchmark; the app keeps 3 hops so notes without direct links still get suggestions, at a cost of 0.5 points here. The first spreading design (personalised PageRank) made used memories sink and scored -2.0 with perfect feedback; it is kept as `amem-bench --v1` so the failure reproduces.

Reproduce: `cargo run --release -p amem-bench` (LoCoMo: put `locomo10.json` from the snap-research/locomo GitHub repo in `data/locomo/`), `cargo run --release -p amem-bench --bin cochange -- --repo <git clone> --name <label>`, then `python scripts/score.py <jsonl> [--compare cochange]`.

## Layout
`crates/amem-core` memory store, learning and recall (the contract is `src/lib.rs`) · `crates/amem-mcp` MCP stdio server · `crates/amem-bench` benchmarks · `app/` desktop app · `docs/SPEC.md` exact spec · `LOOP.md` build log.

## Prior art and credits
Hebbian memory graphs for LLM agents (HeLa-Mem, arXiv 2604.16839), spreading activation over agent memory (SYNAPSE, arXiv 2601.02744), ACT-R declarative memory, and co-change mining (Zimmermann et al., ICSE 2004) came first; this project is an installable tool plus an honest ablation, not a new mechanism.

Idea and direction: Arnav Yadav. Code written with AI pair programmers (Claude and Gemini), every change reviewed against the tests and benchmarks above.

License: MIT.
