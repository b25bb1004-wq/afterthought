# Task T13 for Gemini Neon: search modes in the MCP server

Read `AGENTS.md` first. Read and write only files inside this repo. Every shell command in the foreground, each under 15 minutes.

Files you may edit: `crates/amem-mcp/Cargo.toml`, `crates/amem-mcp/src/main.rs`, `crates/amem-mcp/src/server.rs`, `crates/amem-mcp/src/tools.rs`, `crates/amem-mcp/src/tests.rs` (add tests, do not weaken existing asserts), `scripts/mcp_smoke.py` (add checks only). Nothing else.

## Already built and verified (T12, do not change amem-core)
With amem-core feature `semantic`: `amem_core::Embedder::load(dir: &Path) -> Result<Embedder>`, `Store::search_semantic(&self, e: &Embedder, query: &str, k: usize) -> Result<Vec<Hit>>`, `Store::search_hybrid(&self, e, query, k) -> Result<Vec<Hit>>` (same `Hit` as `Store::search`). Models on disk: `data/models/potion-base-8M` (the one we ship), `data/models/potion-retrieval-32M`.
Benchmark result: keyword stays the default; meaning and hybrid are opt-in.

## Contract
1. amem-mcp feature `semantic` = ["amem-core/semantic"], and make it a DEFAULT feature of amem-mcp (`default = ["semantic"]`). Code must still compile with `--no-default-features` (cfg-gate the semantic paths; without the feature, mode meaning/hybrid returns the tool error below).
2. Model location, resolved once at startup: flag `--model <dir>`, else env `AMEM_MODEL`, else `<data dir>/models/potion-base-8M` where data dir is the parent folder of `amem_core::default_db_path()` (only if that folder exists). No model found = keyword only. Do not load the model at startup: load lazily on the first meaning/hybrid call and cache it in the Server (`Option<Embedder>`). A load failure is a tool error, not a crash.
3. `memory_search` input schema gains `"mode": {"type": "string", "enum": ["keyword", "meaning", "hybrid"], "default": "keyword", "description": ...}`. Behaviour:
   - absent or "keyword": exactly today's behaviour and output.
   - "meaning" -> search_semantic, "hybrid" -> search_hybrid; `comes_to_mind` is computed the same way as today (query as cue, exclude hit ids).
   - meaning/hybrid with no model: tool result with isError true and text `search by meaning needs a model folder: pass --model <dir> or set AMEM_MODEL`.
   - any other value: isError true, text naming the allowed values.
   - The output JSON gains `"mode": "<mode used>"`.
   - Unknown extra arguments keep being ignored as today.
4. `--help` text mentions `--model <dir>`. No stdout prints except JSON-RPC; no unwrap/expect outside tests.

## Tests (in crates/amem-mcp/src/tests.rs)
- tools/list: memory_search schema has the mode enum with the three values.
- mode absent and mode "keyword" give identical hits.
- mode "hybrid" with no model configured -> isError with the exact text above.
- mode "bogus" -> isError.
- with the model at `data/models/potion-base-8M` (path from `env!("CARGO_MANIFEST_DIR")`/../../data/models/potion-base-8M; if missing the test FAILS with a clear message): add "Obsidian vault is my long-term memory store" and "Recipe for masala chai"; query "where do I keep my notes" with mode "meaning" returns the vault memory first, and with mode "keyword" does not return it.
- `scripts/mcp_smoke.py`: one extra check that `memory_search` accepts `"mode": "keyword"`.

## Gates (all must pass; you can run them)
- `tools/suit.cmd mcp` (fmt + clippy -D warnings + tests, default features = semantic on)
- `tools/suit.cmd smoke`
- `tools/suit.cmd core` (unchanged, 13 tests)

Report at most 10 lines. Claude reruns the gates, reads the diff, and checks `--no-default-features` compiles.
