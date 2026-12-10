import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  Cue,
  Edge,
  GraphData,
  Hit,
  ImportReport,
  McpConfig,
  Memory,
  MemorySummary,
  SearchMode,
  Stats,
  Suggestion,
} from "./types";

type MockModule = typeof import("./mock");
let mockPromise: Promise<MockModule> | null = null;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// Lazy dynamic import keeps mock data completely unloaded inside the Tauri app.
function loadMock(): Promise<MockModule> {
  if (!mockPromise) {
    mockPromise = import("./mock");
  }
  return mockPromise;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauri()) {
    return tauriInvoke<T>(cmd, args);
  }
  const mock = await loadMock();
  return mock.mockInvoke<T>(cmd, args);
}

export async function pickDirectory(): Promise<string | null> {
  if (isTauri()) {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select a markdown or Obsidian folder",
    });
    return typeof selected === "string" ? selected : null;
  }
  const mock = await loadMock();
  return mock.mockPickDirectory();
}

export const api = {
  search: (query: string, k: number, mode?: SearchMode) =>
    call<Hit[]>("search", mode ? { query, k, mode } : { query, k }),
  searchModes: () => call<string[]>("search_modes"),
  listRecent: (limit: number) => call<MemorySummary[]>("list_recent", { limit }),
  getMemory: (id: number) => call<Memory | null>("get_memory", { id }),
  markUsed: (id: number) => call<void>("mark_used", { id }),
  recall: (cue: Cue, k: number) => call<Suggestion[]>("recall", { cue, k }),
  addMemory: (title: string, body: string) =>
    call<number>("add_memory", { title, body }),
  updateMemory: (id: number, title: string, body: string) =>
    call<void>("update_memory", { id, title, body }),
  deleteMemory: (id: number) => call<void>("delete_memory", { id }),
  link: (a: number, b: number) => call<void>("link", { a, b }),
  unlink: (a: number, b: number) => call<void>("unlink", { a, b }),
  neighbors: (id: number) => call<Edge[]>("neighbors", { id }),
  importDir: (path: string) => call<ImportReport>("import_dir", { path }),
  resync: () => call<ImportReport>("resync"),
  lastImportDir: () => call<string | null>("last_import_dir"),
  stats: () => call<Stats>("stats"),
  dataVersion: () => call<number>("data_version"),
  mcpConfig: () => call<McpConfig>("mcp_config"),
  memoryByTitle: (title: string) =>
    call<MemorySummary | null>("memory_by_title", { title }),
  graph: (focus: number | null, limit = 120) =>
    call<GraphData>("graph", { focus, limit }),
};
