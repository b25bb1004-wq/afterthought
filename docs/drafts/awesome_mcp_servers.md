- [b25bb1004-wq/afterthought](https://github.com/b25bb1004-wq/afterthought) 🦀 🏠 🪟 - Local memory for you and your AI that learns which notes belong together through use, with an MCP server for Claude and Cursor and optional search by meaning.

---

### Pull Request Title
Add Afterthought to awesome-mcp-servers

### Pull Request Description
Afterthought is a local-first desktop app and MCP server that acts as a shared memory for you and your AI assistant. It learns which notes belong together from actual use: when you or your AI open memories together, the links strengthen; unused links fade. Optional search by meaning uses local embeddings (model2vec potion-base-8M, 30 MB, MIT, CPU, no network) with modes keyword (default), meaning, and hybrid; memory_search takes a mode parameter. The MCP server exposes tools for search, open, add, link, and unlink so Claude Desktop, Claude Code, and Cursor can read and write the same memory. One SQLite file, full-text search, no network, no account. Windows installer in Releases; MIT license.