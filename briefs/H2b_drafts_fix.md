Task H2b (retry of H2; do it yourself, no delegate_task). Write every path with forward slashes. Work in C:/Users/ADMIN/Workspace/1-projects/active-memory. Edit exactly two files: docs/drafts/awesome_mcp_servers.md and docs/drafts/reddit_posts.md. Read briefs/H2_drafts.md for the facts and rules.

Defects found by the reviewer (fix all, change nothing else in substance):
1. Both files use em dashes (the character U+2014). Replace every one with a comma, a colon, a full stop or parentheses. After editing, run: grep -c $'\u2014' on both files and confirm 0.
2. Both files leave out the new feature, which is the point of this round. Add search by meaning: optional local embeddings (model2vec potion-base-8M, 30 MB, MIT, CPU, no network), modes keyword (default) / meaning / hybrid, memory_search takes "mode". Add the honest results exactly: on LoCoMo meaning-only is worse than keyword (0.484 vs 0.590 recall@10), hybrid ties keyword (+0.3 points, 95% CI -1.6 to +2.4); on the author's own 487-note vault hybrid fixed 1 of 10 hand-picked questions keyword missed and improved 1 more, the other 8 unchanged; keyword stays the default.
3. The awesome list entry line must stay under 30 words in its sentence and keep the exact prefix `- [b25bb1004-wq/afterthought](https://github.com/b25bb1004-wq/afterthought) 🦀 🏠 🪟 - `.
4. Each Reddit body stays 150-250 words: cut older benchmark detail to make room (keep the ~22 points co-change result in one sentence, drop the 8.5% and multi-hop detail).

Final report: at most 4 lines with the em-dash counts and the two body word counts.
