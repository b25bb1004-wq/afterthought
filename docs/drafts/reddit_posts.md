# Reddit posts for Afterthought

Media for both posts: `~/Workspace/4-media/afterthought/` (demo.mp4, demo.gif, app_light.png, app_dark.png, graph_light.png). Post one sub first, the other a day later.

## r/ObsidianMD

**Title:** Your vault remembers what you wrote. I built something that remembers what you used together.

**Flair:** Showcase

**Post type:** Images & Video. Upload in this order, captions as written:
1. `demo.mp4` (14 s): "Open a note, related notes come to mind. Open one and the link is learned."
2. `app_light.png`: "One note at a time. Each suggestion says why it is there."
3. `graph_light.png`: "Grey = your wikilinks. Coral = links learned from use."
4. `app_dark.png`: "Dark mode follows Windows."

Then put the body below as the first comment (image posts keep the body short), or use a Text post and paste the images inline where marked.

**Body:**

Search works when you know what to type. But often the note you need sits three folders away from the one you have open, with no wikilink between them.

Afterthought imports your vault (wikilinks become links) and then learns from use. Open two notes close together and the link between them grows; links you stop using fade over about a month.

[image: app_light.png]

Open a note and the related ones show up under it as "Comes to mind", each with its reason in words: "used together 4x", "linked", "via X". Wrong suggestion? Dismiss it and it is not relearned.

It also ships an MCP server, so Claude or Cursor can search and open the same notes. What the AI opens trains the same links as what you open.

Honest numbers: on 4008 commits of a real repo, learned links beat "most often used" by about 22 points recall@10. Optional search by meaning (a 30 MB local model) did not beat keyword search on LoCoMo, so keyword stays the default.

Local only: one SQLite file, no network, no account. The installer is not code-signed yet, so SmartScreen may warn.

Links:
- Code (MIT): https://github.com/b25bb1004-wq/afterthought
- Installer and `amem-mcp.exe`: https://github.com/b25bb1004-wq/afterthought/releases/latest
- How it learns, with the maths: https://github.com/b25bb1004-wq/afterthought/blob/main/docs/EXPLAINER.md
- Benchmarks and how to rerun them: https://github.com/b25bb1004-wq/afterthought#benchmarks

I would like to hear where "Comes to mind" helps on a real vault and where it misses.

---

## r/ClaudeAI

**Title:** I gave Claude a memory that works like ours: things used together get recalled together (local MCP, free)

**Flair:** Built with Claude (or MCP)

**Post type:** Text post with `demo.mp4` inline at the marked spot, `graph_light.png` at the second mark.

**Body:**

[video: demo.mp4]

Afterthought is a local MCP server (`amem-mcp.exe`) that gives you and Claude one shared memory. Tools: `memory_search`, `memory_open`, `memory_add`, `memory_link`, `memory_unlink` (marks two notes as not related, so the link is not relearned).

How it learns: import an Obsidian or markdown folder; wikilinks become links. Two notes opened within 30 minutes of each other (by you or by Claude) strengthen their link by `w += 0.2(1 - w)`. Learned links fade as `exp(-days/30)`. Opening a note spreads activation up to 3 hops (personalised PageRank), and the results come back with reasons like "used together 4x".

[image: graph_light.png, grey = written links, coral = learned]

Benchmarks: on 4008 commits of a real repo, learned links beat "most often changed" by about 22 points recall@10. Search by meaning is optional (model2vec potion-base-8M, 30 MB, CPU, no network): on LoCoMo (1535 questions, recall@10) meaning-only scored 0.484 against 0.590 for keyword, and hybrid tied keyword. So keyword is the default and `"mode": "hybrid"` is there when you want it.

One SQLite file, no network, no account. A small desktop app is included if you want to read notes yourself. Connect Claude Code:

```
claude mcp add afterthought -- "%LOCALAPPDATA%\Afterthought\amem-mcp.exe"
```

Links:
- Code (MIT): https://github.com/b25bb1004-wq/afterthought
- Installer and `amem-mcp.exe`: https://github.com/b25bb1004-wq/afterthought/releases/latest
- Search by meaning setup: https://github.com/b25bb1004-wq/afterthought#search-by-meaning-optional
- How it learns, with the maths: https://github.com/b25bb1004-wq/afterthought/blob/main/docs/EXPLAINER.md
- Benchmarks and how to rerun them: https://github.com/b25bb1004-wq/afterthought#benchmarks

Feedback welcome, especially from people who wire it into a real workflow.
