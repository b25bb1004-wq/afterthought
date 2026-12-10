# Afterthought in one page

## The idea
Notes apps make you search. Your own memory does not: think of one thing and related things come to mind on their own. Afterthought tries to do that for notes and for an AI assistant. Open a memory and a side panel shows what "comes to mind", each with the reason in words ("Used together 4x with X", "Linked from X", "Via X").

## How it decides what comes to mind
Three ideas, all old and well tested in cognitive science. None is new here.

1. **Links you make.** `[[wikilinks]]` from an imported Obsidian or markdown folder, or a link added in the app, connect two memories with weight 1.
2. **Links learned from use (Hebbian learning: "used together, wired together").** When two memories are opened in the same session within 30 minutes, the edge between them grows: `w = w + 0.2 (1 - w)`. It saturates at 1, so repeating a pair has diminishing returns. Every edge also fades over time: `w x exp(-days / 30)`, so old habits lose to recent ones. A memory counts as used only after it stays open 5 seconds, so skimming does not teach anything. An AI opening a memory over MCP counts too, so you and your assistant train the same memory.
3. **Spreading activation (from ACT-R, a model of human memory).** The open memory (or the search hits) gets activation 1. Activation flows along edges in proportion to their weight, halving at each hop, for up to 3 hops. A memory's score is its own activation plus what flows in. The highest scores are shown.

Everything is local: one SQLite file with full-text search, no network, no account.

## What the benchmarks showed (honest version)
The full tables are in `results/`. Every number is recall@10 with a 95% confidence interval from a bootstrap over conversations or blocks of commits, so one lucky cluster cannot carry a result.

**LoCoMo** (10 long chat histories, 1535 questions; a question is answered from earlier turns):
- Using the conversation's structure (neighbouring turns) helped: +5.1 points over plain keyword search, in all 10 conversations. But simply adding each hit's neighbours did just as well (+5.0), so this is structure, not clever spreading.
- Learned links did not help: -0.3 with realistic feedback, +1.2 even with perfect feedback, no better than "rank popular turns higher" (+0.8). On LoCoMo only 8.5% of the needed turn pairs had been used together by an earlier question, so there is almost nothing to learn.
- The benchmark caught a flaw in the project's first design. The v1 spreading (personalised PageRank) let unlinked memories keep all their activation while linked ones passed half of theirs on, so used memories sank: learned links scored -2.0 there. The fix was to let spreading only add (v2). v1 is kept as a switch so the failure can be reproduced exactly.

**Git co-change** (flask, fastapi and ripgrep histories, 4008 commits replayed in order; open one file of a commit, predict the other files it touched, learning only from earlier commits). Here reuse really recurs:
- Learning which files go together beats "most often changed" by about 22 points recall@10, in all 73 blocks of commits, and beats "same folder" by about 26. But plain co-occurrence counting (how many earlier commits had both files, known since co-change mining in 2004) gets almost all of that: 58.7 against 59.4 for the Hebbian links.
- What the Hebbian form adds is fading: links that fade over 30 days beat raw counts by +2.9 (+1.5 to +4.3), clearly in flask and ripgrep, not at all in fastapi.
- Spreading beyond direct neighbours did not help: -1.2 (-2.3 to -0.1).

**The conclusion:** learning from use works where use repeats (a working folder, a codebase, a research project) and does nothing where it does not; most of the gain is co-occurrence counting, and fading old links adds a few points on top. The multi-hop spreading expected to matter added nothing in either benchmark, so it stays a small feature, not the headline.

## What is not new
Hebbian memory graphs for AI agents (HeLa-Mem, arXiv 2604.16839), spreading activation over agent memory (SYNAPSE, arXiv 2601.02744), ACT-R's use-based strength and spreading (Anderson, 1990s), and co-change mining of version histories (Zimmermann et al., ICSE 2004) all come first. What this project adds is a working, installable tool (a desktop app plus an MCP server sharing one memory) and a careful ablation that separates structure, popularity, recency and learning, including a reported failure of its own first design.

## Questions to expect
- *Why not embeddings?* Keyword search plus learned links needs no model and runs anywhere; a dense baseline is the next comparison, not yet run.
- *Why did the oracle feedback not help on LoCoMo?* Because the gold turn pairs almost never repeat across questions; learning needs repetition.
- *What stops a popular memory from appearing everywhere?* Edges are row-normalised, decay with time, and "Not related" removes an edge and blocks it from being relearned.
