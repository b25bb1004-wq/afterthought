# Reddit posts for Afterthought

## r/ObsidianMD

**Title:** I made a local app that learns which of your notes belong together from what you open (Windows, free, MIT)

**Body:**

Search works when you know what to type. But often the note you need sits three folders away from the one you have open, with no wikilink between them.

Afterthought imports your vault (wikilinks become links) and then learns from use. Open two notes close together and the link between them grows; links you stop using fade over about a month. Open a note and the related ones show up under it as "Comes to mind", each with its reason in words: "used together 4x", "linked", "via X". Wrong suggestion? Dismiss it and it is not relearned.

It also ships an MCP server, so Claude or Cursor can search and open the same notes. What the AI opens trains the same links as what you open.

Honest numbers: on 4008 commits of a real repo, learned links beat "most often used" by about 22 points recall@10. Optional search by meaning (a 30 MB local model) did not beat keyword search on LoCoMo, so keyword stays the default.

Local only: one SQLite file, no network, no account. The installer is not code-signed yet, so SmartScreen may warn.

https://github.com/b25bb1004-wq/afterthought

I would like to hear where "Comes to mind" helps on a real vault and where it misses.

---

## r/ClaudeAI

**Title:** A local MCP memory for Claude that learns which notes go together from what you both open (Windows, MIT)

**Body:**

Afterthought is a local MCP server (`amem-mcp.exe`) that gives you and Claude one shared memory. Tools: `memory_search`, `memory_open`, `memory_add`, `memory_link`, `memory_unlink` (marks two notes as not related, so the link is not relearned).

How it learns: import an Obsidian or markdown folder; wikilinks become links. Two notes opened within 30 minutes of each other (by you or by Claude) strengthen their link by `w += 0.2(1 - w)`. Learned links fade as `exp(-days/30)`. Opening a note spreads activation up to 3 hops (personalised PageRank), and the results come back with reasons like "used together 4x".

Benchmarks: on 4008 commits of a real repo, learned links beat "most often changed" by about 22 points recall@10. Search by meaning is optional (model2vec potion-base-8M, 30 MB, CPU, no network): on LoCoMo (1535 questions, recall@10) meaning-only scored 0.484 against 0.590 for keyword, and hybrid tied keyword. So keyword is the default and `"mode": "hybrid"` is there when you want it.

One SQLite file, no network, no account. A small desktop app is included if you want to read notes yourself. Connect Claude Code:

```
claude mcp add afterthought -- "%LOCALAPPDATA%\Afterthought\amem-mcp.exe"
```

https://github.com/b25bb1004-wq/afterthought

Feedback welcome, especially from people who wire it into a real workflow.
