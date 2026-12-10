# Task T12 for Gemini Neon: search by meaning (local embeddings) in amem-core and the benchmark

Read `AGENTS.md` first. Read and write only files inside this repo. Every shell command in the foreground; keep each under 15 minutes.

Files you may edit: `crates/amem-core/Cargo.toml`, `crates/amem-core/src/lib.rs`, new `crates/amem-core/src/semantic.rs`, `crates/amem-core/src/tests.rs` (add tests, do not change existing asserts), new `crates/amem-core/src/semantic_tests.rs` if you prefer, `crates/amem-bench/Cargo.toml`, `crates/amem-bench/src/main.rs`. Nothing else (no app, no MCP, no docs, no tools).

## Why
Keyword search (FTS5 + bm25) misses paraphrases with no shared words. Claude already checked the dependency (verified, do not re-check it):
- crate `model2vec-rs = { version = "0.6.0", default-features = false, features = ["fancy-regex", "local-only"] }` builds on this MSVC toolchain with no network code.
- `use model2vec_rs::model::StaticModel;` `StaticModel::from_pretrained(dir: &Path, None, Some(true), None) -> anyhow::Result<StaticModel>` loads a local folder holding model.safetensors, tokenizer.json, config.json. `model.encode(&[String]) -> Vec<Vec<f32>>` (L2-normalised with Some(true)), `model.dim()`.
- Models are already downloaded: `data/models/potion-base-8M` (dim 256) and `data/models/potion-retrieval-32M` (dim 512). Load takes 50 to 110 ms; encoding is sub-millisecond per sentence.

## Contract (other tasks build on these exact names)
1. Cargo feature `semantic` on amem-core (optional dep model2vec-rs). The default build must not change: no new dependency without the feature.
2. Schema, always created (no feature gate, additive, `IF NOT EXISTS`):
   `embeddings(memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE, model TEXT NOT NULL, hash INTEGER NOT NULL, vec BLOB NOT NULL)`.
   Foreign keys are already ON in `Store::init`, so deleting a memory removes its row. `vec` = little-endian f32 bytes.
3. Behind `#[cfg(feature = "semantic")]`, module `semantic.rs`:
   - `pub struct Embedder` with `pub fn load(dir: &Path) -> Result<Embedder>`, `pub fn name(&self) -> &str` (the model folder name, e.g. "potion-base-8M"), `pub fn dim(&self) -> usize`, `pub fn embed(&self, texts: &[String]) -> Vec<Vec<f32>>`.
   - `impl Store { pub fn sync_embeddings(&self, e: &Embedder) -> Result<usize> }`: embed every memory whose row is missing or whose `model` or `hash` differs; return how many were (re)embedded. hash = 64-bit FNV-1a of `title + "\n" + body`, stored as i64. Embed text = `title + "\n" + body`. One write transaction (use the existing `self.write`), batches of 64. This single lazy path replaces hooks in add/update/import: any edit changes the hash.
   - `impl Store { pub fn search_semantic(&self, e: &Embedder, query: &str, k: usize) -> Result<Vec<Hit>> }`: calls sync_embeddings, embeds the query, brute-force dot product over all rows (vectors are normalised), top k by score then id. `Hit.score` = cosine; `Hit.snippet` = first 160 chars of body on a char boundary, newlines as spaces. Empty or whitespace-only query returns an empty vec, never an error.
   - `impl Store { pub fn search_hybrid(&self, e: &Embedder, query: &str, k: usize) -> Result<Vec<Hit>> }`: reciprocal rank fusion, score = sum of 1/(60 + rank) over the bm25 top 50 (`self.search`) and the semantic top 50, rank starting at 1; ties by id. Snippet from the bm25 hit when present, else the semantic one. Empty query: empty vec.
   - No `unwrap()` or `expect()` outside tests; no stdout prints.
4. Tests (feature `semantic`), loading the model from `data/models/potion-base-8M` relative to the workspace root (use `env!("CARGO_MANIFEST_DIR")` + `../../data/models/potion-base-8M`). If the folder is missing, the test must FAIL with a clear message (never pass silently). At least:
   - paraphrase: memories "Obsidian vault is my long-term memory store", "GPU training run stalled overnight", "Recipe for masala chai"; query "where do I keep my notes" returns the vault memory first with search_semantic, while `search` (bm25) does not return it at all.
   - sync counts: first sync = n; second sync = 0; after `update` of one memory = 1; after `add` = 1.
   - delete removes the embedding row (count rows in `embeddings`).
   - hybrid: a keyword-only match and a meaning-only match both appear in the hybrid top 5.
   - hostile input ("", "   ", "\"*(OR", 10k chars of emoji) returns Ok without panic for semantic and hybrid.
   - changing model: a second `Embedder` loaded from `data/models/potion-retrieval-32M` re-embeds every row (sync returns n) and dims of stored blobs change from 256*4 to 512*4 bytes.
5. Benchmark (`crates/amem-bench`): feature `semantic` that enables `amem-core/semantic`. New CLI args `--model <dir>` (required when a dense arm runs) and `--arms <comma list>` (default: every existing arm, unchanged behaviour). New arms `dense` (Retr::Dense, search_semantic, no feedback) and `hybrid` (Retr::Hybrid, search_hybrid, no feedback), present only with the feature. Load the Embedder once in main and share it by reference across worker threads (if StaticModel is not Sync, wrap in Arc and say so in the report). Output lines keep the same JSON fields, `arm` = "dense" / "hybrid". Without the feature, the existing bench output must be byte-identical in format and arm list.

## Gates (run all, all must pass)
- `tools/suit.cmd core` (default features: existing 13 tests still pass, nothing new compiled in)
- `tools/suit.cmd semcore` (cargo test -p amem-core --features semantic)
- `tools/suit.cmd semclippy` (clippy -D warnings on amem-core and amem-bench with --features semantic, all targets)
- `tools/suit.cmd mcp` (MCP unaffected)

Report at most 10 lines: files changed, gate results, anything you could not do. Claude reruns every gate, reads the diff and runs the benchmark itself.
