## Search by meaning (optional)

Afterthought can rank results by semantic similarity using a local embedding model. The model is model2vec potion-base-8M (30 MB, MIT license, CPU only, no network). Download the model folder and place it at `models/potion-base-8M/` inside the data folder (next to `memory.db`), or pass `--model <dir>` to `amem-mcp`, or set the `AMEM_MODEL` environment variable.

Three search modes are available:
- **keyword** (default): BM25 full-text search only
- **meaning**: embedding similarity only
- **hybrid**: reciprocal rank fusion of keyword and meaning scores

Honest results: on LoCoMo (1535 questions, recall@10) meaning-only scored 0.484 versus 0.590 for keyword; hybrid tied keyword at +0.3 points with a 95% confidence interval of -1.6 to +2.4. On the author's 487-note vault hybrid fixed 1 of 10 hand-picked questions keyword missed and improved 1 more; the other 8 were unchanged. Keyword remains the default.