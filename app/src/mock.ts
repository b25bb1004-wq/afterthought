import type {
  Cue,
  Edge,
  GraphData,
  GraphEdge,
  GraphNode,
  Hit,
  ImportReport,
  McpConfig,
  Memory,
  MemorySummary,
  Reason,
  Stats,
  Suggestion,
} from "./types";

interface MockEdge {
  a: number;
  b: number;
  kind: "link" | "hebb" | "block";
  weight: number;
  count: number;
  last_at: number;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE_NOW = Date.now();

const memories: Memory[] = [
  {
    id: 1,
    title: "Spreading activation notes",
    body: `# Spreading activation

Personalised PageRank over the local subgraph pulls related memories into view without requiring a vector index.

Key settings:
- alpha = 0.50 (keeps half the mass anchored to the seed)
- steps = 3 hops from the open note or search seeds
- beta_open = 0.70 so an open memory is not drowned by search hits

See also [[Hebbian co-activation]] and [[SQLite FTS5 ranking]].`,
    source: "vault/Spreading activation notes.md",
    created_at: BASE_NOW - 12 * DAY,
    updated_at: BASE_NOW - 2 * HOUR,
    uses: 9,
  },
  {
    id: 2,
    title: "Hebbian co-activation",
    body: `# Hebbian co-activation

Memories opened together in the same session wire together:

w = w_old * exp(-dt / tau)
w = w + eta * (1 - w)

With eta = 0.2 and tau = 30 days, frequent pairs rise quickly and unused paths fade cleanly.
Dwell rule: record a use only after 5 seconds on screen or on save so skimming never adds noise.

Linked from [[Spreading activation notes]] and [[Session dwell timer]].`,
    source: "vault/Hebbian co-activation.md",
    created_at: BASE_NOW - 11 * DAY,
    updated_at: BASE_NOW - 5 * HOUR,
    uses: 11,
  },
  {
    id: 3,
    title: "SQLite FTS5 ranking",
    body: `# SQLite FTS5 ranking

Single SQLite file in WAL mode keeps the desktop app and MCP clients aligned on one source of truth.

Search query handling:
- Strip punctuation into quoted OR terms so malformed input never throws.
- Weight title 5x higher than body in bm25().
- Keep triggers synced on insert, update, and delete.

Pairs with [[WAL concurrency checklist]] and [[Spreading activation notes]].`,
    source: "vault/SQLite FTS5 ranking.md",
    created_at: BASE_NOW - 10 * DAY,
    updated_at: BASE_NOW - 1 * DAY,
    uses: 7,
  },
  {
    id: 4,
    title: "WAL concurrency checklist",
    body: `# WAL concurrency checklist

Multiple processes (the desktop app and one or more MCP servers) share memory.db safely:

1. Enable journal_mode = WAL and foreign_keys = ON.
2. Set busy_timeout = 5000 ms on every connection.
3. Wrap writes in BEGIN IMMEDIATE so lock upgrades never fail with SQLITE_BUSY.
4. Poll PRAGMA data_version every 1.5 s in the UI to catch external MCP commits.`,
    source: "vault/WAL concurrency checklist.md",
    created_at: BASE_NOW - 9 * DAY,
    updated_at: BASE_NOW - 2 * DAY,
    uses: 6,
  },
  {
    id: 5,
    title: "MCP stdio protocol notes",
    body: `# MCP stdio protocol notes

The MCP server speaks newline-delimited JSON-RPC 2.0 over stdin/stdout.
Diagnostics go strictly to stderr so stdout stays clean for protocol frames.

Tools exposed to AI clients:
- memory_search: BM25 hits plus comes_to_mind recall (no use recorded)
- memory_open: full memory plus comes_to_mind (records a use)
- memory_add, memory_link, memory_unlink

See [[WAL concurrency checklist]] and [[Client session tagging]].`,
    source: "vault/MCP stdio protocol notes.md",
    created_at: BASE_NOW - 8 * DAY,
    updated_at: BASE_NOW - 8 * HOUR,
    uses: 8,
  },
  {
    id: 6,
    title: "Session dwell timer",
    body: `# Session dwell timer

Skimming through five notes in a row should not bind them together permanently.

Rule:
- Start a 5-second timer when opening a memory.
- Cancel the timer immediately if the user switches away.
- Saving an edit counts as an immediate use and cancels the pending timer.

Related: [[Hebbian co-activation]].`,
    source: "vault/Session dwell timer.md",
    created_at: BASE_NOW - 7 * DAY,
    updated_at: BASE_NOW - 3 * DAY,
    uses: 4,
  },
  {
    id: 7,
    title: "Client session tagging",
    body: `# Client session tagging

Each MCP process builds a session ID from the client name reported in initialize:
mcp-<clientName>-<pid>-<start_ms>.

The desktop app uses app-<pid>-<start_ms>. Keeping sessions isolated means one AI thread's exploration wires together without colliding with unrelated human browsing.`,
    source: "vault/Client session tagging.md",
    created_at: BASE_NOW - 6 * DAY,
    updated_at: BASE_NOW - 4 * DAY,
    uses: 3,
  },
  {
    id: 8,
    title: "Obsidian wikilink import",
    body: `# Obsidian wikilink import

Importing a folder walks all .md files while skipping hidden directories (.obsidian, .git, .trash).

Wikilink forms supported:
- [[Target]]
- [[Target|Alias]]
- [[Folder/Target#Heading]]

Re-importing is idempotent by normalized file path and respects user "Not related" blocks.`,
    source: "vault/Obsidian wikilink import.md",
    created_at: BASE_NOW - 6 * DAY,
    updated_at: BASE_NOW - 3 * DAY,
    uses: 5,
  },
  {
    id: 9,
    title: "Tauri v2 security posture",
    body: `# Tauri v2 security posture

Desktop shell constraints:
- Strict Content Security Policy: self only, no remote origins, no web fonts.
- Capabilities list only core:default and dialog:allow-open.
- Zero network calls in Rust or TypeScript; all state lives in local SQLite.

See [[MCP stdio protocol notes]].`,
    source: "vault/Tauri v2 security posture.md",
    created_at: BASE_NOW - 5 * DAY,
    updated_at: BASE_NOW - 14 * HOUR,
    uses: 5,
  },
  {
    id: 10,
    title: "LoCoMo retrieval ablation",
    body: `# LoCoMo retrieval ablation

Evaluating retrieval honestly across 10 conversations and 1,986 questions:
- Compare BM25, adjacency spreading, ACT-R frequency, dense embeddings, and Hebbian learning.
- Enforce prequential ordering: score question q before feeding back uses.
- Compute cluster bootstrap confidence intervals grouped by conversation.

Pair recurrence ceiling is 8.5% on LoCoMo, so also benchmark on [[Git co-change benchmark]].`,
    source: "vault/LoCoMo retrieval ablation.md",
    created_at: BASE_NOW - 4 * DAY,
    updated_at: BASE_NOW - 18 * HOUR,
    uses: 6,
  },
  {
    id: 11,
    title: "Git co-change benchmark",
    body: `# Git co-change benchmark

Real repositories exhibit strong recurring co-use across commits and real wall-clock timestamps.

Setup:
- Each source file is a memory; static imports become link edges.
- Each multi-file commit replays in chronological order to exercise exponential decay.
- Task: given one edited file or commit message, predict the remaining files.`,
    source: "vault/Git co-change benchmark.md",
    created_at: BASE_NOW - 3 * DAY,
    updated_at: BASE_NOW - 20 * HOUR,
    uses: 4,
  },
  {
    id: 12,
    title: "UI readability and contrast",
    body: `# UI readability and contrast

Swiss minimal layout rules for calm daily use:
- Flat surfaces, 1 px hairlines, zero glow, zero gradients.
- System fonts only (15 px UI, 16 px editor body, 72ch reading measure).
- Maintain at least 4.5:1 contrast in both light and dark OS themes.
- Every reason chip carries plain words, never colour alone.`,
    source: "vault/UI readability and contrast.md",
    created_at: BASE_NOW - 2 * DAY,
    updated_at: BASE_NOW - 6 * HOUR,
    uses: 3,
  },
];

let nextId = 13;
let dataVer = 1;
let lastImportedFolder: string | null = "C:\\Notes\\active-memory-vault";
const sessionUses: number[] = [1, 2];

const edges: MockEdge[] = [
  { a: 1, b: 2, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - DAY },
  { a: 1, b: 2, kind: "hebb", weight: 0.74, count: 6, last_at: BASE_NOW - HOUR },
  { a: 1, b: 3, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - 2 * DAY },
  { a: 1, b: 10, kind: "hebb", weight: 0.59, count: 4, last_at: BASE_NOW - 3 * HOUR },
  { a: 1, b: 5, kind: "hebb", weight: 0.36, count: 2, last_at: BASE_NOW - 5 * HOUR },
  { a: 2, b: 6, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - 2 * DAY },
  { a: 2, b: 6, kind: "hebb", weight: 0.62, count: 4, last_at: BASE_NOW - 2 * HOUR },
  { a: 2, b: 11, kind: "hebb", weight: 0.49, count: 3, last_at: BASE_NOW - 6 * HOUR },
  { a: 3, b: 4, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - 2 * DAY },
  { a: 3, b: 4, kind: "hebb", weight: 0.56, count: 3, last_at: BASE_NOW - 4 * HOUR },
  { a: 4, b: 5, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - 2 * DAY },
  { a: 5, b: 7, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - 3 * DAY },
  { a: 5, b: 9, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - DAY },
  { a: 8, b: 3, kind: "hebb", weight: 0.41, count: 2, last_at: BASE_NOW - DAY },
  { a: 9, b: 12, kind: "hebb", weight: 0.48, count: 3, last_at: BASE_NOW - 3 * HOUR },
  { a: 10, b: 11, kind: "link", weight: 1.0, count: 1, last_at: BASE_NOW - DAY },
];

function pair(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

function makeSnippet(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 137)}...` : flat;
}

function getTitle(id: number): string {
  return memories.find((m) => m.id === id)?.title ?? "Untitled";
}

function isBlocked(a: number, b: number): boolean {
  const [x, y] = pair(a, b);
  return edges.some((e) => e.a === x && e.b === y && e.kind === "block");
}

function mockSearchKeyword(query: string, k: number): Hit[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
  if (terms.length === 0 || k <= 0) return [];
  const scored: Hit[] = [];
  for (const m of memories) {
    const titleLow = m.title.toLowerCase();
    const bodyLow = m.body.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (titleLow.includes(term)) score += 5;
      if (bodyLow.includes(term)) score += 1.5;
    }
    if (score > 0) {
      scored.push({
        id: m.id,
        title: m.title,
        snippet: makeSnippet(m.body),
        score,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return scored.slice(0, k);
}

function tokenizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 0),
  );
}

function mockSearchMeaning(query: string, k: number): Hit[] {
  const qWords = tokenizeWords(query);
  if (qWords.size === 0 || k <= 0) return [];
  const scored: Hit[] = [];
  for (const m of memories) {
    const titleWords = tokenizeWords(m.title);
    const bodyWords = tokenizeWords(m.body);
    let overlap = 0;
    let titleOverlap = 0;
    for (const w of qWords) {
      if (titleWords.has(w)) {
        titleOverlap += 1;
        overlap += 1;
      } else if (bodyWords.has(w)) {
        overlap += 1;
      }
    }
    if (overlap > 0) {
      const score = (overlap + titleOverlap * 0.5) / qWords.size;
      scored.push({
        id: m.id,
        title: m.title,
        snippet: makeSnippet(m.body),
        score,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return scored.slice(0, k);
}

function mockSearchHybrid(query: string, k: number): Hit[] {
  if (k <= 0 || !query.trim()) return [];
  const rrfK = 60;
  const kwHits = mockSearchKeyword(query, 50);
  const semHits = mockSearchMeaning(query, 50);
  const fused = new Map<number, Hit>();
  kwHits.forEach((hit, idx) => {
    fused.set(hit.id, { ...hit, score: 1 / (rrfK + idx + 1) });
  });
  semHits.forEach((hit, idx) => {
    const add = 1 / (rrfK + idx + 1);
    const existing = fused.get(hit.id);
    if (existing) {
      existing.score += add;
    } else {
      fused.set(hit.id, { ...hit, score: add });
    }
  });
  return Array.from(fused.values())
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, k);
}

function mockSearch(query: string, k: number, mode = "keyword"): Hit[] {
  switch (mode) {
    case "keyword":
      return mockSearchKeyword(query, k);
    case "meaning":
      return mockSearchMeaning(query, k);
    case "hybrid":
      return mockSearchHybrid(query, k);
    default:
      throw new Error(`unknown search mode '${mode}' (expected keyword, meaning, or hybrid)`);
  }
}

function edgesOf(id: number): Array<{ other: number; kind: "link" | "hebb"; weight: number; count: number }> {
  const out: Array<{ other: number; kind: "link" | "hebb"; weight: number; count: number }> = [];
  for (const e of edges) {
    if (e.kind === "block") continue;
    if (e.a === id) {
      out.push({ other: e.b, kind: e.kind, weight: e.weight, count: e.count });
    } else if (e.b === id) {
      out.push({ other: e.a, kind: e.kind, weight: e.weight, count: e.count });
    }
  }
  return out;
}

function mockRecall(cue: Cue, k: number): Suggestion[] {
  const openIds = cue.open_ids ?? [];
  const excludeIds = new Set(cue.exclude_ids ?? []);
  const seeds = new Map<number, number>();
  const querySeeds = new Set<number>();

  const openMap = new Map<number, number>();
  for (const id of openIds) {
    if (memories.some((m) => m.id === id)) {
      openMap.set(id, (openMap.get(id) ?? 0) + 1);
    }
  }

  const queryMap = new Map<number, number>();
  if (cue.query && cue.query.trim()) {
    const hits = mockSearch(cue.query, 20);
    const maxScore = hits.reduce((acc, h) => Math.max(acc, h.score), 0);
    for (const h of hits) {
      querySeeds.add(h.id);
      if (maxScore > 0) {
        queryMap.set(h.id, (queryMap.get(h.id) ?? 0) + h.score / maxScore);
      }
    }
  }

  const norm = (map: Map<number, number>) => {
    let sum = 0;
    for (const v of map.values()) sum += v;
    if (sum > 0) {
      for (const [id, v] of map.entries()) map.set(id, v / sum);
    }
  };
  norm(openMap);
  norm(queryMap);

  const beta = openMap.size === 0 ? 0 : queryMap.size === 0 ? 1 : 0.7;
  for (const [id, v] of openMap.entries()) {
    seeds.set(id, (seeds.get(id) ?? 0) + beta * v);
  }
  for (const [id, v] of queryMap.entries()) {
    seeds.set(id, (seeds.get(id) ?? 0) + (1 - beta) * v);
  }
  if (seeds.size === 0 || k <= 0) return [];

  const alpha = 0.5;
  let act = new Map(seeds);
  const bestPred = new Map<number, { from: number; mass: number }>();

  for (let step = 0; step < 3; step += 1) {
    const next = new Map<number, number>();
    for (const [id, m] of seeds.entries()) {
      next.set(id, alpha * m);
    }
    for (const [id, m] of act.entries()) {
      const spread = (1 - alpha) * m;
      const nbrs = edgesOf(id);
      const total = nbrs.reduce((acc, e) => acc + e.weight, 0);
      if (total <= 0) {
        next.set(id, (next.get(id) ?? 0) + spread);
        continue;
      }
      for (const e of nbrs) {
        const c = (spread * e.weight) / total;
        next.set(e.other, (next.get(e.other) ?? 0) + c);
        const cur = bestPred.get(e.other);
        if (!cur || c > cur.mass) {
          bestPred.set(e.other, { from: id, mass: c });
        }
      }
    }
    act = next;
  }

  const ranked: Array<{ id: number; activation: number }> = [];
  for (const [id, value] of act.entries()) {
    if (excludeIds.has(id) || (cue.exclude_seeds && seeds.has(id))) continue;
    ranked.push({ id, activation: value });
  }
  ranked.sort((a, b) => b.activation - a.activation || a.id - b.id);

  return ranked.slice(0, k).map(({ id, activation }) => {
    const direct: Array<{ weight: number; seed: number; kind: "link" | "hebb"; count: number }> = [];
    for (const seed of seeds.keys()) {
      if (seed === id) continue;
      for (const e of edgesOf(seed)) {
        if (e.other === id) {
          direct.push({ weight: e.weight, seed, kind: e.kind, count: e.count });
        }
      }
    }
    direct.sort((a, b) => b.weight - a.weight || a.seed - b.seed);
    const reasons: Reason[] = direct.slice(0, 2).map((d) => ({
      kind: d.kind === "link" ? "linked" : "used_together",
      with_id: d.seed,
      with_title: getTitle(d.seed),
      count: d.kind === "hebb" ? d.count : null,
    }));
    if (querySeeds.has(id)) {
      reasons.push({
        kind: "matches_search",
        with_id: null,
        with_title: null,
        count: null,
      });
    }
    if (reasons.length === 0) {
      const via = bestPred.get(id);
      if (via && via.from !== id) {
        reasons.push({
          kind: "via",
          with_id: via.from,
          with_title: getTitle(via.from),
          count: null,
        });
      }
    }
    const mem = memories.find((m) => m.id === id);
    return {
      id,
      title: mem?.title ?? "Untitled",
      snippet: mem ? makeSnippet(mem.body) : "",
      activation,
      reasons,
    };
  });
}

function mockGraph(focus: number | null, limit: number): GraphData {
  if (limit <= 0) return { nodes: [], edges: [] };

  const selected = new Set<number>();

  if (focus !== null) {
    const focusMem = memories.find((m) => m.id === focus);
    if (!focusMem) return { nodes: [], edges: [] };
    selected.add(focus);

    const rankNbrs = (id: number): number[] => {
      const weights = new Map<number, number>();
      for (const e of edgesOf(id)) {
        weights.set(e.other, (weights.get(e.other) ?? 0) + e.weight);
      }
      return Array.from(weights.entries())
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .map(([other]) => other);
    };

    const hop1: number[] = [];
    for (const other of rankNbrs(focus)) {
      if (selected.size >= limit) break;
      if (!selected.has(other)) {
        selected.add(other);
        hop1.push(other);
      }
    }

    if (selected.size < limit) {
      const hop2Weights = new Map<number, number>();
      for (const n1 of hop1) {
        for (const e of edgesOf(n1)) {
          if (!selected.has(e.other)) {
            hop2Weights.set(e.other, (hop2Weights.get(e.other) ?? 0) + e.weight);
          }
        }
      }
      const hop2 = Array.from(hop2Weights.entries()).sort(
        (a, b) => b[1] - a[1] || a[0] - b[0],
      );
      for (const [other] of hop2) {
        if (selected.size >= limit) break;
        selected.add(other);
      }
    }
  } else {
    const top = [...memories]
      .sort((a, b) => b.uses - a.uses || b.updated_at - a.updated_at || a.id - b.id)
      .slice(0, limit);
    for (const m of top) {
      selected.add(m.id);
    }
  }

  const nodes: GraphNode[] = memories
    .filter((m) => selected.has(m.id))
    .sort((a, b) => a.id - b.id)
    .map((m) => ({ id: m.id, title: m.title, uses: m.uses }));

  const edgeMap = new Map<string, GraphEdge>();
  for (const e of edges) {
    if (e.kind === "block") continue;
    if (!selected.has(e.a) || !selected.has(e.b) || e.a === e.b) continue;
    const [a, b] = pair(e.a, e.b);
    const kind: "linked" | "learned" = e.kind === "link" ? "linked" : "learned";
    const key = `${a}:${b}:${kind}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight = Math.max(existing.weight, e.weight);
    } else {
      edgeMap.set(key, { a, b, kind, weight: e.weight });
    }
  }

  const outEdges = Array.from(edgeMap.values()).sort(
    (x, y) => x.a - y.a || x.b - y.b || x.kind.localeCompare(y.kind),
  );
  return { nodes, edges: outEdges };
}

export async function mockPickDirectory(): Promise<string | null> {
  return "C:\\Notes\\active-memory-vault";
}

export async function mockInvoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  switch (cmd) {
    case "search": {
      const rawMode = args.mode;
      const mode = rawMode === undefined || rawMode === null ? "keyword" : String(rawMode);
      return mockSearch(String(args.query ?? ""), Number(args.k ?? 20), mode) as T;
    }

    case "search_modes":
      return ["keyword", "meaning", "hybrid"] as T;

    case "list_recent": {
      const limit = Number(args.limit ?? 50);
      const list: MemorySummary[] = [...memories]
        .sort((a, b) => b.updated_at - a.updated_at || b.id - a.id)
        .slice(0, limit)
        .map((m) => ({
          id: m.id,
          title: m.title,
          updated_at: m.updated_at,
          uses: m.uses,
        }));
      return list as T;
    }

    case "get_memory": {
      const id = Number(args.id);
      const found = memories.find((m) => m.id === id) ?? null;
      return (found ? { ...found } : null) as T;
    }

    case "mark_used": {
      const id = Number(args.id);
      const mem = memories.find((m) => m.id === id);
      if (!mem) throw new Error(`memory ${id} not found`);
      mem.uses += 1;
      const recent = Array.from(new Set(sessionUses.slice(-10))).filter(
        (other) => other !== id,
      );
      sessionUses.push(id);
      for (const other of recent) {
        if (isBlocked(id, other)) continue;
        const [a, b] = pair(id, other);
        const existing = edges.find((e) => e.a === a && e.b === b && e.kind === "hebb");
        if (existing) {
          existing.weight = existing.weight + 0.2 * (1 - existing.weight);
          existing.count += 1;
          existing.last_at = Date.now();
        } else {
          edges.push({
            a,
            b,
            kind: "hebb",
            weight: 0.2,
            count: 1,
            last_at: Date.now(),
          });
        }
      }
      dataVer += 1;
      return undefined as T;
    }

    case "recall":
      return mockRecall((args.cue ?? {}) as Cue, Number(args.k ?? 8)) as T;

    case "add_memory": {
      const rawTitle = String(args.title ?? "").trim();
      const body = String(args.body ?? "");
      const title =
        rawTitle ||
        body
          .split(/\r?\n/)
          .map((l) => l.replace(/^#+\s*/, "").trim())
          .find((l) => l.length > 0)
          ?.slice(0, 80) ||
        "Untitled";
      const now = Date.now();
      const id = nextId++;
      memories.push({
        id,
        title,
        body,
        source: null,
        created_at: now,
        updated_at: now,
        uses: 0,
      });
      dataVer += 1;
      return id as T;
    }

    case "update_memory": {
      const id = Number(args.id);
      const mem = memories.find((m) => m.id === id);
      if (!mem) throw new Error(`memory ${id} not found`);
      const rawTitle = String(args.title ?? "").trim();
      const body = String(args.body ?? "");
      mem.title = rawTitle || "Untitled";
      mem.body = body;
      mem.updated_at = Date.now();
      dataVer += 1;
      return undefined as T;
    }

    case "delete_memory": {
      const id = Number(args.id);
      const idx = memories.findIndex((m) => m.id === id);
      if (idx === -1) throw new Error(`memory ${id} not found`);
      memories.splice(idx, 1);
      for (let i = edges.length - 1; i >= 0; i -= 1) {
        if (edges[i].a === id || edges[i].b === id) {
          edges.splice(i, 1);
        }
      }
      dataVer += 1;
      return undefined as T;
    }

    case "link": {
      const aIn = Number(args.a);
      const bIn = Number(args.b);
      if (aIn === bIn) return undefined as T;
      const [a, b] = pair(aIn, bIn);
      for (let i = edges.length - 1; i >= 0; i -= 1) {
        if (edges[i].a === a && edges[i].b === b && edges[i].kind === "block") {
          edges.splice(i, 1);
        }
      }
      if (!edges.some((e) => e.a === a && e.b === b && e.kind === "link")) {
        edges.push({ a, b, kind: "link", weight: 1.0, count: 1, last_at: Date.now() });
      }
      dataVer += 1;
      return undefined as T;
    }

    case "unlink": {
      const aIn = Number(args.a);
      const bIn = Number(args.b);
      if (aIn === bIn) return undefined as T;
      const [a, b] = pair(aIn, bIn);
      for (let i = edges.length - 1; i >= 0; i -= 1) {
        if (edges[i].a === a && edges[i].b === b) {
          edges.splice(i, 1);
        }
      }
      edges.push({ a, b, kind: "block", weight: 0, count: 0, last_at: Date.now() });
      dataVer += 1;
      return undefined as T;
    }

    case "neighbors": {
      const id = Number(args.id);
      const list: Edge[] = edgesOf(id)
        .map((e) => ({
          other: e.other,
          other_title: getTitle(e.other),
          kind: e.kind,
          weight: e.weight,
          count: e.count,
        }))
        .sort((a, b) => b.weight - a.weight || a.other - b.other);
      return list as T;
    }

    case "import_dir": {
      const path = String(args.path ?? "").trim();
      if (!path) throw new Error("folder path is empty");
      lastImportedFolder = path;
      const report: ImportReport = { added: 0, updated: 0, links: 0, skipped: 0 };
      const existing = memories.find((m) => m.title === "Architecture overview");
      if (!existing) {
        const now = Date.now();
        const id = nextId++;
        memories.push({
          id,
          title: "Architecture overview",
          body: "# Architecture overview\n\nImported sample note linking [[Spreading activation notes]] and [[MCP stdio protocol notes]].",
          source: `${path.replace(/\\/g, "/")}/Architecture overview.md`,
          created_at: now,
          updated_at: now,
          uses: 0,
        });
        edges.push({ a: 1, b: id, kind: "link", weight: 1.0, count: 1, last_at: now });
        edges.push({ a: 5, b: id, kind: "link", weight: 1.0, count: 1, last_at: now });
        report.added = 1;
        report.links = 2;
        dataVer += 1;
      }
      return report as T;
    }

    case "resync": {
      if (!lastImportedFolder) throw new Error("no folder has been imported yet");
      return mockInvoke<T>("import_dir", { path: lastImportedFolder });
    }

    case "last_import_dir":
      return lastImportedFolder as T;

    case "stats": {
      const s: Stats = {
        memories: memories.length,
        links: edges.filter((e) => e.kind === "link").length,
        hebb_edges: edges.filter((e) => e.kind === "hebb").length,
        uses: memories.reduce((acc, m) => acc + m.uses, 0),
      };
      return s as T;
    }

    case "data_version":
      return dataVer as T;

    case "memory_by_title": {
      const needle = String(args.title ?? "").trim().toLowerCase();
      if (!needle) return null as T;
      const sorted = [...memories].sort(
        (a, b) => b.updated_at - a.updated_at || b.id - a.id,
      );
      const found = sorted.find((m) => m.title.trim().toLowerCase() === needle);
      if (!found) return null as T;
      const summary: MemorySummary = {
        id: found.id,
        title: found.title,
        updated_at: found.updated_at,
        uses: found.uses,
      };
      return summary as T;
    }

    case "graph": {
      const rawFocus = args.focus;
      const focus =
        rawFocus === null || rawFocus === undefined ? null : Number(rawFocus);
      const limit = Number(args.limit ?? 120);
      return mockGraph(focus, limit) as T;
    }

    case "mcp_config": {
      const exe = "C:\\Program Files\\Afterthought\\amem-mcp.exe";
      const db = "%APPDATA%\\active-memory\\memory.db";
      const json = JSON.stringify(
        {
          mcpServers: {
            "active-memory": {
              command: exe,
              args: ["--db", db],
            },
          },
        },
        null,
        2,
      );
      const cfg: McpConfig = {
        exe,
        db,
        claude_desktop: json,
        claude_code: `claude mcp add active-memory -- "${exe}" --db "${db}"`,
        cursor: json,
      };
      return cfg as T;
    }

    default:
      throw new Error(`unknown mock command: ${cmd}`);
  }
}
