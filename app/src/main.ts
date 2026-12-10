import { api, pickDirectory } from "./api";
import {
  basename,
  findLearnedUpdates,
  formatImportSummary,
  formatLearnedToast,
  formatReason,
  formatRelativeTime,
  formatStats,
  formatWeight,
  groupConnections,
} from "./format";
import {
  computeFitTransform,
  layoutGraph,
  selectVisibleLabelIds,
  truncateGraphLabel,
  type FitTransform,
  type GraphLayout,
  type Point,
} from "./graph";
import { createIcon, type IconName } from "./icons";
import { plainSnippet, renderMarkdown } from "./markdown";
import {
  EASE_OUT,
  motionOK,
  safeAnimate,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
} from "./motion";
import {
  createPaletteActions,
  filterPaletteActions,
  type PaletteAction,
} from "./palette";
import { SkyController, type FilamentKind, type Rect } from "./sky";
import type {
  Edge,
  GraphData,
  Hit,
  McpConfig,
  Memory,
  MemorySummary,
  Reason,
  SearchMode,
  Stats,
  Suggestion,
} from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";
const SEARCH_MODE_STORAGE_KEY = "afterthought.searchMode";
const SEARCH_DEBOUNCE_MS = 150;
const PALETTE_SEARCH_DEBOUNCE_MS = 60;
const WIKILINK_PREVIEW_DELAY_MS = 350;
const WIKILINK_PREVIEW_MAX_CHARS = 160;
const DWELL_USE_MS = 5000;
const POLL_INTERVAL_MS = 1500;
const TRAIL_STALE_CHECK_MS = 30_000;
const SESSION_WINDOW_MS = 30 * 60 * 1000;
const RECENT_LIMIT = 60;
const SEARCH_LIMIT = 30;
const RECALL_LIMIT = 12;
const GRAPH_LIMIT = 120;
const GRAPH_MIN_SCALE = 0.15;
const GRAPH_FIT_MAX_SCALE = 3.0;
const GRAPH_MAX_SCALE = 4.0;

type ListMode = "recent" | "search";
type EditorMode = "read" | "edit";
type GraphScope = "around" | "most_used";

interface SessionTrailEntry {
  id: number;
  title: string;
  usedAt: number;
}

type GraphTransform = FitTransform;

interface RenderedGraphEdge {
  a: number;
  b: number;
  line: SVGLineElement;
  p1: Point;
  p2: Point;
  dualOffset: number;
}

interface RenderedGraphNode {
  id: number;
  x: number;
  y: number;
  g: SVGGElement;
  inner: SVGGElement;
  labelWrap: SVGGElement;
  label: SVGTextElement;
  isLabeled: boolean;
}

type PaletteMemoryItem = {
  id: number;
  title: string;
  subtitle: string;
};

type PaletteEntry =
  | { kind: "memory"; id: number; title: string; subtitle: string; disabled: false }
  | { kind: "action"; action: PaletteAction; disabled: boolean };

interface AppModel {
  mode: ListMode;
  searchMode: SearchMode;
  availableSearchModes: Set<SearchMode>;
  modelDataDir: string;
  query: string;
  initialLoading: boolean;
  searching: boolean;
  listError: string | null;
  recent: MemorySummary[];
  hits: Hit[];
  activeListIndex: number;
  openMemory: Memory | null;
  isNewDraft: boolean;
  editorMode: EditorMode;
  savedTitle: string;
  savedBody: string;
  markedUsedForOpen: boolean;
  neighbors: Edge[];
  neighborsForId: number | null;
  suggestions: Suggestion[];
  sessionTrail: SessionTrailEntry[];
  stats: Stats | null;
  lastImportDir: string | null;
  lastDataVersion: number | null;
  recallDrawerOpen: boolean;
  linkPickerOpen: boolean;
  pendingNavigation: (() => void) | null;
  lastModalTrigger: HTMLElement | null;
  paletteOpen: boolean;
  paletteQuery: string;
  paletteMemories: PaletteMemoryItem[];
  paletteEntries: PaletteEntry[];
  paletteActiveIndex: number;
  lastPaletteTrigger: HTMLElement | null;
  graphOpen: boolean;
  graphScope: GraphScope;
  graphFocusId: number | null;
  graphData: GraphData | null;
  graphLayout: GraphLayout | null;
  graphPositions: Map<number, Point>;
  graphTransform: GraphTransform;
}

const state: AppModel = {
  mode: "recent",
  searchMode: "keyword",
  availableSearchModes: new Set<SearchMode>(["keyword"]),
  modelDataDir: "<data dir>",
  query: "",
  initialLoading: true,
  searching: false,
  listError: null,
  recent: [],
  hits: [],
  activeListIndex: -1,
  openMemory: null,
  isNewDraft: false,
  editorMode: "read",
  savedTitle: "",
  savedBody: "",
  markedUsedForOpen: false,
  neighbors: [],
  neighborsForId: null,
  suggestions: [],
  sessionTrail: [],
  stats: null,
  lastImportDir: null,
  lastDataVersion: null,
  recallDrawerOpen: false,
  linkPickerOpen: false,
  pendingNavigation: null,
  lastModalTrigger: null,
  paletteOpen: false,
  paletteQuery: "",
  paletteMemories: [],
  paletteEntries: [],
  paletteActiveIndex: 0,
  lastPaletteTrigger: null,
  graphOpen: false,
  graphScope: "most_used",
  graphFocusId: null,
  graphData: null,
  graphLayout: null,
  graphPositions: new Map(),
  graphTransform: { tx: 0, ty: 0, scale: 1 },
};

let searchTimer: number | null = null;
let paletteSearchTimer: number | null = null;
let previewTimer: number | null = null;
let dwellTimer: number | null = null;
let toastTimer: number | null = null;
let polling = false;
let searchSeq = 0;
let paletteSearchSeq = 0;
let previewSeq = 0;
let openSeq = 0;
let graphSeq = 0;

let sky: SkyController | null = null;
let previewTarget: HTMLButtonElement | null = null;
let lastSegmentedGeom: { left: number; width: number } | null = null;
let segmentedThumbAnim: Animation | null = null;
let activeToastAnim: Animation | null = null;
let paletteBackdropAnim: Animation | null = null;
let palettePanelAnim: Animation | null = null;
let paletteCloseSeq = 0;
let lastAddedTrailId: number | null = null;
let lastRecallContextKey = "";
let lastSuggestionSignature = "";
let lastRecallBarPct = new Map<number, number>();

let panState: { pointerId: number; lastX: number; lastY: number } | null = null;
let renderedGraphEdges: RenderedGraphEdge[] = [];
let renderedGraphNodes: RenderedGraphNode[] = [];
let renderedEdgesGroup: SVGGElement | null = null;
let renderedLabelsGroup: SVGGElement | null = null;
let graphAdjacency = new Map<number, Set<number>>();
let hoveredGraphNodeId: number | null = null;
let focusedGraphNodeId: number | null = null;
let lastRenderedGraphScale = 1;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function bySvgId<T extends SVGElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required SVG element #${id}`);
  }
  return el as unknown as T;
}

const dom = {
  brandIcon: byId<HTMLElement>("brand-icon"),
  btnCommandPalette: byId<HTMLButtonElement>("btn-command-palette"),
  btnNew: byId<HTMLButtonElement>("btn-new"),
  btnImport: byId<HTMLButtonElement>("btn-import"),
  btnResync: byId<HTMLButtonElement>("btn-resync"),
  btnConnect: byId<HTMLButtonElement>("btn-connect"),
  btnGraph: byId<HTMLButtonElement>("btn-graph"),
  statsLine: byId<HTMLElement>("stats-line"),
  btnToggleRecall: byId<HTMLButtonElement>("btn-toggle-recall"),
  recallToggleCount: byId<HTMLElement>("recall-toggle-count"),

  searchInput: byId<HTMLInputElement>("search-input"),
  btnClearSearch: byId<HTMLButtonElement>("btn-clear-search"),
  slotModeKeyword: byId<HTMLElement>("slot-mode-keyword"),
  slotModeMeaning: byId<HTMLElement>("slot-mode-meaning"),
  slotModeHybrid: byId<HTMLElement>("slot-mode-hybrid"),
  btnModeKeyword: byId<HTMLButtonElement>("btn-mode-keyword"),
  btnModeMeaning: byId<HTMLButtonElement>("btn-mode-meaning"),
  btnModeHybrid: byId<HTMLButtonElement>("btn-mode-hybrid"),
  listError: byId<HTMLElement>("list-error"),
  listErrorText: byId<HTMLElement>("list-error-text"),
  btnListErrorAction: byId<HTMLButtonElement>("btn-list-error-action"),
  listHeading: byId<HTMLElement>("list-heading"),
  listCount: byId<HTMLElement>("list-count"),
  listScroll: byId<HTMLElement>("list-scroll"),
  listLoading: byId<HTMLElement>("list-loading"),
  memoryList: byId<HTMLUListElement>("memory-list"),
  listEmpty: byId<HTMLElement>("list-empty"),

  centerPane: byId<HTMLElement>("center-pane"),
  skyCanvas: byId<HTMLCanvasElement>("sky-canvas"),
  sessionTrail: byId<HTMLElement>("session-trail"),
  sessionTrailChips: byId<HTMLElement>("session-trail-chips"),
  workspaceError: byId<HTMLElement>("workspace-error"),
  workspaceErrorMsg: byId<HTMLElement>("workspace-error-msg"),
  btnRetryInit: byId<HTMLButtonElement>("btn-retry-init"),

  emptyState: byId<HTMLElement>("empty-state"),
  emptyTitle: byId<HTMLElement>("empty-title"),
  emptyLead: byId<HTMLElement>("empty-lead"),
  emptyImport: byId<HTMLButtonElement>("empty-import"),
  emptyNew: byId<HTMLButtonElement>("empty-new"),
  emptyConnect: byId<HTMLButtonElement>("empty-connect"),

  editorView: byId<HTMLElement>("editor-view"),
  noteSheet: byId<HTMLElement>("note-sheet"),
  editorScroll: byId<HTMLElement>("editor-scroll"),
  editorDoc: byId<HTMLElement>("editor-doc"),
  unsavedBanner: byId<HTMLElement>("unsaved-banner"),
  btnGuardSave: byId<HTMLButtonElement>("btn-guard-save"),
  btnGuardDiscard: byId<HTMLButtonElement>("btn-guard-discard"),
  btnGuardCancel: byId<HTMLButtonElement>("btn-guard-cancel"),
  editorMeta: byId<HTMLElement>("editor-meta"),
  unsavedMarker: byId<HTMLElement>("unsaved-marker"),
  btnEdit: byId<HTMLButtonElement>("btn-edit"),
  btnSave: byId<HTMLButtonElement>("btn-save"),
  btnCancelEdit: byId<HTMLButtonElement>("btn-cancel-edit"),
  btnDiscardDraft: byId<HTMLButtonElement>("btn-discard-draft"),
  btnDelete: byId<HTMLButtonElement>("btn-delete"),
  deleteConfirm: byId<HTMLElement>("delete-confirm"),
  btnDeleteConfirm: byId<HTMLButtonElement>("btn-delete-confirm"),
  btnDeleteCancel: byId<HTMLButtonElement>("btn-delete-cancel"),
  readContent: byId<HTMLElement>("read-content"),
  readTitle: byId<HTMLElement>("read-title"),
  readBody: byId<HTMLElement>("read-body"),
  readEmpty: byId<HTMLElement>("read-empty"),
  editContent: byId<HTMLElement>("edit-content"),
  editorTitle: byId<HTMLInputElement>("editor-title"),
  editorBodyWrap: byId<HTMLElement>("editor-body-wrap"),
  editorBody: byId<HTMLTextAreaElement>("editor-body"),

  connectionsSection: byId<HTMLElement>("connections-section"),
  connectionsCount: byId<HTMLElement>("connections-count"),
  btnAddLink: byId<HTMLButtonElement>("btn-add-link"),
  linkPicker: byId<HTMLElement>("link-picker"),
  linkSearch: byId<HTMLInputElement>("link-search"),
  btnCloseLinkPicker: byId<HTMLButtonElement>("btn-close-link-picker"),
  linkCandidates: byId<HTMLUListElement>("link-candidates"),
  connectionsList: byId<HTMLUListElement>("connections-list"),
  connectionsEmpty: byId<HTMLElement>("connections-empty"),

  graphView: byId<HTMLElement>("graph-view"),
  graphScopeSegmented: byId<HTMLElement>("graph-scope-segmented"),
  graphScopeThumb: byId<HTMLElement>("graph-scope-thumb"),
  btnGraphAround: byId<HTMLButtonElement>("btn-graph-around"),
  btnGraphMostUsed: byId<HTMLButtonElement>("btn-graph-most-used"),
  graphMeta: byId<HTMLElement>("graph-meta"),
  btnGraphZoomOut: byId<HTMLButtonElement>("btn-graph-zoom-out"),
  btnGraphZoomIn: byId<HTMLButtonElement>("btn-graph-zoom-in"),
  btnGraphFit: byId<HTMLButtonElement>("btn-graph-fit"),
  graphSvg: bySvgId<SVGSVGElement>("graph-svg"),
  graphViewport: bySvgId<SVGGElement>("graph-viewport"),
  graphEmpty: byId<HTMLElement>("graph-empty"),
  graphHint: byId<HTMLElement>("graph-hint"),

  recallBackdrop: byId<HTMLElement>("recall-backdrop"),
  recallPane: byId<HTMLElement>("recall-pane"),
  recallCount: byId<HTMLElement>("recall-count"),
  btnCloseRecall: byId<HTMLButtonElement>("btn-close-recall"),
  recallContext: byId<HTMLElement>("recall-context"),
  recallList: byId<HTMLUListElement>("recall-list"),
  recallEmpty: byId<HTMLElement>("recall-empty"),

  wikilinkPreview: byId<HTMLElement>("wikilink-preview"),
  wikilinkPreviewTitle: byId<HTMLElement>("wikilink-preview-title"),
  wikilinkPreviewBody: byId<HTMLElement>("wikilink-preview-body"),

  statusToast: byId<HTMLElement>("status-toast"),

  commandPalette: byId<HTMLElement>("command-palette"),
  palettePanel: byId<HTMLElement>("palette-panel"),
  paletteInput: byId<HTMLInputElement>("palette-input"),
  paletteResults: byId<HTMLElement>("palette-results"),

  connectModal: byId<HTMLElement>("connect-modal"),
  btnCloseModal: byId<HTMLButtonElement>("btn-close-modal"),
  modalMissingExe: byId<HTMLElement>("modal-missing-exe"),
  modalDbPath: byId<HTMLElement>("modal-db-path"),
  snippetClaudeDesktop: byId<HTMLElement>("snippet-claude-desktop"),
  snippetClaudeCode: byId<HTMLElement>("snippet-claude-code"),
  snippetCursor: byId<HTMLElement>("snippet-cursor"),
};

function parseSearchMode(raw: string | null | undefined): SearchMode | null {
  if (raw === "keyword" || raw === "meaning" || raw === "hybrid") {
    return raw;
  }
  return null;
}

function loadSavedSearchMode(): SearchMode {
  try {
    const saved = parseSearchMode(window.localStorage.getItem(SEARCH_MODE_STORAGE_KEY));
    return saved ?? "keyword";
  } catch {
    return "keyword";
  }
}

function saveSearchMode(mode: SearchMode): void {
  try {
    window.localStorage.setItem(SEARCH_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage may be unavailable in restricted contexts; non-fatal.
  }
}

function parentDir(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "<data dir>";
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx <= 0) return "<data dir>";
  return trimmed.slice(0, idx);
}

function mountStaticIcons(): void {
  dom.brandIcon.appendChild(createIcon("brand", 16));
  dom.btnClearSearch.appendChild(createIcon("x", 14));
  dom.btnCloseLinkPicker.appendChild(createIcon("x", 14));
  dom.btnCloseRecall.appendChild(createIcon("x", 16));
  dom.btnCloseModal.appendChild(createIcon("x", 16));
  dom.btnGraphZoomOut.appendChild(createIcon("minus", 14));
  dom.btnGraphZoomIn.appendChild(createIcon("plus", 14));

  const holders = Array.from(document.querySelectorAll<HTMLElement>("[data-icon]"));
  for (const holder of holders) {
    const name = holder.dataset.icon as IconName | undefined;
    if (!name) continue;
    let size = 15;
    if (holder.classList.contains("session-trail-info")) {
      size = 13;
    } else if (holder.parentElement?.classList.contains("topbar-icon-btn")) {
      size = 16;
    } else if (holder.classList.contains("palette-search-icon")) {
      size = 16;
    } else if (holder.classList.contains("workspace-error-icon")) {
      size = 24;
    }
    holder.appendChild(createIcon(name, size));
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function reasonKindTone(reason: Reason): FilamentKind {
  if (reason.kind === "used_together") return "learned";
  if (reason.kind === "linked") return "linked";
  return "via";
}

function createReasonTag(iconName: IconName, text: string, tone: FilamentKind): HTMLSpanElement {
  const tag = document.createElement("span");
  tag.className = `reason-tag reason-tag-${tone}`;
  tag.title = text;

  const iconWrap = document.createElement("span");
  iconWrap.className = "reason-tag-icon";
  iconWrap.appendChild(createIcon(iconName, 12));

  const label = document.createElement("span");
  label.className = "reason-tag-text";
  label.textContent = text;

  tag.appendChild(iconWrap);
  tag.appendChild(label);
  return tag;
}

function reasonIconName(reason: Reason): IconName {
  switch (reason.kind) {
    case "used_together":
      return "spark";
    case "linked":
      return "link";
    case "via":
      return "arrowRight";
    default:
      return "search";
  }
}

function createLearnedWireSvg(): { svg: SVGSVGElement; line: SVGLineElement } {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "toast-wire-svg");
  svg.setAttribute("width", "34");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 34 14");
  svg.setAttribute("aria-hidden", "true");

  const line = document.createElementNS(SVG_NS, "line");
  line.setAttribute("class", "toast-wire-line");
  line.setAttribute("x1", "7");
  line.setAttribute("y1", "7");
  line.setAttribute("x2", "27");
  line.setAttribute("y2", "7");
  line.setAttribute("stroke-dasharray", "20");
  line.setAttribute("stroke-dashoffset", "0");

  const dotL = document.createElementNS(SVG_NS, "circle");
  dotL.setAttribute("class", "toast-wire-dot");
  dotL.setAttribute("cx", "4");
  dotL.setAttribute("cy", "7");
  dotL.setAttribute("r", "3");

  const dotR = document.createElementNS(SVG_NS, "circle");
  dotR.setAttribute("class", "toast-wire-dot");
  dotR.setAttribute("cx", "30");
  dotR.setAttribute("cy", "7");
  dotR.setAttribute("r", "3");

  svg.appendChild(line);
  svg.appendChild(dotL);
  svg.appendChild(dotR);
  return { svg, line };
}

function showToast(
  message: string,
  tone: "info" | "error" | "learned" = "info",
): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  activeToastAnim?.cancel();
  activeToastAnim = null;

  dom.statusToast.replaceChildren();
  dom.statusToast.dataset.tone = tone;

  let wireLine: SVGLineElement | null = null;
  if (tone === "learned") {
    const wire = createLearnedWireSvg();
    wireLine = wire.line;
    dom.statusToast.appendChild(wire.svg);
  } else if (tone === "error") {
    dom.statusToast.appendChild(createIcon("alert", 15));
  }

  const textSpan = document.createElement("span");
  textSpan.className = "toast-text";
  textSpan.textContent = message;
  dom.statusToast.appendChild(textSpan);
  dom.statusToast.hidden = false;

  if (motionOK()) {
    activeToastAnim = safeAnimate(
      dom.statusToast,
      [
        { opacity: 0, transform: "translateX(-50%) translateY(14px)" },
        { opacity: 1, transform: "translateX(-50%) translateY(0)" },
      ],
      {
        duration: tone === "learned" ? 300 : 200,
        easing: EASE_OUT,
      },
    );
    if (wireLine) {
      safeAnimate(
        wireLine,
        [{ strokeDashoffset: 20 }, { strokeDashoffset: 0 }],
        { duration: 400, easing: EASE_OUT },
      );
    }
  }

  const duration = tone === "error" ? 5000 : tone === "learned" ? 4200 : 3200;
  toastTimer = window.setTimeout(() => {
    dom.statusToast.hidden = true;
    toastTimer = null;
  }, duration);
}

/* Sky sync */

function getNoteSheetRect(): Rect | null {
  if (state.graphOpen || dom.editorView.hidden) {
    return null;
  }
  const stage = dom.centerPane.getBoundingClientRect();
  const sheet = dom.noteSheet.getBoundingClientRect();
  if (sheet.width <= 0 || sheet.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return null;
  }
  return {
    x: sheet.left - stage.left,
    y: sheet.top - stage.top,
    width: sheet.width,
    height: sheet.height,
  };
}

function syncSky(animate: boolean): void {
  if (!sky) return;
  sky.setPaused(state.graphOpen);
  const emptyVault =
    !state.initialLoading &&
    (state.stats?.memories ?? 0) === 0 &&
    !state.openMemory &&
    !state.isNewDraft;
  sky.setData({
    openNote: state.openMemory
      ? { id: state.openMemory.id, title: state.openMemory.title }
      : null,
    suggestions: state.suggestions.map((s) => ({
      id: s.id,
      title: s.title,
      activation: s.activation,
      reasons: s.reasons,
    })),
    emptyVault,
    animate,
  });
}

function setCrossHover(memoryId: number | null, syncToSky = true): void {
  const cards = Array.from(dom.recallList.querySelectorAll<HTMLElement>(".suggestion-card"));
  for (const card of cards) {
    const cardId = Number(card.dataset.id);
    card.classList.toggle("is-linked-hover", memoryId !== null && cardId === memoryId);
  }
  if (syncToSky) {
    sky?.setHoveredId(memoryId);
  }
}

/* Search mode segmented control */

function renderSearchModes(): void {
  const missingTip = `Needs the local model in ${state.modelDataDir}/models/potion-base-8M`;
  const controls: Array<{
    mode: SearchMode;
    btn: HTMLButtonElement;
    slot: HTMLElement;
    readyTip: string;
  }> = [
    {
      mode: "keyword",
      btn: dom.btnModeKeyword,
      slot: dom.slotModeKeyword,
      readyTip: "Keyword search (BM25)",
    },
    {
      mode: "meaning",
      btn: dom.btnModeMeaning,
      slot: dom.slotModeMeaning,
      readyTip: "Meaning search (local embeddings)",
    },
    {
      mode: "hybrid",
      btn: dom.btnModeHybrid,
      slot: dom.slotModeHybrid,
      readyTip: "Hybrid search (keyword + meaning)",
    },
  ];

  for (const item of controls) {
    const enabled = state.availableSearchModes.has(item.mode);
    item.btn.disabled = !enabled;
    item.btn.setAttribute("aria-pressed", String(state.searchMode === item.mode));
    if (enabled) {
      item.btn.title = item.readyTip;
      item.slot.removeAttribute("title");
    } else {
      item.btn.title = missingTip;
      item.slot.title = missingTip;
    }
  }
}

function setSearchMode(mode: SearchMode): void {
  if (!state.availableSearchModes.has(mode) || state.searchMode === mode) {
    return;
  }
  state.searchMode = mode;
  state.listError = null;
  saveSearchMode(mode);
  renderSearchModes();
  renderListError();
  if (state.query.trim().length > 0) {
    void runSearchAndRecall();
  }
}

function renderListError(): void {
  if (!state.listError) {
    dom.listError.hidden = true;
    dom.listErrorText.textContent = "";
    return;
  }
  dom.listError.hidden = false;
  dom.listErrorText.textContent = state.listError;
  dom.btnListErrorAction.hidden = state.searchMode === "keyword";
}

function renderEmptyState(): void {
  const total = state.stats?.memories ?? 0;
  if (total === 0) {
    dom.emptyState.dataset.emptyVault = "true";
    dom.emptyTitle.textContent = "Your first note will be the first star.";
    dom.emptyLead.textContent =
      "Notes stay local on this machine and surface related memories as you read, write, and search.";
  } else {
    dom.emptyState.dataset.emptyVault = "false";
    dom.emptyTitle.textContent = "Afterthought";
    dom.emptyLead.textContent =
      "Open a note from the list to light up its constellation, or start writing a new memory.";
  }
}

function isEditorOpen(): boolean {
  return state.openMemory !== null || state.isNewDraft;
}

function isEditing(): boolean {
  return isEditorOpen() && state.editorMode === "edit";
}

function isDirty(): boolean {
  if (!isEditing()) return false;
  return dom.editorTitle.value !== state.savedTitle || dom.editorBody.value !== state.savedBody;
}

function isTextInputElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return (el as HTMLElement).isContentEditable === true;
}

function syncBodyGrow(): void {
  dom.editorBodyWrap.dataset.replicatedValue = `${dom.editorBody.value}\n`;
}

function cancelDwellTimer(): void {
  if (dwellTimer !== null) {
    window.clearTimeout(dwellTimer);
    dwellTimer = null;
  }
}

function scheduleDwellUse(memoryId: number): void {
  cancelDwellTimer();
  state.markedUsedForOpen = false;
  dwellTimer = window.setTimeout(() => {
    dwellTimer = null;
    void recordUseIfCurrent(memoryId);
  }, DWELL_USE_MS);
}

async function syncDataVersion(): Promise<void> {
  try {
    state.lastDataVersion = await api.dataVersion();
  } catch {
    // Non-fatal; next poll will re-establish baseline.
  }
}

/* Wikilink hover/focus preview */

function hideWikilinkPreview(): void {
  if (previewTimer !== null) {
    window.clearTimeout(previewTimer);
    previewTimer = null;
  }
  previewSeq += 1;
  previewTarget = null;
  dom.wikilinkPreview.hidden = true;
}

async function showWikilinkPreview(
  btn: HTMLButtonElement,
  title: string,
  seq: number,
): Promise<void> {
  if (
    seq !== previewSeq ||
    previewTarget !== btn ||
    !btn.isConnected ||
    state.graphOpen ||
    state.editorMode !== "read"
  ) {
    return;
  }

  let resolved: Memory | null = null;
  try {
    const match = await api.memoryByTitle(title);
    if (seq !== previewSeq || previewTarget !== btn) return;
    if (match) {
      resolved = await api.getMemory(match.id);
    }
  } catch {
    // Show fallback copy if lookup fails.
  }

  if (
    seq !== previewSeq ||
    previewTarget !== btn ||
    !btn.isConnected ||
    state.graphOpen ||
    state.editorMode !== "read"
  ) {
    return;
  }

  dom.wikilinkPreviewTitle.textContent = resolved ? resolved.title : title;
  if (resolved) {
    const cleaned = plainSnippet(resolved.body, resolved.title);
    const snippet =
      cleaned.length > WIKILINK_PREVIEW_MAX_CHARS
        ? `${cleaned.slice(0, WIKILINK_PREVIEW_MAX_CHARS - 1).trimEnd()}\u2026`
        : cleaned;
    dom.wikilinkPreviewBody.textContent = snippet || "Empty memory.";
  } else {
    dom.wikilinkPreviewBody.textContent = "Not created yet. Click to start a new memory.";
  }

  dom.wikilinkPreview.hidden = false;
  const linkRect = btn.getBoundingClientRect();
  const cardRect = dom.wikilinkPreview.getBoundingClientRect();
  const margin = 12;
  let top = linkRect.bottom + 8;
  if (top + cardRect.height > window.innerHeight - margin && linkRect.top - cardRect.height - 8 >= margin) {
    top = linkRect.top - cardRect.height - 8;
  }
  const left = Math.max(
    margin,
    Math.min(linkRect.left, window.innerWidth - cardRect.width - margin),
  );
  dom.wikilinkPreview.style.left = `${left.toFixed(1)}px`;
  dom.wikilinkPreview.style.top = `${top.toFixed(1)}px`;

  safeAnimate(
    dom.wikilinkPreview,
    [
      { opacity: 0, transform: "translateY(-4px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 140, easing: EASE_OUT },
  );
}

function scheduleWikilinkPreview(btn: HTMLButtonElement): void {
  const title = btn.dataset.title?.trim() ?? "";
  if (!title) return;
  if (previewTarget === btn && (!dom.wikilinkPreview.hidden || previewTimer !== null)) {
    return;
  }
  if (previewTimer !== null) {
    window.clearTimeout(previewTimer);
    previewTimer = null;
  }
  previewTarget = btn;
  const seq = ++previewSeq;
  previewTimer = window.setTimeout(() => {
    previewTimer = null;
    void showWikilinkPreview(btn, title, seq);
  }, WIKILINK_PREVIEW_DELAY_MS);
}

/* Session trail */

function recordSessionTrail(id: number, title: string): void {
  const existingIdx = state.sessionTrail.findIndex((entry) => entry.id === id);
  if (existingIdx >= 0) {
    state.sessionTrail.splice(existingIdx, 1);
  }
  state.sessionTrail.push({ id, title, usedAt: Date.now() });
  lastAddedTrailId = id;
  renderSessionTrail();
  lastAddedTrailId = null;
  dom.sessionTrailChips.scrollLeft = dom.sessionTrailChips.scrollWidth;
  sky?.refreshLayout();
}

function updateSessionTrailTitle(id: number, title: string): void {
  const entry = state.sessionTrail.find((e) => e.id === id);
  if (entry && entry.title !== title) {
    entry.title = title;
    renderSessionTrail();
  }
}

function removeFromSessionTrail(id: number): void {
  const before = state.sessionTrail.length;
  state.sessionTrail = state.sessionTrail.filter((e) => e.id !== id);
  if (state.sessionTrail.length !== before) {
    renderSessionTrail();
    sky?.refreshLayout();
  }
}

function renderSessionTrail(): void {
  if (state.sessionTrail.length === 0) {
    dom.sessionTrail.hidden = true;
    dom.sessionTrailChips.replaceChildren();
    return;
  }

  dom.sessionTrail.hidden = false;
  dom.sessionTrailChips.replaceChildren();
  const now = Date.now();
  const openId = !state.graphOpen ? (state.openMemory?.id ?? null) : null;

  state.sessionTrail.forEach((entry, idx) => {
    const stale = now - entry.usedAt > SESSION_WINDOW_MS;
    let connector: HTMLSpanElement | null = null;
    if (idx > 0) {
      const prevStale = now - state.sessionTrail[idx - 1].usedAt > SESSION_WINDOW_MS;
      connector = document.createElement("span");
      connector.className = !stale && !prevStale ? "trail-connector is-fresh" : "trail-connector";
      connector.setAttribute("aria-hidden", "true");
      dom.sessionTrailChips.appendChild(connector);
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = stale ? "trail-chip is-stale" : "trail-chip";
    btn.textContent = entry.title;
    btn.title = stale
      ? "Older than 30 min: no longer links with new uses"
      : entry.title;
    if (openId === entry.id) {
      btn.setAttribute("aria-current", "true");
    }
    btn.addEventListener("click", () => {
      guardUnsaved(() => void openMemoryById(entry.id));
    });
    dom.sessionTrailChips.appendChild(btn);

    if (entry.id === lastAddedTrailId && motionOK()) {
      if (connector) {
        safeAnimate(
          connector,
          [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
          { duration: 180, easing: EASE_OUT },
        );
      }
      safeAnimate(
        btn,
        [
          { opacity: 0, transform: "translateX(12px)" },
          { opacity: 1, transform: "translateX(0)" },
        ],
        { duration: 220, easing: EASE_OUT },
      );
    }
  });
}

async function recordUseIfCurrent(memoryId: number): Promise<void> {
  if (state.openMemory?.id !== memoryId || state.markedUsedForOpen) {
    return;
  }
  state.markedUsedForOpen = true;
  try {
    const beforeNeighbors =
      state.neighborsForId === memoryId
        ? state.neighbors
        : await api.neighbors(memoryId);
    if (state.openMemory?.id !== memoryId) {
      return;
    }

    await api.markUsed(memoryId);
    const [updated, afterNeighbors] = await Promise.all([
      api.getMemory(memoryId),
      api.neighbors(memoryId),
    ]);
    const currentTitle = updated?.title ?? state.openMemory?.title ?? "Memory";
    recordSessionTrail(memoryId, currentTitle);

    if (state.openMemory?.id === memoryId) {
      if (updated) {
        state.openMemory = updated;
        renderEditorMeta();
      }
      state.neighbors = afterNeighbors;
      state.neighborsForId = memoryId;
      renderConnections();
      if (state.linkPickerOpen) {
        renderLinkCandidates();
      }
    }

    const learnedUpdates = findLearnedUpdates(beforeNeighbors, afterNeighbors);
    const learnedToast = formatLearnedToast(beforeNeighbors, afterNeighbors, currentTitle);
    const learnedIds = new Set(learnedUpdates.map((u) => u.other));

    let toastShown = false;
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshList(true),
      refreshRecall(learnedIds.size > 0 ? learnedIds : undefined, () => {
        if (learnedToast) {
          showToast(learnedToast, "learned");
          toastShown = true;
        }
      }),
      state.graphOpen ? refreshGraph(true) : Promise.resolve(),
    ]);

    if (learnedToast && !toastShown) {
      showToast(learnedToast, "learned");
    }
  } catch (err) {
    showToast(`Failed to record use: ${errorMessage(err)}`, "error");
  }
}

function updateDirtyUi(): void {
  const dirty = isDirty();
  const hasDraftContent =
    state.isNewDraft &&
    (dom.editorTitle.value.trim().length > 0 || dom.editorBody.value.trim().length > 0);
  dom.unsavedMarker.hidden = !dirty;
  dom.btnSave.disabled = !(dirty && (!state.isNewDraft || hasDraftContent));
  if (!dirty && state.pendingNavigation) {
    clearUnsavedGuard();
  }
}

function clearUnsavedGuard(): void {
  state.pendingNavigation = null;
  dom.unsavedBanner.hidden = true;
}

function guardUnsaved(nextAction: () => void): void {
  if (!isDirty()) {
    clearUnsavedGuard();
    nextAction();
    return;
  }
  state.pendingNavigation = nextAction;
  dom.unsavedBanner.hidden = false;
  dom.btnGuardSave.focus();
}

function renderStats(): void {
  const text = state.stats ? formatStats(state.stats) : "";
  dom.statsLine.textContent = text;
  renderEmptyState();
  if (!state.openMemory && !state.isNewDraft) {
    syncSky(false);
  }
}

function renderResyncButton(): void {
  const folder = state.lastImportDir;
  dom.btnResync.disabled = !folder;
  dom.btnResync.title = folder
    ? `Re-sync ${folder}`
    : "Import a folder first to enable re-sync";
}

function currentListItems(): Array<{ id: number; title: string; snippet?: string; meta?: string }> {
  if (state.mode === "search") {
    return state.hits.map((h) => ({
      id: h.id,
      title: h.title,
      snippet: plainSnippet(h.snippet, h.title),
    }));
  }
  return state.recent.map((m) => ({
    id: m.id,
    title: m.title,
    meta: `${formatRelativeTime(m.updated_at)} \u00B7 ${m.uses} ${m.uses === 1 ? "use" : "uses"}`,
  }));
}

function renderList(): void {
  dom.listLoading.hidden = !state.initialLoading;
  dom.memoryList.setAttribute("aria-busy", String(state.initialLoading || state.searching));

  if (state.initialLoading) {
    dom.memoryList.hidden = true;
    dom.listEmpty.hidden = true;
    dom.listCount.textContent = "…";
    return;
  }
  dom.memoryList.hidden = false;

  const items = currentListItems();
  dom.listHeading.textContent = state.mode === "search" ? "Results" : "Recent";
  dom.listCount.textContent = state.searching ? "…" : String(items.length);
  dom.btnClearSearch.hidden = state.query.length === 0;

  if (state.activeListIndex >= items.length) {
    state.activeListIndex = items.length - 1;
  }

  dom.memoryList.replaceChildren();
  if (items.length === 0) {
    dom.listEmpty.hidden = false;
    dom.listEmpty.replaceChildren();
    const p = document.createElement("p");
    p.className = "quiet-empty";
    p.textContent =
      state.mode === "search"
        ? `No memories match "${state.query.trim()}".`
        : "No memories yet.";
    dom.listEmpty.appendChild(p);
    if (state.mode === "search" && state.query.trim()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = `Create "${state.query.trim()}"`;
      btn.addEventListener("click", () => {
        const title = state.query.trim();
        guardUnsaved(() => startNewDraft(title));
      });
      dom.listEmpty.appendChild(btn);
    }
    dom.searchInput.removeAttribute("aria-activedescendant");
    return;
  }

  dom.listEmpty.hidden = true;
  const openId = state.openMemory?.id ?? null;

  items.forEach((item, index) => {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.id = `mem-option-${item.id}`;
    li.setAttribute("aria-selected", String(index === state.activeListIndex));

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "memory-row";
    btn.dataset.index = String(index);
    btn.dataset.active = String(index === state.activeListIndex);
    if (openId === item.id) {
      btn.setAttribute("aria-current", "true");
    }

    const titleEl = document.createElement("span");
    titleEl.className = "memory-row-title";
    titleEl.textContent = item.title;
    btn.appendChild(titleEl);

    if (item.snippet) {
      const snipEl = document.createElement("span");
      snipEl.className = "memory-row-snippet";
      snipEl.textContent = item.snippet;
      btn.appendChild(snipEl);
    } else if (item.meta) {
      const metaEl = document.createElement("span");
      metaEl.className = "memory-row-meta";
      metaEl.textContent = item.meta;
      btn.appendChild(metaEl);
    }

    btn.addEventListener("focus", () => {
      if (state.activeListIndex !== index) {
        state.activeListIndex = index;
        syncActiveListDescendant(false);
      }
    });

    btn.addEventListener("click", () => {
      state.activeListIndex = index;
      guardUnsaved(() => void openMemoryById(item.id));
    });

    li.appendChild(btn);
    dom.memoryList.appendChild(li);
  });

  syncActiveListDescendant(false);
}

function syncActiveListDescendant(moveFocus: boolean): void {
  const items = currentListItems();
  const rows = Array.from(dom.memoryList.querySelectorAll<HTMLButtonElement>(".memory-row"));
  rows.forEach((row, idx) => {
    const active = idx === state.activeListIndex;
    row.dataset.active = String(active);
    row.parentElement?.setAttribute("aria-selected", String(active));
    if (active) {
      row.scrollIntoView({ block: "nearest" });
      if (moveFocus) {
        row.focus();
      }
    }
  });
  const activeItem = items[state.activeListIndex];
  if (activeItem) {
    dom.searchInput.setAttribute("aria-activedescendant", `mem-option-${activeItem.id}`);
  } else {
    dom.searchInput.removeAttribute("aria-activedescendant");
  }
}

function renderEditorMeta(): void {
  if (state.isNewDraft) {
    dom.editorMeta.textContent = "New memory draft";
    return;
  }
  const m = state.openMemory;
  if (!m) {
    dom.editorMeta.textContent = "";
    return;
  }
  const parts = [
    `${m.uses} ${m.uses === 1 ? "use" : "uses"}`,
    `Updated ${formatRelativeTime(m.updated_at)}`,
  ];
  if (m.source) {
    parts.push(basename(m.source));
  }
  dom.editorMeta.textContent = parts.join(" \u00B7 ");
  dom.editorMeta.title = m.source ?? "";
}

function renderReadView(): void {
  hideWikilinkPreview();
  const m = state.openMemory;
  if (!m) {
    dom.readTitle.textContent = "";
    dom.readBody.replaceChildren();
    dom.readEmpty.hidden = true;
    return;
  }
  dom.readTitle.textContent = m.title;
  const html = renderMarkdown(m.body, m.title);
  // Safe: renderMarkdown HTML-escapes all untrusted source text and only emits allowlisted tags.
  dom.readBody.innerHTML = html;
  dom.readEmpty.hidden = html.length > 0;
}

function renderEditorShell(): void {
  dom.btnGraph.setAttribute("aria-pressed", String(state.graphOpen));

  if (state.graphOpen) {
    hideWikilinkPreview();
    dom.emptyState.hidden = true;
    dom.editorView.hidden = true;
    dom.graphView.hidden = false;
    renderSessionTrail();
    sky?.setPaused(true);
    return;
  }

  dom.graphView.hidden = true;
  lastSegmentedGeom = null;
  sky?.setPaused(false);
  const open = isEditorOpen();
  const hasFatalError = !dom.workspaceError.hidden;
  dom.emptyState.hidden = open || hasFatalError;
  dom.editorView.hidden = !open || hasFatalError;
  renderSessionTrail();

  if (!open) {
    hideWikilinkPreview();
    clearUnsavedGuard();
    closeDeleteConfirm();
    closeLinkPicker();
    renderEmptyState();
    sky?.refreshLayout();
    return;
  }

  const editing = state.editorMode === "edit";
  dom.readContent.hidden = editing;
  dom.editContent.hidden = !editing;
  dom.btnEdit.hidden = editing || state.isNewDraft;
  dom.btnSave.hidden = !editing;
  dom.btnCancelEdit.hidden = !editing || state.isNewDraft;
  dom.btnDelete.hidden = state.isNewDraft || !dom.deleteConfirm.hidden;
  dom.btnDiscardDraft.hidden = !state.isNewDraft;
  dom.connectionsSection.hidden = state.isNewDraft;

  if (editing) {
    hideWikilinkPreview();
  }
  if (state.isNewDraft) {
    closeDeleteConfirm();
    closeLinkPicker();
  }
  if (!editing) {
    clearUnsavedGuard();
    renderReadView();
  }
  renderEditorMeta();
  updateDirtyUi();
  sky?.refreshLayout();
}

type DocumentWithVT = Document & {
  startViewTransition?: (callback: () => void) => { finished: Promise<void> };
};

function transitionNoteContent(updateDom: () => void): void {
  if (!motionOK()) {
    updateDom();
    return;
  }

  const docWithVT = document as DocumentWithVT;
  if (typeof docWithVT.startViewTransition === "function" && !dom.editorView.hidden) {
    dom.editorScroll.classList.add("is-note-transitioning");
    try {
      const vt = docWithVT.startViewTransition(() => {
        updateDom();
      });
      void vt.finished
        .catch(() => {
          // Rapid note switches can skip an in-flight transition; non-fatal.
        })
        .finally(() => {
          dom.editorScroll.classList.remove("is-note-transitioning");
        });
      return;
    } catch {
      dom.editorScroll.classList.remove("is-note-transitioning");
    }
  }

  updateDom();
  safeAnimate(
    dom.editorDoc,
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 200, easing: EASE_OUT },
  );
}

function enterEditMode(): void {
  if (state.graphOpen || !state.openMemory || state.isNewDraft || state.editorMode === "edit") {
    return;
  }
  hideWikilinkPreview();
  state.editorMode = "edit";
  dom.editorTitle.value = state.openMemory.title;
  dom.editorBody.value = state.openMemory.body;
  syncBodyGrow();
  renderEditorShell();
  dom.editorBody.focus();
}

function exitEditMode(): void {
  if (!state.openMemory || state.isNewDraft) {
    return;
  }
  dom.editorTitle.value = state.savedTitle;
  dom.editorBody.value = state.savedBody;
  syncBodyGrow();
  state.editorMode = "read";
  renderEditorShell();
}

function openDeleteConfirm(): void {
  dom.btnDelete.hidden = true;
  dom.deleteConfirm.hidden = false;
  dom.btnDeleteCancel.focus();
}

function closeDeleteConfirm(): void {
  dom.deleteConfirm.hidden = true;
  if (state.openMemory && !state.isNewDraft) {
    dom.btnDelete.hidden = false;
  }
}

function renderConnections(): void {
  const groups = groupConnections(state.neighbors);
  dom.connectionsCount.textContent = String(groups.length);
  dom.connectionsList.replaceChildren();
  dom.connectionsEmpty.hidden = groups.length > 0;

  for (const group of groups) {
    const li = document.createElement("li");
    li.className = "conn-row";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "conn-open";
    openBtn.textContent = group.otherTitle;
    openBtn.title = group.otherTitle;
    openBtn.addEventListener("click", () => {
      guardUnsaved(() => void openMemoryById(group.other));
    });

    const meta = document.createElement("div");
    meta.className = "conn-meta";

    if (group.linkEdge) {
      meta.appendChild(createReasonTag("link", "Linked", "linked"));
    }

    if (group.hebbEdge) {
      const learnedTag = createReasonTag(
        "spark",
        `Learned ${formatWeight(group.hebbEdge.weight)} \u00B7 ${group.hebbEdge.count}x`,
        "learned",
      );
      learnedTag.title = "Learned from co-use (effective weight and count)";
      meta.appendChild(learnedTag);
    }

    const unlinkBtn = document.createElement("button");
    unlinkBtn.type = "button";
    unlinkBtn.className = "icon-btn icon-btn-danger";
    unlinkBtn.setAttribute("aria-label", `Unlink ${group.otherTitle}`);
    unlinkBtn.title = "Not related (unlink)";
    unlinkBtn.appendChild(createIcon("x", 14));
    unlinkBtn.addEventListener("click", () => {
      void handleUnlink(group.other, group.otherTitle);
    });
    meta.appendChild(unlinkBtn);

    li.appendChild(openBtn);
    li.appendChild(meta);
    dom.connectionsList.appendChild(li);
  }
}

function renderLinkCandidates(): void {
  const openId = state.openMemory?.id;
  if (!openId) return;
  const linkedIds = new Set(
    state.neighbors.filter((e) => e.kind === "link").map((e) => e.other),
  );
  const filter = dom.linkSearch.value.trim().toLowerCase();
  const candidates = state.recent.filter(
    (m) =>
      m.id !== openId &&
      !linkedIds.has(m.id) &&
      (filter.length === 0 || m.title.toLowerCase().includes(filter)),
  );

  dom.linkCandidates.replaceChildren();
  if (candidates.length === 0) {
    const li = document.createElement("li");
    li.className = "quiet-empty";
    li.textContent = "No matching memories available to link.";
    dom.linkCandidates.appendChild(li);
    return;
  }

  for (const item of candidates.slice(0, 12)) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-candidate-btn";
    btn.textContent = item.title;
    btn.addEventListener("click", () => {
      void handleAddLink(item.id, item.title);
    });
    li.appendChild(btn);
    dom.linkCandidates.appendChild(li);
  }
}

async function openLinkPicker(): Promise<void> {
  state.linkPickerOpen = true;
  dom.linkPicker.hidden = false;
  dom.btnAddLink.setAttribute("aria-expanded", "true");
  dom.linkSearch.value = "";
  try {
    state.recent = await api.listRecent(RECENT_LIMIT);
  } catch {
    // Fall back to cached recent list if refresh fails.
  }
  renderLinkCandidates();
  dom.linkSearch.focus();
}

function closeLinkPicker(): void {
  state.linkPickerOpen = false;
  dom.linkPicker.hidden = true;
  dom.btnAddLink.setAttribute("aria-expanded", "false");
}

/* Comes to mind list (synced with the sky stars) */

function renderRecall(drawLearnedIds?: ReadonlySet<number>): void {
  const items = state.suggestions;
  dom.recallCount.textContent = String(items.length);
  dom.recallToggleCount.textContent = String(items.length);

  if (state.openMemory) {
    dom.recallContext.textContent = `Related to "${state.openMemory.title}"`;
  } else if (state.query.trim()) {
    dom.recallContext.textContent = `From search "${state.query.trim()}"`;
  } else {
    dom.recallContext.textContent = "From your links and what you use together";
  }

  const contextKey = state.openMemory
    ? `open:${state.openMemory.id}`
    : state.query.trim()
      ? `query:${state.query.trim()}`
      : "empty";
  const suggestionSig = `${contextKey}|${items.map((s) => s.id).join(",")}`;
  const isSameOpenNote = state.openMemory !== null && contextKey === lastRecallContextKey;
  const suggestionsChanged = suggestionSig !== lastSuggestionSignature;

  const firstTopById = new Map<number, number>();
  const prevPctById = new Map(lastRecallBarPct);
  if (isSameOpenNote) {
    const existingCards = Array.from(
      dom.recallList.querySelectorAll<HTMLElement>(".suggestion-card"),
    );
    for (const card of existingCards) {
      const id = Number(card.dataset.id);
      if (Number.isFinite(id)) {
        firstTopById.set(id, card.getBoundingClientRect().top);
      }
    }
  }

  dom.recallList.replaceChildren();
  const nextPctById = new Map<number, number>();

  if (items.length === 0) {
    dom.recallEmpty.hidden = false;
    if (state.openMemory) {
      dom.recallEmpty.textContent =
        "Nothing surfaced yet. Link notes or use related memories together to build pathways.";
    } else if (state.query.trim()) {
      dom.recallEmpty.textContent =
        "No additional connected memories surfaced beyond the direct hits.";
    } else {
      dom.recallEmpty.textContent =
        "Open a memory or type a search to see related memories come to mind.";
    }
    lastRecallContextKey = contextKey;
    lastSuggestionSignature = suggestionSig;
    lastRecallBarPct = nextPctById;
    syncSky(false);
    return;
  }

  dom.recallEmpty.hidden = true;
  const maxActivation = items.reduce((acc, s) => Math.max(acc, s.activation), 0);
  const canDismiss = state.openMemory !== null;
  const renderedCards: Array<{
    id: number;
    li: HTMLLIElement;
    fill: HTMLDivElement;
    pct: number;
    index: number;
  }> = [];

  items.forEach((s, index) => {
    const primaryTone: FilamentKind = s.reasons.some((r) => r.kind === "used_together")
      ? "learned"
      : s.reasons.some((r) => r.kind === "linked")
        ? "linked"
        : "via";

    const li = document.createElement("li");
    li.className = `suggestion-card suggestion-kind-${primaryTone}`;
    li.dataset.id = String(s.id);

    const head = document.createElement("div");
    head.className = "suggestion-head";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "suggestion-open";
    openBtn.textContent = s.title;
    openBtn.addEventListener("click", () => {
      setRecallDrawer(false);
      guardUnsaved(() => void openMemoryById(s.id));
    });
    openBtn.addEventListener("focus", () => setCrossHover(s.id, true));
    openBtn.addEventListener("blur", () => setCrossHover(null, true));
    head.appendChild(openBtn);

    if (canDismiss) {
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "icon-btn icon-btn-danger suggestion-dismiss";
      dismissBtn.setAttribute("aria-label", `Not related: ${s.title}`);
      dismissBtn.title = "Not related";
      dismissBtn.appendChild(createIcon("x", 14));
      dismissBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void handleUnlink(s.id, s.title);
      });
      head.appendChild(dismissBtn);
    }

    li.appendChild(head);

    const cleanedSnippet = plainSnippet(s.snippet, s.title);
    if (cleanedSnippet) {
      const snip = document.createElement("p");
      snip.className = "suggestion-snippet";
      snip.textContent = cleanedSnippet;
      snip.addEventListener("click", () => {
        setRecallDrawer(false);
        guardUnsaved(() => void openMemoryById(s.id));
      });
      li.appendChild(snip);
    }

    const pct =
      maxActivation > 0
        ? Math.min(100, Math.max(1, Math.round((s.activation / maxActivation) * 100)))
        : 0;
    nextPctById.set(s.id, pct);

    const barRow = document.createElement("div");
    barRow.className = "act-row";

    const track = document.createElement("div");
    track.className = "act-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(pct));
    track.setAttribute("aria-label", `Activation ${pct}% relative to top suggestion`);

    const fill = document.createElement("div");
    fill.className = `act-fill act-fill-${primaryTone}`;
    fill.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
    track.appendChild(fill);
    barRow.appendChild(track);
    li.appendChild(barRow);

    if (s.reasons.length > 0) {
      const reasonsEl = document.createElement("div");
      reasonsEl.className = "reason-list";
      for (const reason of s.reasons) {
        const text = formatReason(reason);
        reasonsEl.appendChild(
          createReasonTag(reasonIconName(reason), text, reasonKindTone(reason)),
        );
      }
      li.appendChild(reasonsEl);
    }

    li.addEventListener("pointerenter", () => setCrossHover(s.id, true));
    li.addEventListener("pointerleave", () => setCrossHover(null, true));

    dom.recallList.appendChild(li);
    renderedCards.push({ id: s.id, li, fill, pct, index });
  });

  if (motionOK()) {
    if (!isSameOpenNote) {
      for (const { li, fill, pct, index } of renderedCards) {
        safeAnimate(
          li,
          [
            { opacity: 0, transform: "translateY(8px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          {
            duration: 240,
            delay: index * 35,
            easing: EASE_OUT,
            fill: "backwards",
          },
        );
        safeAnimate(
          fill,
          [
            { transform: "scaleX(0)" },
            { transform: `scaleX(${(pct / 100).toFixed(4)})` },
          ],
          {
            duration: 260,
            delay: index * 35 + 30,
            easing: EASE_OUT,
            fill: "backwards",
          },
        );
      }
    } else {
      for (const { id, li, fill, pct } of renderedCards) {
        const prevTop = firstTopById.get(id);
        if (prevTop !== undefined) {
          const dy = prevTop - li.getBoundingClientRect().top;
          if (Math.abs(dy) > 1) {
            safeAnimate(
              li,
              [{ transform: `translateY(${dy.toFixed(1)}px)` }, { transform: "translateY(0)" }],
              { duration: 300, easing: SPRING_SMOOTH },
            );
          }
          const prevPct = prevPctById.get(id);
          if (prevPct !== undefined && prevPct !== pct) {
            safeAnimate(
              fill,
              [
                { transform: `scaleX(${(prevPct / 100).toFixed(4)})` },
                { transform: `scaleX(${(pct / 100).toFixed(4)})` },
              ],
              { duration: 300, easing: SPRING_SMOOTH },
            );
          }
        } else {
          safeAnimate(
            li,
            [
              { opacity: 0, transform: "translateY(8px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            { duration: 240, easing: EASE_OUT },
          );
          safeAnimate(
            fill,
            [
              { transform: "scaleX(0)" },
              { transform: `scaleX(${(pct / 100).toFixed(4)})` },
            ],
            { duration: 260, easing: EASE_OUT },
          );
        }
      }
    }
  }

  lastRecallContextKey = contextKey;
  lastSuggestionSignature = suggestionSig;
  lastRecallBarPct = nextPctById;
  syncSky(!isSameOpenNote || suggestionsChanged);
  if (drawLearnedIds && drawLearnedIds.size > 0) {
    sky?.triggerLearnedGlow(drawLearnedIds);
  }
}

function setRecallDrawer(open: boolean): void {
  state.recallDrawerOpen = open;
  dom.recallPane.classList.toggle("is-open", open);
  dom.recallBackdrop.hidden = !open;
  dom.btnToggleRecall.setAttribute("aria-expanded", String(open));
  if (open) {
    dom.btnCloseRecall.focus();
  }
}

async function refreshStats(): Promise<void> {
  state.stats = await api.stats();
  renderStats();
}

async function refreshList(preserveActive = false): Promise<void> {
  const seq = ++searchSeq;
  const trimmed = state.query.trim();
  if (trimmed.length > 0) {
    state.searching = true;
    state.listError = null;
    renderListError();
    dom.listCount.textContent = "…";
    dom.memoryList.setAttribute("aria-busy", "true");
    try {
      const hits = await api.search(trimmed, SEARCH_LIMIT, state.searchMode);
      if (seq !== searchSeq) return;
      state.searching = false;
      state.mode = "search";
      state.hits = hits;
      if (!preserveActive) {
        state.activeListIndex = hits.length > 0 ? 0 : -1;
      }
    } catch (err) {
      if (seq !== searchSeq) return;
      state.searching = false;
      state.listError = errorMessage(err);
      renderListError();
      renderList();
      throw err;
    }
  } else {
    state.searching = false;
    state.listError = null;
    renderListError();
    const recent = await api.listRecent(RECENT_LIMIT);
    if (seq !== searchSeq) return;
    state.mode = "recent";
    state.recent = recent;
    state.hits = [];
    if (!preserveActive && state.openMemory) {
      state.activeListIndex = recent.findIndex((m) => m.id === state.openMemory?.id);
    }
  }
  renderList();
  if (state.linkPickerOpen) {
    renderLinkCandidates();
  }
}

async function refreshNeighbors(): Promise<void> {
  if (!state.openMemory) {
    state.neighbors = [];
    state.neighborsForId = null;
    renderConnections();
    return;
  }
  const id = state.openMemory.id;
  const edges = await api.neighbors(id);
  if (state.openMemory?.id !== id) return;
  state.neighbors = edges;
  state.neighborsForId = id;
  renderConnections();
  if (state.linkPickerOpen) {
    renderLinkCandidates();
  }
}

async function refreshRecall(
  drawLearnedIds?: ReadonlySet<number>,
  onRendered?: () => void,
): Promise<void> {
  if (state.openMemory) {
    const id = state.openMemory.id;
    const suggestions = await api.recall(
      { open_ids: [id], exclude_seeds: true },
      RECALL_LIMIT,
    );
    if (state.openMemory?.id !== id) return;
    state.suggestions = suggestions;
    renderRecall(drawLearnedIds);
    onRendered?.();
    if (state.graphOpen && state.graphLayout) {
      renderGraphSvg();
    }
    return;
  }

  const trimmed = state.query.trim();
  if (trimmed.length > 0) {
    const excludeIds = state.hits.map((h) => h.id);
    const suggestions = await api.recall(
      { query: trimmed, exclude_ids: excludeIds },
      RECALL_LIMIT,
    );
    if (state.openMemory !== null || state.query.trim() !== trimmed) return;
    state.suggestions = suggestions;
    renderRecall();
    onRendered?.();
    if (state.graphOpen && state.graphLayout) {
      renderGraphSvg();
    }
    return;
  }

  state.suggestions = [];
  renderRecall();
  onRendered?.();
  if (state.graphOpen && state.graphLayout) {
    renderGraphSvg();
  }
}

async function openMemoryById(id: number): Promise<void> {
  const seq = ++openSeq;
  cancelDwellTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();

  try {
    const mem = await api.getMemory(id);
    if (seq !== openSeq) return;
    if (!mem) {
      showToast("That memory could not be found.", "error");
      await refreshList(true);
      return;
    }

    const switchingNote = state.graphOpen || state.openMemory?.id !== mem.id || state.isNewDraft;
    state.graphOpen = false;
    state.openMemory = mem;
    state.isNewDraft = false;
    state.editorMode = "read";
    state.savedTitle = mem.title;
    state.savedBody = mem.body;
    state.neighbors = [];
    state.neighborsForId = null;
    dom.editorTitle.value = mem.title;
    dom.editorBody.value = mem.body;
    syncBodyGrow();

    const listMatchIdx = currentListItems().findIndex((item) => item.id === mem.id);
    if (listMatchIdx >= 0) {
      state.activeListIndex = listMatchIdx;
    }
    renderList();

    const applyNoteDom = () => {
      renderEditorShell();
      dom.editorScroll.scrollTop = 0;
    };
    if (switchingNote) {
      transitionNoteContent(applyNoteDom);
    } else {
      applyNoteDom();
    }

    scheduleDwellUse(mem.id);
    await Promise.all([refreshNeighbors(), refreshRecall()]);
  } catch (err) {
    showToast(`Failed to open memory: ${errorMessage(err)}`, "error");
  }
}

async function openOrCreateByTitle(title: string): Promise<void> {
  const trimmed = title.trim();
  if (!trimmed) return;
  hideWikilinkPreview();
  try {
    const match = await api.memoryByTitle(trimmed);
    if (match) {
      guardUnsaved(() => void openMemoryById(match.id));
    } else {
      guardUnsaved(() => startNewDraft(trimmed));
    }
  } catch (err) {
    showToast(`Could not resolve "${trimmed}": ${errorMessage(err)}`, "error");
  }
}

function startNewDraft(initialTitle = ""): void {
  cancelDwellTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();

  state.graphOpen = false;
  state.openMemory = null;
  state.isNewDraft = true;
  state.editorMode = "edit";
  state.markedUsedForOpen = false;
  state.savedTitle = "";
  state.savedBody = "";
  state.neighbors = [];
  state.neighborsForId = null;
  dom.editorTitle.value = initialTitle;
  dom.editorBody.value = "";
  syncBodyGrow();
  renderEditorShell();
  renderList();
  void refreshRecall();
  if (initialTitle.trim().length > 0) {
    dom.editorBody.focus();
  } else {
    dom.editorTitle.focus();
  }
}

function closeEditor(): void {
  cancelDwellTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();

  state.openMemory = null;
  state.isNewDraft = false;
  state.editorMode = "read";
  state.markedUsedForOpen = false;
  state.savedTitle = "";
  state.savedBody = "";
  state.neighbors = [];
  state.neighborsForId = null;
  renderEditorShell();
  renderList();
  void refreshRecall();
}

// One save at a time: a second Ctrl+S or click while the first is in flight would otherwise add a new draft twice.
let saveInFlight: Promise<boolean> | null = null;
function saveCurrentMemory(): Promise<boolean> {
  saveInFlight ??= saveCurrentMemoryNow().finally(() => {
    saveInFlight = null;
  });
  return saveInFlight;
}

async function saveCurrentMemoryNow(): Promise<boolean> {
  if (!isEditorOpen()) return false;
  const title = dom.editorTitle.value;
  const body = dom.editorBody.value;
  const wasNewDraft = state.isNewDraft;
  if (wasNewDraft && !title.trim() && !body.trim()) {
    return false;
  }

  try {
    let targetId: number;
    if (wasNewDraft) {
      targetId = await api.addMemory(title, body);
    } else if (state.openMemory) {
      targetId = state.openMemory.id;
      await api.updateMemory(targetId, title, body);
    } else {
      return false;
    }

    cancelDwellTimer();
    let learnedToast: string | null = null;
    let learnedIds: Set<number> | undefined;
    let refreshedNeighbors: Edge[] | null = null;
    const didMarkUse = !state.markedUsedForOpen;

    if (didMarkUse) {
      const beforeNeighbors = wasNewDraft
        ? []
        : state.neighborsForId === targetId
          ? state.neighbors
          : await api.neighbors(targetId);
      state.markedUsedForOpen = true;
      await api.markUsed(targetId);
      refreshedNeighbors = await api.neighbors(targetId);
      const freshForDiff = await api.getMemory(targetId);
      const displayTitle = freshForDiff?.title ?? (title.trim() || "Untitled");
      recordSessionTrail(targetId, displayTitle);
      const learnedUpdates = findLearnedUpdates(beforeNeighbors, refreshedNeighbors);
      if (learnedUpdates.length > 0) {
        learnedIds = new Set(learnedUpdates.map((u) => u.other));
      }
      learnedToast = formatLearnedToast(beforeNeighbors, refreshedNeighbors, displayTitle);

      if (freshForDiff) {
        state.openMemory = freshForDiff;
        state.isNewDraft = false;
        state.editorMode = "read";
        state.savedTitle = freshForDiff.title;
        state.savedBody = freshForDiff.body;
        dom.editorTitle.value = freshForDiff.title;
        dom.editorBody.value = freshForDiff.body;
        syncBodyGrow();
      }
      state.neighbors = refreshedNeighbors;
      state.neighborsForId = targetId;
      renderConnections();
    } else {
      const fresh = await api.getMemory(targetId);
      if (fresh) {
        state.openMemory = fresh;
        state.isNewDraft = false;
        state.editorMode = "read";
        state.savedTitle = fresh.title;
        state.savedBody = fresh.body;
        dom.editorTitle.value = fresh.title;
        dom.editorBody.value = fresh.body;
        syncBodyGrow();
        updateSessionTrailTitle(fresh.id, fresh.title);
      }
    }

    renderEditorShell();
    let toastShown = false;
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshList(true),
      didMarkUse ? Promise.resolve() : refreshNeighbors(),
      refreshRecall(learnedIds, () => {
        if (learnedToast) {
          showToast(learnedToast, "learned");
          toastShown = true;
        }
      }),
    ]);
    if (learnedToast && !toastShown) {
      showToast(learnedToast, "learned");
    } else if (!learnedToast) {
      showToast("Saved");
    }
    return true;
  } catch (err) {
    showToast(`Save failed: ${errorMessage(err)}`, "error");
    return false;
  }
}

async function deleteCurrentMemory(): Promise<void> {
  const mem = state.openMemory;
  if (!mem) return;
  try {
    await api.deleteMemory(mem.id);
    removeFromSessionTrail(mem.id);
    if (state.graphFocusId === mem.id) {
      state.graphFocusId = null;
    }
    closeEditor();
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshList(false),
      refreshRecall(),
    ]);
    showToast(`Deleted "${mem.title}"`);
  } catch (err) {
    showToast(`Delete failed: ${errorMessage(err)}`, "error");
  }
}

async function handleAddLink(otherId: number, otherTitle: string): Promise<void> {
  const openId = state.openMemory?.id;
  if (!openId) return;
  try {
    await api.link(openId, otherId);
    closeLinkPicker();
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshNeighbors(),
      refreshRecall(),
      state.graphOpen ? refreshGraph(true) : Promise.resolve(),
    ]);
    showToast(`Linked to "${otherTitle}"`);
  } catch (err) {
    showToast(`Link failed: ${errorMessage(err)}`, "error");
  }
}

async function handleUnlink(otherId: number, otherTitle: string): Promise<void> {
  const openId = state.openMemory?.id;
  if (!openId) return;
  try {
    await api.unlink(openId, otherId);
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshNeighbors(),
      refreshRecall(),
      state.graphOpen ? refreshGraph(true) : Promise.resolve(),
    ]);
    showToast(`Marked "${otherTitle}" as not related`);
  } catch (err) {
    showToast(`Unlink failed: ${errorMessage(err)}`, "error");
  }
}

async function handleImportFolder(): Promise<void> {
  try {
    const dir = await pickDirectory();
    if (!dir) return;
    const report = await api.importDir(dir);
    state.lastImportDir = dir;
    renderResyncButton();
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshList(true),
      refreshNeighbors(),
      refreshRecall(),
      state.graphOpen ? refreshGraph(true) : Promise.resolve(),
    ]);
    showToast(formatImportSummary(report));
  } catch (err) {
    showToast(`Import failed: ${errorMessage(err)}`, "error");
  }
}

async function handleResync(): Promise<void> {
  try {
    const report = await api.resync();
    await Promise.all([
      syncDataVersion(),
      refreshStats(),
      refreshList(true),
      refreshNeighbors(),
      refreshRecall(),
      state.graphOpen ? refreshGraph(true) : Promise.resolve(),
    ]);
    showToast(formatImportSummary(report));
  } catch (err) {
    showToast(`Re-sync failed: ${errorMessage(err)}`, "error");
  }
}

/* Command palette */

function recentToPaletteMemories(): PaletteMemoryItem[] {
  return state.recent.slice(0, 6).map((m) => ({
    id: m.id,
    title: m.title,
    subtitle: `${formatRelativeTime(m.updated_at)} \u00B7 ${m.uses} ${m.uses === 1 ? "use" : "uses"}`,
  }));
}

function buildPaletteEntries(): PaletteEntry[] {
  const actions = filterPaletteActions(
    createPaletteActions({
      canResync: state.lastImportDir !== null,
      graphOpen: state.graphOpen,
    }),
    state.paletteQuery,
  );
  const entries: PaletteEntry[] = [];
  for (const mem of state.paletteMemories) {
    entries.push({
      kind: "memory",
      id: mem.id,
      title: mem.title,
      subtitle: mem.subtitle,
      disabled: false,
    });
  }
  for (const action of actions) {
    entries.push({
      kind: "action",
      action,
      disabled: Boolean(action.disabled),
    });
  }
  return entries;
}

function findFirstEnabledPaletteIndex(entries: ReadonlyArray<PaletteEntry>): number {
  return entries.findIndex((entry) => !entry.disabled);
}

function renderPaletteResults(): void {
  const entries = buildPaletteEntries();
  state.paletteEntries = entries;

  if (
    state.paletteActiveIndex < 0 ||
    state.paletteActiveIndex >= entries.length ||
    entries[state.paletteActiveIndex]?.disabled
  ) {
    state.paletteActiveIndex = findFirstEnabledPaletteIndex(entries);
  }

  dom.paletteResults.replaceChildren();
  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "palette-empty";
    empty.textContent = `No matching memories or actions for "${state.paletteQuery.trim()}".`;
    dom.paletteResults.appendChild(empty);
    dom.paletteInput.removeAttribute("aria-activedescendant");
    return;
  }

  const memoryEntries: Array<{ entry: Extract<PaletteEntry, { kind: "memory" }>; idx: number }> = [];
  const actionEntries: Array<{ entry: Extract<PaletteEntry, { kind: "action" }>; idx: number }> = [];
  entries.forEach((entry, idx) => {
    if (entry.kind === "memory") {
      memoryEntries.push({ entry, idx });
    } else {
      actionEntries.push({ entry, idx });
    }
  });

  const appendGroup = (
    title: string,
    rows: Array<{ entry: PaletteEntry; idx: number }>,
  ): void => {
    if (rows.length === 0) return;
    const group = document.createElement("div");
    group.className = "palette-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", title);

    const heading = document.createElement("div");
    heading.className = "palette-group-title";
    heading.textContent = title;
    group.appendChild(heading);

    for (const { entry, idx } of rows) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = `palette-opt-${idx}`;
      btn.className = "palette-item";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(idx === state.paletteActiveIndex));
      btn.dataset.paletteIndex = String(idx);
      if (entry.disabled) {
        btn.disabled = true;
      }

      const main = document.createElement("span");
      main.className = "palette-item-main";

      const iconWrap = document.createElement("span");
      iconWrap.className = "palette-item-icon";
      const iconName: IconName =
        entry.kind === "memory" ? "fileText" : (entry.action.icon as IconName);
      iconWrap.appendChild(createIcon(iconName, 14));
      main.appendChild(iconWrap);

      const copy = document.createElement("span");
      copy.className = "palette-item-copy";

      const titleEl = document.createElement("span");
      titleEl.className = "palette-item-title";
      titleEl.textContent = entry.kind === "memory" ? entry.title : entry.action.label;
      copy.appendChild(titleEl);

      const subText = entry.kind === "memory" ? entry.subtitle : entry.action.description;
      if (subText) {
        const subEl = document.createElement("span");
        subEl.className = "palette-item-sub";
        subEl.textContent = subText;
        copy.appendChild(subEl);
      }

      main.appendChild(copy);
      btn.appendChild(main);

      if (entry.kind === "action" && entry.action.shortcut) {
        const kbd = document.createElement("kbd");
        kbd.className = "kbd-hint";
        kbd.textContent = entry.action.shortcut;
        btn.appendChild(kbd);
      }

      btn.addEventListener("pointerenter", () => {
        if (!entry.disabled && state.paletteActiveIndex !== idx) {
          state.paletteActiveIndex = idx;
          syncPaletteSelection(false);
        }
      });

      btn.addEventListener("focus", () => {
        if (!entry.disabled && state.paletteActiveIndex !== idx) {
          state.paletteActiveIndex = idx;
          syncPaletteSelection(false);
        }
      });

      btn.addEventListener("click", () => {
        executePaletteEntry(entry);
      });

      group.appendChild(btn);
    }

    dom.paletteResults.appendChild(group);
  };

  appendGroup("Memories", memoryEntries);
  appendGroup("Actions", actionEntries);
  syncPaletteSelection(false);
}

function syncPaletteSelection(scrollIntoView: boolean): void {
  const buttons = Array.from(
    dom.paletteResults.querySelectorAll<HTMLButtonElement>(".palette-item"),
  );
  for (const btn of buttons) {
    const idx = Number(btn.dataset.paletteIndex);
    const active = idx === state.paletteActiveIndex;
    btn.setAttribute("aria-selected", String(active));
    if (active && scrollIntoView) {
      btn.scrollIntoView({ block: "nearest" });
    }
  }
  if (state.paletteActiveIndex >= 0 && state.paletteEntries[state.paletteActiveIndex]) {
    dom.paletteInput.setAttribute("aria-activedescendant", `palette-opt-${state.paletteActiveIndex}`);
  } else {
    dom.paletteInput.removeAttribute("aria-activedescendant");
  }
}

function movePaletteSelection(delta: 1 | -1): void {
  const entries = state.paletteEntries;
  if (entries.length === 0) return;

  let next = state.paletteActiveIndex;
  if (next < 0) {
    next = delta > 0 ? -1 : entries.length;
  }

  for (let step = 0; step < entries.length; step += 1) {
    const candidate = next + delta;
    if (candidate < 0 || candidate >= entries.length) {
      break;
    }
    next = candidate;
    if (!entries[next].disabled) {
      state.paletteActiveIndex = next;
      syncPaletteSelection(true);
      return;
    }
  }
}

function executePaletteEntry(entry: PaletteEntry): void {
  if (entry.disabled) return;
  const trigger = state.lastPaletteTrigger;
  closeCommandPalette(false);

  if (entry.kind === "memory") {
    guardUnsaved(() => void openMemoryById(entry.id));
    return;
  }

  switch (entry.action.id) {
    case "new":
      guardUnsaved(() => startNewDraft());
      break;
    case "import":
      void handleImportFolder();
      break;
    case "resync":
      void handleResync();
      break;
    case "connect":
      void openConnectModal(trigger ?? dom.btnConnect);
      break;
    case "graph":
      toggleGraphMode();
      break;
  }
}

function executeActivePaletteEntry(): void {
  const entry = state.paletteEntries[state.paletteActiveIndex];
  if (entry && !entry.disabled) {
    executePaletteEntry(entry);
  }
}

function schedulePaletteSearch(): void {
  if (paletteSearchTimer !== null) {
    window.clearTimeout(paletteSearchTimer);
    paletteSearchTimer = null;
  }

  const trimmed = state.paletteQuery.trim();
  if (!trimmed) {
    paletteSearchSeq += 1;
    state.paletteMemories = recentToPaletteMemories();
    state.paletteActiveIndex = 0;
    renderPaletteResults();
    return;
  }

  // Filter stale memories immediately while search runs so fast keyboard selection never hits an unrelated note.
  const low = trimmed.toLowerCase();
  state.paletteMemories = state.paletteMemories.filter((m) =>
    m.title.toLowerCase().includes(low),
  );
  state.paletteActiveIndex = 0;
  renderPaletteResults();

  const seq = ++paletteSearchSeq;
  paletteSearchTimer = window.setTimeout(() => {
    paletteSearchTimer = null;
    void api
      .search(trimmed, 8, state.searchMode)
      .then((hits) => {
        if (seq !== paletteSearchSeq || !state.paletteOpen) return;
        const prevIds = state.paletteMemories.map((m) => m.id).join(",");
        const nextMemories = hits.map((h) => ({
          id: h.id,
          title: h.title,
          subtitle: plainSnippet(h.snippet, h.title),
        }));
        const nextIds = nextMemories.map((m) => m.id).join(",");
        state.paletteMemories = nextMemories;
        if (prevIds !== nextIds) {
          state.paletteActiveIndex = 0;
        }
        renderPaletteResults();
      })
      .catch(() => {
        // Keep current results if search fails.
      });
  }, PALETTE_SEARCH_DEBOUNCE_MS);
}

function cancelPaletteAnims(): void {
  paletteBackdropAnim?.cancel();
  palettePanelAnim?.cancel();
  paletteBackdropAnim = null;
  palettePanelAnim = null;
}

function openCommandPalette(trigger?: HTMLElement | null): void {
  if (!dom.connectModal.hidden) return;
  hideWikilinkPreview();

  paletteCloseSeq += 1;
  cancelPaletteAnims();
  dom.commandPalette.classList.remove("is-closing");

  if (state.paletteOpen) {
    dom.paletteInput.focus();
    dom.paletteInput.select();
    return;
  }

  state.lastPaletteTrigger =
    trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  state.paletteOpen = true;
  state.paletteQuery = "";
  state.paletteActiveIndex = 0;
  state.paletteMemories = recentToPaletteMemories();
  dom.paletteInput.value = "";
  dom.commandPalette.hidden = false;
  renderPaletteResults();
  dom.paletteInput.focus();

  if (motionOK()) {
    paletteBackdropAnim = safeAnimate(dom.commandPalette, [{ opacity: 0 }, { opacity: 1 }], {
      duration: 150,
      easing: EASE_OUT,
    });
    palettePanelAnim = safeAnimate(
      dom.palettePanel,
      [
        { opacity: 0, transform: "translateY(-8px) scale(0.985)" },
        { opacity: 1, transform: "translateY(0) scale(1)" },
      ],
      { duration: 170, easing: EASE_OUT },
    );
  }
}

function closeCommandPalette(restoreFocus = true): void {
  if (!state.paletteOpen) return;
  if (paletteSearchTimer !== null) {
    window.clearTimeout(paletteSearchTimer);
    paletteSearchTimer = null;
  }
  paletteSearchSeq += 1;
  state.paletteOpen = false;
  dom.paletteInput.removeAttribute("aria-activedescendant");
  const trigger = state.lastPaletteTrigger;
  state.lastPaletteTrigger = null;

  cancelPaletteAnims();

  if (!motionOK()) {
    dom.commandPalette.classList.remove("is-closing");
    dom.commandPalette.hidden = true;
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus();
    }
    return;
  }

  if (restoreFocus && trigger && trigger.isConnected) {
    trigger.focus();
  }

  const closeSeq = ++paletteCloseSeq;
  dom.commandPalette.classList.add("is-closing");

  paletteBackdropAnim = safeAnimate(dom.commandPalette, [{ opacity: 1 }, { opacity: 0 }], {
    duration: 120,
    easing: EASE_OUT,
    fill: "forwards",
  });
  palettePanelAnim = safeAnimate(
    dom.palettePanel,
    [
      { opacity: 1, transform: "translateY(0) scale(1)" },
      { opacity: 0, transform: "translateY(-6px) scale(0.985)" },
    ],
    { duration: 120, easing: EASE_OUT, fill: "forwards" },
  );

  const finishClose = () => {
    if (closeSeq !== paletteCloseSeq || state.paletteOpen) return;
    dom.commandPalette.hidden = true;
    dom.commandPalette.classList.remove("is-closing");
    cancelPaletteAnims();
  };

  if (palettePanelAnim) {
    void palettePanelAnim.finished.then(finishClose, finishClose);
  } else {
    finishClose();
  }
}

function trapFocusInContainer(container: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== "Tab") return;
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;

  if (!active || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/* Graph view */

function getGraphStageSize(): { width: number; height: number } {
  const rect = dom.graphSvg.getBoundingClientRect();
  return {
    width: rect.width > 40 ? rect.width : 800,
    height: rect.height > 40 ? rect.height : 600,
  };
}

function updateGraphScaledPositions(scale: number): void {
  for (const edge of renderedGraphEdges) {
    let x1 = edge.p1.x * scale;
    let y1 = edge.p1.y * scale;
    let x2 = edge.p2.x * scale;
    let y2 = edge.p2.y * scale;

    if (edge.dualOffset !== 0) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        const nx = (-dy / len) * edge.dualOffset;
        const ny = (dx / len) * edge.dualOffset;
        x1 += nx;
        y1 += ny;
        x2 += nx;
        y2 += ny;
      }
    }

    edge.line.setAttribute("x1", x1.toFixed(2));
    edge.line.setAttribute("y1", y1.toFixed(2));
    edge.line.setAttribute("x2", x2.toFixed(2));
    edge.line.setAttribute("y2", y2.toFixed(2));
  }

  for (const node of renderedGraphNodes) {
    const transform = `translate(${(node.x * scale).toFixed(2)} ${(node.y * scale).toFixed(2)})`;
    node.g.setAttribute("transform", transform);
    node.labelWrap.setAttribute("transform", transform);
  }
}

function applyGraphTransform(forceScaleUpdate = false): void {
  const { tx, ty, scale } = state.graphTransform;
  // Keep #graph-viewport unscaled (translation only) so circles and 12 px labels stay crisp at any zoom.
  dom.graphViewport.setAttribute("transform", `translate(${tx.toFixed(2)} ${ty.toFixed(2)})`);
  if (forceScaleUpdate || scale !== lastRenderedGraphScale) {
    updateGraphScaledPositions(scale);
    lastRenderedGraphScale = scale;
  }
}

function fitGraphToView(): void {
  const layout = state.graphLayout;
  if (!layout || layout.nodes.length === 0) return;
  const { width, height } = getGraphStageSize();
  const focusId = activeGraphFocusId();
  const visibleLabels = selectVisibleLabelIds(
    layout.nodes,
    focusId ?? state.openMemory?.id ?? null,
    20,
  );
  const labelHalfWidths = new Map<number, number>();
  for (const entry of renderedGraphNodes) {
    if (!entry.isLabeled) continue;
    const measured = entry.label.getComputedTextLength();
    if (Number.isFinite(measured) && measured > 0) {
      labelHalfWidths.set(entry.id, measured / 2 + 4);
    }
  }
  state.graphTransform = computeFitTransform(layout.nodes, width, height, {
    visibleLabelIds: visibleLabels,
    labelHalfWidths,
    minScale: GRAPH_MIN_SCALE,
    maxScale: GRAPH_FIT_MAX_SCALE,
    fillRatio: 0.85,
  });
  applyGraphTransform();
}

function zoomGraphAt(factor: number, screenX: number, screenY: number): void {
  const prev = state.graphTransform;
  const nextScale = Math.min(GRAPH_MAX_SCALE, Math.max(GRAPH_MIN_SCALE, prev.scale * factor));
  if (nextScale === prev.scale) return;
  const ratio = nextScale / prev.scale;
  state.graphTransform = {
    tx: screenX - (screenX - prev.tx) * ratio,
    ty: screenY - (screenY - prev.ty) * ratio,
    scale: nextScale,
  };
  applyGraphTransform();
}

function zoomGraphCenter(factor: number): void {
  const { width, height } = getGraphStageSize();
  zoomGraphAt(factor, width / 2, height / 2);
}

function activeGraphFocusId(): number | null {
  if (state.graphScope !== "around") return null;
  return state.graphFocusId ?? state.openMemory?.id ?? null;
}

function updateSegmentedThumb(animate: boolean): void {
  if (dom.graphView.hidden) {
    lastSegmentedGeom = null;
    return;
  }
  const activeBtn = state.graphScope === "around" ? dom.btnGraphAround : dom.btnGraphMostUsed;
  const containerRect = dom.graphScopeSegmented.getBoundingClientRect();
  const btnRect = activeBtn.getBoundingClientRect();
  if (btnRect.width <= 0 || containerRect.width <= 0) {
    return;
  }

  const left = btnRect.left - containerRect.left;
  const width = btnRect.width;

  dom.graphScopeThumb.hidden = false;
  dom.graphScopeThumb.style.width = `${width.toFixed(1)}px`;
  dom.graphScopeThumb.style.transform = `translateX(${left.toFixed(1)}px)`;

  if (animate && motionOK() && lastSegmentedGeom) {
    const moved =
      Math.abs(lastSegmentedGeom.left - left) > 0.5 ||
      Math.abs(lastSegmentedGeom.width - width) > 0.5;
    if (moved) {
      segmentedThumbAnim?.cancel();
      const scaleX = lastSegmentedGeom.width / width;
      segmentedThumbAnim = safeAnimate(
        dom.graphScopeThumb,
        [
          {
            transform: `translateX(${lastSegmentedGeom.left.toFixed(1)}px) scaleX(${scaleX.toFixed(4)})`,
          },
          { transform: `translateX(${left.toFixed(1)}px) scaleX(1)` },
        ],
        { duration: 220, easing: SPRING_SNAPPY },
      );
    }
  }

  lastSegmentedGeom = { left, width };
}

function updateGraphScopeButtons(animate = false): void {
  const hasFocusTarget = (state.graphFocusId ?? state.openMemory?.id ?? null) !== null;
  dom.btnGraphAround.disabled = !hasFocusTarget;
  dom.btnGraphAround.setAttribute("aria-pressed", String(state.graphScope === "around"));
  dom.btnGraphMostUsed.setAttribute("aria-pressed", String(state.graphScope === "most_used"));
  updateSegmentedThumb(animate);
}

function syncGraphHighlight(): void {
  const activeId = hoveredGraphNodeId ?? focusedGraphNodeId;
  if (activeId === null) {
    for (const node of renderedGraphNodes) {
      node.g.classList.remove("is-dimmed");
      node.label.classList.remove("is-dimmed", "is-active");
    }
    for (const edge of renderedGraphEdges) {
      edge.line.classList.remove("is-dimmed");
    }
    return;
  }

  const neighbors = graphAdjacency.get(activeId) ?? new Set<number>();
  for (const node of renderedGraphNodes) {
    const keep = node.id === activeId || neighbors.has(node.id);
    const isSelf = node.id === activeId;
    node.g.classList.toggle("is-dimmed", !keep);
    node.label.classList.toggle("is-dimmed", !keep);
    node.label.classList.toggle("is-active", isSelf);
    if (isSelf && renderedLabelsGroup) {
      renderedLabelsGroup.appendChild(node.labelWrap);
    }
  }
  for (const edge of renderedGraphEdges) {
    const keep = edge.a === activeId || edge.b === activeId;
    edge.line.classList.toggle("is-dimmed", !keep);
  }
}

function animateGraphEntry(): void {
  if (!motionOK() || renderedGraphNodes.length === 0) return;

  const scale = state.graphTransform.scale;
  let sumX = 0;
  let sumY = 0;
  for (const node of renderedGraphNodes) {
    sumX += node.x * scale;
    sumY += node.y * scale;
  }
  const cx = sumX / renderedGraphNodes.length;
  const cy = sumY / renderedGraphNodes.length;

  let maxDist = 0;
  for (const node of renderedGraphNodes) {
    maxDist = Math.max(maxDist, Math.hypot(node.x * scale - cx, node.y * scale - cy));
  }

  for (const node of renderedGraphNodes) {
    const sx = node.x * scale;
    const sy = node.y * scale;
    const dist = Math.hypot(sx - cx, sy - cy);
    const delay = maxDist > 0 ? Math.round((dist / maxDist) * 120) : 0;
    const dx = (cx - sx).toFixed(2);
    const dy = (cy - sy).toFixed(2);

    safeAnimate(
      node.inner,
      [
        { transform: `translate(${dx}px, ${dy}px) scale(0.78)`, opacity: 0 },
        { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      ],
      { duration: 380, delay, easing: EASE_OUT, fill: "backwards" },
    );

    if (node.isLabeled) {
      safeAnimate(
        node.label,
        [
          { transform: `translate(${dx}px, ${dy}px)`, opacity: 0 },
          { transform: "translate(0px, 0px)", opacity: 1 },
        ],
        { duration: 380, delay, easing: EASE_OUT, fill: "backwards" },
      );
    }
  }

  if (renderedEdgesGroup) {
    safeAnimate(renderedEdgesGroup, [{ opacity: 0 }, { opacity: 1 }], {
      duration: 280,
      delay: 100,
      easing: EASE_OUT,
      fill: "backwards",
    });
  }
}

function renderGraphSvg(): void {
  updateGraphScopeButtons();
  const data = state.graphData;
  const layout = state.graphLayout;
  hoveredGraphNodeId = null;
  focusedGraphNodeId = null;

  if (!data || !layout || layout.nodes.length === 0) {
    renderedGraphEdges = [];
    renderedGraphNodes = [];
    renderedEdgesGroup = null;
    renderedLabelsGroup = null;
    graphAdjacency = new Map();
    dom.graphViewport.replaceChildren();
    dom.graphSvg.setAttribute("hidden", "");
    dom.graphHint.hidden = true;
    dom.graphEmpty.hidden = false;
    dom.graphMeta.textContent = "0 nodes";
    return;
  }

  dom.graphSvg.removeAttribute("hidden");
  dom.graphHint.hidden = false;
  dom.graphEmpty.hidden = true;

  const focusId = activeGraphFocusId();
  const focusNode = focusId !== null ? layout.nodes.find((n) => n.id === focusId) : null;
  const nodeWord = layout.nodes.length === 1 ? "node" : "nodes";
  const edgeWord = data.edges.length === 1 ? "edge" : "edges";
  dom.graphMeta.textContent = focusNode
    ? `Around "${truncateGraphLabel(focusNode.title, 24)}" \u00B7 ${layout.nodes.length} ${nodeWord} \u00B7 ${data.edges.length} ${edgeWord}`
    : `${layout.nodes.length} ${nodeWord} \u00B7 ${data.edges.length} ${edgeWord}`;

  const posById = layout.positions;
  const visibleLabels = selectVisibleLabelIds(
    layout.nodes,
    focusId ?? state.openMemory?.id ?? null,
    20,
  );
  const openId = state.openMemory?.id ?? null;
  const suggestionIds = new Set(state.suggestions.map((s) => s.id));

  const adjacency = new Map<number, Set<number>>();
  const addAdj = (u: number, v: number) => {
    let set = adjacency.get(u);
    if (!set) {
      set = new Set<number>();
      adjacency.set(u, set);
    }
    set.add(v);
  };

  // Count how many edge kinds share each unordered pair so dual edges stay visibly parallel at any zoom.
  const pairCounts = new Map<string, number>();
  for (const e of data.edges) {
    const key = e.a < e.b ? `${e.a}:${e.b}` : `${e.b}:${e.a}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    addAdj(e.a, e.b);
    addAdj(e.b, e.a);
  }
  graphAdjacency = adjacency;

  const edgesGroup = document.createElementNS(SVG_NS, "g");
  edgesGroup.setAttribute("class", "graph-edges");
  const nextEdges: RenderedGraphEdge[] = [];

  for (const edge of data.edges) {
    const p1 = posById.get(edge.a);
    const p2 = posById.get(edge.b);
    if (!p1 || !p2) continue;

    const pairKey = edge.a < edge.b ? `${edge.a}:${edge.b}` : `${edge.b}:${edge.a}`;
    const dualOffset =
      (pairCounts.get(pairKey) ?? 0) > 1 ? (edge.kind === "linked" ? -2 : 2) : 0;

    const line = document.createElementNS(SVG_NS, "line");
    if (edge.kind === "linked") {
      line.setAttribute("class", "graph-edge graph-edge-linked");
    } else {
      line.setAttribute("class", "graph-edge graph-edge-learned");
      const opacity = Math.min(0.95, Math.max(0.3, 0.3 + 0.65 * Math.min(1, edge.weight)));
      line.setAttribute("stroke-opacity", opacity.toFixed(2));
    }
    edgesGroup.appendChild(line);
    nextEdges.push({ a: edge.a, b: edge.b, line, p1, p2, dualOffset });
  }

  const nodesGroup = document.createElementNS(SVG_NS, "g");
  nodesGroup.setAttribute("class", "graph-nodes");
  const labelsGroup = document.createElementNS(SVG_NS, "g");
  labelsGroup.setAttribute("class", "graph-labels");
  labelsGroup.setAttribute("aria-hidden", "true");
  const nextNodes: RenderedGraphNode[] = [];

  // Draw focus and open nodes last so they sit above neighbouring nodes and labels.
  const orderedNodes = [...layout.nodes].sort((a, b) => {
    const rank = (id: number) => (id === openId ? 2 : id === focusId ? 1 : 0);
    return rank(a.id) - rank(b.id);
  });

  for (const node of orderedNodes) {
    const isOpen = openId === node.id;
    const isFocus = focusId === node.id;
    const isLabeled = visibleLabels.has(node.id);
    const isSuggested = suggestionIds.has(node.id);

    const g = document.createElementNS(SVG_NS, "g");
    const classes = ["graph-node"];
    if (isOpen) classes.push("is-open");
    if (isFocus) classes.push("is-focus");
    if (isSuggested) classes.push("is-suggested");
    if (isLabeled) classes.push("is-labeled");
    g.setAttribute("class", classes.join(" "));
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    const usesLabel = node.uses === 1 ? "use" : "uses";
    const linksLabel = node.degree === 1 ? "link" : "links";
    g.setAttribute(
      "aria-label",
      `${node.title}, ${node.uses} ${usesLabel}, ${node.degree} ${linksLabel}`,
    );
    g.dataset.id = String(node.id);

    const titleEl = document.createElementNS(SVG_NS, "title");
    titleEl.textContent = node.title;
    g.appendChild(titleEl);

    const inner = document.createElementNS(SVG_NS, "g");
    inner.setAttribute("class", "graph-node-inner");

    if (isOpen || isSuggested) {
      const ring = document.createElementNS(SVG_NS, "circle");
      ring.setAttribute(
        "class",
        isOpen ? "graph-node-ring graph-node-ring-open" : "graph-node-ring",
      );
      ring.setAttribute("cx", "0");
      ring.setAttribute("cy", "0");
      ring.setAttribute("r", (node.radius + (isOpen ? 4.5 : 3.5)).toFixed(2));
      inner.appendChild(ring);
    }

    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("class", "graph-node-dot");
    circle.setAttribute("cx", "0");
    circle.setAttribute("cy", "0");
    circle.setAttribute("r", node.radius.toFixed(2));
    inner.appendChild(circle);
    g.appendChild(inner);

    const labelWrap = document.createElementNS(SVG_NS, "g");
    labelWrap.setAttribute("class", "graph-label-wrap");
    const label = document.createElementNS(SVG_NS, "text");
    const labelClasses = ["graph-node-label"];
    if (isLabeled) labelClasses.push("is-labeled");
    if (isOpen) labelClasses.push("is-open");
    if (isFocus) labelClasses.push("is-focus");
    label.setAttribute("class", labelClasses.join(" "));
    label.setAttribute("x", "0");
    label.setAttribute("y", (node.radius + 14).toFixed(2));
    label.setAttribute("text-anchor", "middle");
    label.dataset.id = String(node.id);
    label.textContent = truncateGraphLabel(node.title);
    labelWrap.appendChild(label);
    labelsGroup.appendChild(labelWrap);

    g.addEventListener("pointerenter", () => {
      hoveredGraphNodeId = node.id;
      syncGraphHighlight();
    });
    g.addEventListener("pointerleave", () => {
      if (hoveredGraphNodeId === node.id) {
        hoveredGraphNodeId = null;
      }
      syncGraphHighlight();
    });
    g.addEventListener("focus", () => {
      focusedGraphNodeId = node.id;
      syncGraphHighlight();
    });
    g.addEventListener("blur", () => {
      if (focusedGraphNodeId === node.id) {
        focusedGraphNodeId = null;
      }
      syncGraphHighlight();
    });

    g.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        state.graphFocusId = node.id;
        state.graphScope = "around";
        updateGraphScopeButtons(true);
        void refreshGraph(false);
      } else {
        guardUnsaved(() => void openMemoryById(node.id));
      }
    });

    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) {
          state.graphFocusId = node.id;
          state.graphScope = "around";
          updateGraphScopeButtons(true);
          void refreshGraph(false);
        } else {
          guardUnsaved(() => void openMemoryById(node.id));
        }
      }
    });

    nodesGroup.appendChild(g);
    nextNodes.push({
      id: node.id,
      x: node.x,
      y: node.y,
      g,
      inner,
      labelWrap,
      label,
      isLabeled,
    });
  }

  renderedGraphEdges = nextEdges;
  renderedGraphNodes = nextNodes;
  renderedEdgesGroup = edgesGroup;
  renderedLabelsGroup = labelsGroup;
  dom.graphViewport.replaceChildren(edgesGroup, nodesGroup, labelsGroup);
  applyGraphTransform(true);
}

async function refreshGraph(preservePositions: boolean): Promise<void> {
  const seq = ++graphSeq;
  let focus = activeGraphFocusId();
  if (state.graphScope === "around" && focus === null) {
    state.graphScope = "most_used";
    focus = null;
  }

  try {
    const hadNodes = (state.graphLayout?.nodes.length ?? 0) > 0;
    let data = await api.graph(focus, GRAPH_LIMIT);
    if (seq !== graphSeq || !state.graphOpen) return;

    if (focus !== null && data.nodes.length === 0) {
      state.graphFocusId = null;
      state.graphScope = "most_used";
      focus = null;
      data = await api.graph(null, GRAPH_LIMIT);
      if (seq !== graphSeq || !state.graphOpen) return;
    }

    const { width, height } = getGraphStageSize();
    const layout = layoutGraph(data.nodes, data.edges, {
      width,
      height,
      iterations: 300,
      focusId: focus,
      initialPositions: preservePositions ? state.graphPositions : undefined,
    });

    state.graphData = data;
    state.graphLayout = layout;
    state.graphPositions = layout.positions;
    renderGraphSvg();

    if (!preservePositions || !hadNodes) {
      fitGraphToView();
      animateGraphEntry();
    }
  } catch (err) {
    showToast(`Failed to load graph: ${errorMessage(err)}`, "error");
  }
}

function enterGraphMode(): void {
  cancelDwellTimer();
  hideWikilinkPreview();
  state.graphOpen = true;
  if (state.openMemory) {
    state.graphFocusId = state.openMemory.id;
    state.graphScope = "around";
  } else {
    state.graphFocusId = null;
    state.graphScope = "most_used";
  }
  renderEditorShell();
  updateGraphScopeButtons(false);
  void refreshGraph(false);
}

function exitGraphMode(): void {
  state.graphOpen = false;
  panState = null;
  lastSegmentedGeom = null;
  dom.graphSvg.classList.remove("is-panning");
  renderEditorShell();
  if (state.openMemory && !state.markedUsedForOpen) {
    scheduleDwellUse(state.openMemory.id);
  }
}

function toggleGraphMode(): void {
  if (state.graphOpen) {
    exitGraphMode();
  } else {
    guardUnsaved(() => enterGraphMode());
  }
}

function renderConnectModal(config: McpConfig): void {
  dom.modalMissingExe.hidden = config.exe !== null;
  dom.modalDbPath.textContent = config.db;
  dom.snippetClaudeDesktop.textContent = config.claude_desktop;
  dom.snippetClaudeCode.textContent = config.claude_code;
  dom.snippetCursor.textContent = config.cursor;
}

async function openConnectModal(trigger: HTMLElement): Promise<void> {
  hideWikilinkPreview();
  state.lastModalTrigger = trigger;
  try {
    const config = await api.mcpConfig();
    renderConnectModal(config);
    dom.connectModal.hidden = false;
    dom.btnCloseModal.focus();
  } catch (err) {
    showToast(`Could not load MCP config: ${errorMessage(err)}`, "error");
  }
}

function closeConnectModal(): void {
  dom.connectModal.hidden = true;
  state.lastModalTrigger?.focus();
  state.lastModalTrigger = null;
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "true");
  ta.className = "sr-only";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
}

function wireCopyButtons(): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".btn-copy"));
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.copyTarget;
      if (!targetId) return;
      const text = document.getElementById(targetId)?.textContent ?? "";
      void copyText(text)
        .then(() => {
          const label = btn.querySelector("span:last-child");
          const iconHolder = btn.querySelector<HTMLElement>(".btn-icon");
          if (label) label.textContent = "Copied";
          if (iconHolder) {
            iconHolder.replaceChildren(createIcon("check", 15));
          }
          window.setTimeout(() => {
            if (label) label.textContent = "Copy";
            if (iconHolder) {
              iconHolder.replaceChildren(createIcon("copy", 15));
            }
          }, 1800);
        })
        .catch((err) => {
          showToast(`Copy failed: ${errorMessage(err)}`, "error");
        });
    });
  }
}

function scheduleSearch(): void {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
  }
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    void runSearchAndRecall();
  }, SEARCH_DEBOUNCE_MS);
}

async function runSearchAndRecall(): Promise<void> {
  try {
    await refreshList(false);
    if (!state.openMemory) {
      await refreshRecall();
    }
  } catch (err) {
    showToast(`Search failed: ${errorMessage(err)}`, "error");
  }
}

function handleListNavigation(e: KeyboardEvent): void {
  const items = currentListItems();
  if (items.length === 0) return;
  const focusInList = document.activeElement !== dom.searchInput;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    state.activeListIndex = Math.min(items.length - 1, state.activeListIndex + 1);
    syncActiveListDescendant(focusInList);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    state.activeListIndex = Math.max(0, state.activeListIndex - 1);
    syncActiveListDescendant(focusInList);
  } else if (e.key === "Enter" && state.activeListIndex >= 0) {
    const item = items[state.activeListIndex];
    if (!item) return;
    e.preventDefault();
    guardUnsaved(() => void openMemoryById(item.id));
  }
}

function handleGlobalKeydown(e: KeyboardEvent): void {
  if (!dom.connectModal.hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeConnectModal();
    } else {
      trapFocusInContainer(dom.connectModal, e);
    }
    return;
  }

  const mod = e.ctrlKey || e.metaKey;

  if (state.paletteOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeCommandPalette(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      movePaletteSelection(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      movePaletteSelection(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeActivePaletteEntry();
    } else if (e.key === "Tab") {
      trapFocusInContainer(dom.palettePanel, e);
    } else if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      dom.paletteInput.focus();
      dom.paletteInput.select();
    }
    return;
  }

  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openCommandPalette();
    return;
  }
  if (mod && e.key.toLowerCase() === "n") {
    e.preventDefault();
    guardUnsaved(() => startNewDraft());
    return;
  }
  if (mod && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (isEditing() && !dom.btnSave.disabled) {
      void saveCurrentMemory();
    }
    return;
  }

  if (
    !mod &&
    !e.altKey &&
    e.key.toLowerCase() === "e" &&
    !isTextInputElement(document.activeElement)
  ) {
    if (!state.graphOpen && state.openMemory && !state.isNewDraft && state.editorMode === "read") {
      e.preventDefault();
      enterEditMode();
      return;
    }
  }

  if (e.key === "Escape") {
    if (!dom.wikilinkPreview.hidden || previewTimer !== null) {
      e.preventDefault();
      hideWikilinkPreview();
      return;
    }
    if (state.recallDrawerOpen) {
      e.preventDefault();
      setRecallDrawer(false);
      dom.btnToggleRecall.focus();
      return;
    }
    if (state.linkPickerOpen) {
      e.preventDefault();
      closeLinkPicker();
      dom.btnAddLink.focus();
      return;
    }
    if (!dom.deleteConfirm.hidden) {
      e.preventDefault();
      closeDeleteConfirm();
      dom.btnDelete.focus();
      return;
    }
    if (!dom.unsavedBanner.hidden) {
      e.preventDefault();
      clearUnsavedGuard();
      return;
    }
    if (document.activeElement === dom.searchInput && state.query.length > 0) {
      e.preventDefault();
      state.query = "";
      dom.searchInput.value = "";
      void runSearchAndRecall();
      return;
    }
    if (!state.graphOpen && isEditing()) {
      e.preventDefault();
      if (state.isNewDraft) {
        guardUnsaved(() => closeEditor());
      } else {
        guardUnsaved(() => exitEditMode());
      }
      return;
    }
    e.preventDefault();
    dom.searchInput.focus();
    dom.searchInput.select();
  }
}

async function pollDataVersion(): Promise<void> {
  if (polling || document.hidden) return;
  polling = true;
  try {
    const version = await api.dataVersion();
    if (state.lastDataVersion === null) {
      state.lastDataVersion = version;
      return;
    }
    if (version === state.lastDataVersion) {
      return;
    }
    state.lastDataVersion = version;

    // External commit detected (e.g. an AI client wrote over MCP): refresh without clobbering edits.
    await Promise.all([refreshStats(), refreshList(true)]);

    if (state.openMemory) {
      const openId = state.openMemory.id;
      const latest = await api.getMemory(openId);
      if (!latest) {
        removeFromSessionTrail(openId);
        if (state.graphFocusId === openId) {
          state.graphFocusId = null;
        }
        if (!isDirty()) {
          closeEditor();
          showToast("The open memory was removed externally.");
        } else {
          showToast("The open memory was deleted externally; your unsaved edits remain.");
        }
      } else if (state.openMemory?.id === openId) {
        state.openMemory = latest;
        updateSessionTrailTitle(latest.id, latest.title);
        if (!isDirty()) {
          state.savedTitle = latest.title;
          state.savedBody = latest.body;
          dom.editorTitle.value = latest.title;
          dom.editorBody.value = latest.body;
          syncBodyGrow();
          if (state.editorMode === "read") {
            renderReadView();
          }
        }
        renderEditorMeta();
      }
      await Promise.all([refreshNeighbors(), refreshRecall()]);
    } else if (state.query.trim()) {
      await refreshRecall();
    }

    if (state.graphOpen) {
      await refreshGraph(true);
    }
  } catch {
    // Polling failures are non-fatal; the next tick will retry.
  } finally {
    polling = false;
  }
}

function wireGraphEvents(): void {
  dom.btnGraph.addEventListener("click", toggleGraphMode);

  dom.btnGraphAround.addEventListener("click", () => {
    const target = state.graphFocusId ?? state.openMemory?.id ?? null;
    if (target === null) return;
    state.graphFocusId = target;
    state.graphScope = "around";
    updateGraphScopeButtons(true);
    void refreshGraph(false);
  });

  dom.btnGraphMostUsed.addEventListener("click", () => {
    state.graphScope = "most_used";
    updateGraphScopeButtons(true);
    void refreshGraph(false);
  });

  dom.btnGraphZoomIn.addEventListener("click", () => zoomGraphCenter(1.25));
  dom.btnGraphZoomOut.addEventListener("click", () => zoomGraphCenter(1 / 1.25));
  dom.btnGraphFit.addEventListener("click", fitGraphToView);

  dom.graphSvg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest(".graph-node")) return;
    panState = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
    dom.graphSvg.setPointerCapture(e.pointerId);
    dom.graphSvg.classList.add("is-panning");
  });

  dom.graphSvg.addEventListener("pointermove", (e) => {
    if (!panState || panState.pointerId !== e.pointerId) return;
    const dx = e.clientX - panState.lastX;
    const dy = e.clientY - panState.lastY;
    panState.lastX = e.clientX;
    panState.lastY = e.clientY;
    state.graphTransform.tx += dx;
    state.graphTransform.ty += dy;
    applyGraphTransform();
  });

  const endPan = (e: PointerEvent) => {
    if (!panState || panState.pointerId !== e.pointerId) return;
    panState = null;
    dom.graphSvg.classList.remove("is-panning");
    if (dom.graphSvg.hasPointerCapture(e.pointerId)) {
      dom.graphSvg.releasePointerCapture(e.pointerId);
    }
  };
  dom.graphSvg.addEventListener("pointerup", endPan);
  dom.graphSvg.addEventListener("pointercancel", endPan);

  dom.graphSvg.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = dom.graphSvg.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomGraphAt(factor, sx, sy);
    },
    { passive: false },
  );
}

function wirePaletteEvents(): void {
  dom.btnCommandPalette.addEventListener("click", () => {
    openCommandPalette(dom.btnCommandPalette);
  });

  dom.commandPalette.addEventListener("click", (e) => {
    if (e.target === dom.commandPalette) {
      closeCommandPalette(true);
    }
  });

  dom.paletteInput.addEventListener("input", () => {
    state.paletteQuery = dom.paletteInput.value;
    schedulePaletteSearch();
  });
}

function wireWikilinkPreviewEvents(): void {
  dom.readBody.addEventListener("mouseover", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      "button.wikilink[data-title]",
    );
    if (!btn) return;
    scheduleWikilinkPreview(btn);
  });

  dom.readBody.addEventListener("mouseout", (e) => {
    if (!previewTarget) return;
    const related = e.relatedTarget as Node | null;
    if (!related || !previewTarget.contains(related)) {
      hideWikilinkPreview();
    }
  });

  dom.readBody.addEventListener("focusin", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
      "button.wikilink[data-title]",
    );
    if (!btn) return;
    scheduleWikilinkPreview(btn);
  });

  dom.readBody.addEventListener("focusout", (e) => {
    if (!previewTarget) return;
    const related = e.relatedTarget as Node | null;
    if (!related || !previewTarget.contains(related)) {
      hideWikilinkPreview();
    }
  });

  dom.editorScroll.addEventListener("scroll", hideWikilinkPreview, { passive: true });
}

function wireEvents(): void {
  dom.btnNew.addEventListener("click", () => guardUnsaved(() => startNewDraft()));
  dom.emptyNew.addEventListener("click", () => startNewDraft());

  dom.btnImport.addEventListener("click", () => void handleImportFolder());
  dom.emptyImport.addEventListener("click", () => void handleImportFolder());
  dom.btnResync.addEventListener("click", () => void handleResync());

  dom.btnConnect.addEventListener("click", () => void openConnectModal(dom.btnConnect));
  dom.emptyConnect.addEventListener("click", () => void openConnectModal(dom.emptyConnect));
  dom.btnCloseModal.addEventListener("click", closeConnectModal);
  dom.connectModal.addEventListener("click", (e) => {
    if (e.target === dom.connectModal) {
      closeConnectModal();
    }
  });

  dom.btnToggleRecall.addEventListener("click", () => {
    setRecallDrawer(!state.recallDrawerOpen);
  });
  dom.btnCloseRecall.addEventListener("click", () => {
    setRecallDrawer(false);
    dom.btnToggleRecall.focus();
  });
  dom.recallBackdrop.addEventListener("click", () => setRecallDrawer(false));

  dom.btnModeKeyword.addEventListener("click", () => setSearchMode("keyword"));
  dom.btnModeMeaning.addEventListener("click", () => setSearchMode("meaning"));
  dom.btnModeHybrid.addEventListener("click", () => setSearchMode("hybrid"));
  dom.btnListErrorAction.addEventListener("click", () => setSearchMode("keyword"));
  dom.btnRetryInit.addEventListener("click", () => void bootLoad());

  dom.searchInput.addEventListener("input", () => {
    state.query = dom.searchInput.value;
    dom.btnClearSearch.hidden = state.query.length === 0;
    scheduleSearch();
  });
  dom.searchInput.addEventListener("keydown", handleListNavigation);
  dom.memoryList.addEventListener("keydown", handleListNavigation);

  dom.btnClearSearch.addEventListener("click", () => {
    state.query = "";
    dom.searchInput.value = "";
    dom.searchInput.focus();
    void runSearchAndRecall();
  });

  dom.editorTitle.addEventListener("input", updateDirtyUi);
  dom.editorBody.addEventListener("input", () => {
    syncBodyGrow();
    updateDirtyUi();
  });

  dom.btnEdit.addEventListener("click", enterEditMode);
  dom.btnCancelEdit.addEventListener("click", () => guardUnsaved(() => exitEditMode()));
  dom.readContent.addEventListener("dblclick", (e) => {
    if ((e.target as HTMLElement | null)?.closest("button.wikilink")) return;
    enterEditMode();
  });
  dom.readBody.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button.wikilink");
    if (!btn) return;
    const title = btn.dataset.title?.trim();
    if (!title) return;
    void openOrCreateByTitle(title);
  });

  dom.btnSave.addEventListener("click", () => void saveCurrentMemory());
  dom.btnDiscardDraft.addEventListener("click", closeEditor);
  dom.btnDelete.addEventListener("click", openDeleteConfirm);
  dom.btnDeleteCancel.addEventListener("click", () => {
    closeDeleteConfirm();
    dom.btnDelete.focus();
  });
  dom.btnDeleteConfirm.addEventListener("click", () => void deleteCurrentMemory());

  dom.btnGuardSave.addEventListener("click", async () => {
    const next = state.pendingNavigation;
    const saved = await saveCurrentMemory();
    if (saved) {
      clearUnsavedGuard();
      next?.();
    }
  });
  dom.btnGuardDiscard.addEventListener("click", () => {
    const next = state.pendingNavigation;
    clearUnsavedGuard();
    next?.();
  });
  dom.btnGuardCancel.addEventListener("click", clearUnsavedGuard);

  dom.btnAddLink.addEventListener("click", () => {
    if (state.linkPickerOpen) {
      closeLinkPicker();
    } else {
      void openLinkPicker();
    }
  });
  dom.btnCloseLinkPicker.addEventListener("click", () => {
    closeLinkPicker();
    dom.btnAddLink.focus();
  });
  dom.linkSearch.addEventListener("input", renderLinkCandidates);

  wirePaletteEvents();
  wireWikilinkPreviewEvents();
  wireGraphEvents();
  wireCopyButtons();
  window.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("resize", () => {
    hideWikilinkPreview();
    updateSegmentedThumb(false);
    sky?.refreshLayout();
  });

  // Cancel any in-flight Web Animations immediately if reduced motion is enabled dynamically.
  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onReducedChange = (ev: MediaQueryListEvent) => {
      if (ev.matches && typeof document.getAnimations === "function") {
        for (const anim of document.getAnimations()) {
          anim.cancel();
        }
      }
    };
    mq.addEventListener?.("change", onReducedChange);
  }
}

async function bootLoad(): Promise<void> {
  state.initialLoading = true;
  dom.workspaceError.hidden = true;
  renderList();

  try {
    const [version, lastDir, modes, mcpCfg] = await Promise.all([
      api.dataVersion(),
      api.lastImportDir(),
      api.searchModes().catch(() => ["keyword"]),
      api.mcpConfig().catch(() => null),
    ]);
    state.lastDataVersion = version;
    state.lastImportDir = lastDir;
    if (mcpCfg?.db) {
      state.modelDataDir = parentDir(mcpCfg.db);
    }

    const available = new Set<SearchMode>(["keyword"]);
    for (const m of modes) {
      const parsed = parseSearchMode(m);
      if (parsed) available.add(parsed);
    }
    state.availableSearchModes = available;
    const savedMode = loadSavedSearchMode();
    state.searchMode = available.has(savedMode) ? savedMode : "keyword";
    renderSearchModes();
    renderResyncButton();

    state.initialLoading = false;
    await Promise.all([refreshStats(), refreshList(false), refreshRecall()]);
    renderEditorShell();
  } catch (err) {
    state.initialLoading = false;
    renderList();
    const msg = errorMessage(err);
    dom.workspaceErrorMsg.textContent = msg;
    dom.workspaceError.hidden = false;
    renderEditorShell();
    showToast(`Failed to load memories: ${msg}`, "error");
  }
}

async function init(): Promise<void> {
  document.documentElement.style.setProperty("--spring-snappy", SPRING_SNAPPY);
  mountStaticIcons();
  renderSearchModes();
  wireEvents();

  sky = new SkyController({
    canvas: dom.skyCanvas,
    container: dom.centerPane,
    getSheetRect: getNoteSheetRect,
    onSelectStar: (id) => {
      guardUnsaved(() => void openMemoryById(id));
    },
    onHoverStar: (id) => {
      setCrossHover(id, false);
    },
  });

  await bootLoad();

  window.setInterval(() => {
    void pollDataVersion();
  }, POLL_INTERVAL_MS);

  window.setInterval(() => {
    if (state.sessionTrail.length > 0) {
      renderSessionTrail();
    }
  }, TRAIL_STALE_CHECK_MS);
}

void init();
