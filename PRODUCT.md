# Afterthought: product truth

- **What it is:** a local desktop app (Windows first, Tauri) plus an MCP server. It stores a person's notes and learns which notes go together from how they are used. When one note is opened or searched, related notes "come to mind" on their own, each with a reason (linked, used together N times, via another note, matches the search).
- **Unique mechanism:** associations strengthen with use and fade without it (Hebbian learning plus spreading activation), and AI tools recall through the same memory over MCP.
- **Who uses it:** one person with a large personal vault (Obsidian-style markdown), often a student or engineer who also works with AI agents. They read and write notes at a desk, day and night, in long sessions.
- **Jobs on the main screen:** find a note (search, recent list, keyboard), read and edit it (markdown, wikilinks), see what comes to mind and why, follow a connection, link or unlink, import a folder, connect an AI tool.
- **Search modes:** keyword (default), meaning and hybrid (local embeddings, opt-in). Never claim meaning search beats keyword in general: on LoCoMo it does not; on the operator's vault hybrid fixed 2 of 10 hard questions.
- **Honest claims only:** no invented users, numbers or capabilities. Benchmarks live in docs/EXPLAINER.md.
- **Surface mode:** Operate (a working tool). The world serves the task.
