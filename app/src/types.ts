export interface Memory {
  id: number;
  title: string;
  body: string;
  source: string | null;
  created_at: number;
  updated_at: number;
  uses: number;
}

export interface MemorySummary {
  id: number;
  title: string;
  updated_at: number;
  uses: number;
}

export type SearchMode = "keyword" | "meaning" | "hybrid";

export interface Hit {
  id: number;
  title: string;
  snippet: string;
  score: number;
}

export interface Cue {
  query?: string | null;
  open_ids?: number[];
  exclude_ids?: number[];
  exclude_seeds?: boolean;
}

export type ReasonKind = "linked" | "used_together" | "matches_search" | "via";

export interface Reason {
  kind: ReasonKind | string;
  with_id: number | null;
  with_title: string | null;
  count: number | null;
}

export interface Suggestion {
  id: number;
  title: string;
  snippet: string;
  activation: number;
  reasons: Reason[];
}

export interface Edge {
  other: number;
  other_title: string;
  kind: "link" | "hebb" | string;
  weight: number;
  count: number;
}

export interface ImportReport {
  added: number;
  updated: number;
  links: number;
  skipped: number;
}

export interface Stats {
  memories: number;
  links: number;
  hebb_edges: number;
  uses: number;
}

export interface McpConfig {
  exe: string | null;
  db: string;
  claude_desktop: string;
  claude_code: string;
  cursor: string;
}

export interface GraphNode {
  id: number;
  title: string;
  uses: number;
}

export interface GraphEdge {
  a: number;
  b: number;
  kind: "linked" | "learned";
  weight: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
