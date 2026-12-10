# Reddit posts for Afterthought

## r/ObsidianMD

**Title:** Afterthought: local desktop app that learns which notes belong together (Windows, free, MIT)

**Body:**

You have a vault with hundreds of notes. Search works when you know what to type. But often you open one note and the related one sits three folders away with no wikilink between them.

Afterthought is a local desktop app (Windows-first, Tauri v2) that imports your Obsidian folder, keeps your wikilinks, and learns new links from use. When you open a note, a side panel shows "Comes to mind" with activation bars and reasons like "Used together 4x with X" or "Linked from X." The same memory is shared with an MCP server so Claude Desktop, Claude Code, or Cursor can search, open, and link notes, and what the AI opens trains the same graph.

Honest numbers: Git co-change (4008 commits): learned links beat popularity by ~22 points recall@10. Search by meaning is optional: local embeddings (model2vec potion-base-8M, 30 MB, MIT, CPU, no network) with modes keyword (default), meaning, hybrid; memory_search takes a mode parameter. LoCoMo (1535 questions): meaning-only 0.484 vs keyword 0.590; hybrid ties keyword (+0.3, 95% CI -1.6 to +2.4). On author's 487-note vault hybrid fixed 1 of 10 questions keyword missed, improved 1 more, 8 unchanged. Keyword stays default.

Local only: one SQLite file, full-text search, no network, no account. MIT license, free. Installer at releases (not code-signed, SmartScreen may warn). Or `amem-mcp.exe` alone for just the MCP server.

Repo: https://github.com/b25bb1004-wq/afterthought

Feedback welcome, especially from people who try it on a real vault and see where "Comes to mind" helps or misses.

---

## r/ClaudeAI

**Title:** Afterthought: local MCP server that gives Claude a memory which learns from what you both open (Windows, MIT)

**Body:**

Claude forgets context between sessions. You can paste notes, but the connections between them stay in your head. Afterthought adds a local MCP server (`amem-mcp.exe`) that shares one memory between you and Claude. Tools: `memory_search`, `memory_open`, `memory_add`, `memory_link`, `memory_unlink` ("not related" removes the edge and blocks relearning).

How it works: your notes (Obsidian or markdown folder) import as memories with wikilinks as edges weight 1. When two memories are open in the same 30-minute window (you or the AI), the edge grows by `w + 0.2(1-w)` saturating at 1. Edges fade `w * exp(-days/30)` so recent habits win. Spreading activation flows up to 3 hops, halving each step.

Benchmarks: Git co-change (4008 commits): learned links beat "most often changed" by ~22 points recall@10. Search by meaning is optional: local embeddings (model2vec potion-base-8M, 30 MB, MIT, CPU, no network) with modes keyword (default), meaning, hybrid; memory_search takes a mode parameter. LoCoMo (1535 questions): keyword 59.0 recall@10; meaning-only 0.484, hybrid ties keyword (+0.3, 95% CI -1.6 to +2.4). On author's 487-note vault hybrid fixed 1 of 10 questions keyword missed, improved 1 more, 8 unchanged. Keyword stays default.

Windows-first, Tauri v2 desktop app included if you want a UI. One SQLite file, no network, no account. MIT license, free. Connect Claude Code with:

```
claude mcp add active-memory -- "%LOCALAPPDATA%\Afterthought\amem-mcp.exe" --db "%APPDATA%\active-memory\memory.db"
```

Repo: https://github.com/b25bb1004-wq/afterthought

Looking for feedback from people who wire it into a real workflow, where the learned links actually surface the right note, and where they don't.