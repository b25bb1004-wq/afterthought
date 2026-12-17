import { api, pickDirectory } from "./api";
import {
  activationToTintStep,
  CHIP_ENTRY_EASE,
  normalizeActivation,
  pickPrimaryChipReason,
  truncateChips,
} from "./chips";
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
  defaultHubId,
  layoutGalaxy,
  pickStar,
  placeOnRing,
  project,
  seededRandom,
  type Camera,
  type GalaxyLayout,
  type PickTarget,
  type Projected,
  type Star,
  type Vec3,
  type Viewport,
} from "./galaxy";
import { truncateGraphLabel } from "./graph";
import { createIcon, type IconName } from "./icons";
import { plainSnippet, renderMarkdown } from "./markdown";
import { motionOK, safeAnimate } from "./motion";
import {
  createPaletteActions,
  filterPaletteActions,
  type PaletteAction,
} from "./palette";
import type {
  Edge,
  GraphData,
  Hit,
  McpConfig,
  Memory,
  MemorySummary,
  SearchMode,
  Stats,
  Suggestion,
} from "./types";

const SEARCH_MODE_STORAGE_KEY = "afterthought.searchMode";
const DRAWER_STORAGE_KEY = "afterthought.drawerOpen";
const DRAWER_PUSH_MIN_WIDTH = 1100;
const SEARCH_DEBOUNCE_MS = 150;
const PALETTE_SEARCH_DEBOUNCE_MS = 60;
const WIKILINK_PREVIEW_DELAY_MS = 350;
const WIKILINK_PREVIEW_MAX_CHARS = 160;
const NOTE_LOADING_DELAY_MS = 90;
const DWELL_USE_MS = 5000;
const POLL_INTERVAL_MS = 1500;
const TRAIL_STALE_CHECK_MS = 30_000;
const SESSION_WINDOW_MS = 30 * 60 * 1000;
const RECENT_LIMIT = 60;
const SEARCH_LIMIT = 30;
const RECALL_LIMIT = 16;
const GRAPH_LIMIT = 120;

type ListMode = "recent" | "search";
type EditorMode = "read" | "edit";
type GraphScope = "around" | "most_used";

interface SessionTrailEntry {
  id: number;
  title: string;
  usedAt: number;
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
  noteLoading: boolean;
  noteError: { id: number; message: string } | null;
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
  recallExpanded: boolean;
  sessionTrail: SessionTrailEntry[];
  stats: Stats | null;
  lastImportDir: string | null;
  lastDataVersion: number | null;
  drawerOpen: boolean;
  menuOpen: boolean;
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
}

const state: AppModel = {
  mode: "recent",
  searchMode: "keyword",
  availableSearchModes: new Set<SearchMode>(["keyword"]),
  modelDataDir: "<data dir>",
  query: "",
  initialLoading: true,
  noteLoading: false,
  noteError: null,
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
  recallExpanded: false,
  sessionTrail: [],
  stats: null,
  lastImportDir: null,
  lastDataVersion: null,
  drawerOpen: false,
  menuOpen: false,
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
};

let searchTimer: number | null = null;
let paletteSearchTimer: number | null = null;
let previewTimer: number | null = null;
let noteLoadingTimer: number | null = null;
let dwellTimer: number | null = null;
let toastTimer: number | null = null;
let polling = false;
let searchSeq = 0;
let paletteSearchSeq = 0;
let previewSeq = 0;
let openSeq = 0;
let graphSeq = 0;

let previewTarget: HTMLButtonElement | null = null;
let lastRecallNoteId: number | null = null;


function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

const dom = {
  btnToggleDrawer: byId<HTMLButtonElement>("btn-toggle-drawer"),
  btnCommandPalette: byId<HTMLButtonElement>("btn-command-palette"),
  btnNew: byId<HTMLButtonElement>("btn-new"),
  btnMenu: byId<HTMLButtonElement>("btn-menu"),
  topbarMenu: byId<HTMLElement>("topbar-menu"),
  btnImport: byId<HTMLButtonElement>("btn-import"),
  btnResync: byId<HTMLButtonElement>("btn-resync"),
  btnConnect: byId<HTMLButtonElement>("btn-connect"),
  btnGraph: byId<HTMLButtonElement>("btn-graph"),
  btnGraphLabel: byId<HTMLElement>("btn-graph-label"),

  workspace: byId<HTMLElement>("workspace"),
  drawerBackdrop: byId<HTMLElement>("drawer-backdrop"),
  drawer: byId<HTMLElement>("drawer"),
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
  btnListErrorRetry: byId<HTMLButtonElement>("btn-list-error-retry"),
  btnListErrorAction: byId<HTMLButtonElement>("btn-list-error-action"),
  listHeading: byId<HTMLElement>("list-heading"),
  listCount: byId<HTMLElement>("list-count"),
  listScroll: byId<HTMLElement>("list-scroll"),
  listLoading: byId<HTMLElement>("list-loading"),
  memoryList: byId<HTMLUListElement>("memory-list"),
  listEmpty: byId<HTMLElement>("list-empty"),
  statsLine: byId<HTMLElement>("stats-line"),

  editorScroll: byId<HTMLElement>("editor-scroll"),
  noteLoading: byId<HTMLElement>("note-loading"),
  workspaceError: byId<HTMLElement>("workspace-error"),
  workspaceErrorMsg: byId<HTMLElement>("workspace-error-msg"),
  btnRetryInit: byId<HTMLButtonElement>("btn-retry-init"),
  noteError: byId<HTMLElement>("note-error"),
  noteErrorMsg: byId<HTMLElement>("note-error-msg"),
  btnRetryNote: byId<HTMLButtonElement>("btn-retry-note"),

  emptyState: byId<HTMLElement>("empty-state"),
  emptyTitle: byId<HTMLElement>("empty-title"),
  emptyLead: byId<HTMLElement>("empty-lead"),
  emptyImport: byId<HTMLButtonElement>("empty-import"),
  emptyNew: byId<HTMLButtonElement>("empty-new"),

  editorView: byId<HTMLElement>("editor-view"),
  unsavedBanner: byId<HTMLElement>("unsaved-banner"),
  btnGuardSave: byId<HTMLButtonElement>("btn-guard-save"),
  btnGuardDiscard: byId<HTMLButtonElement>("btn-guard-discard"),
  btnGuardCancel: byId<HTMLButtonElement>("btn-guard-cancel"),
  sessionTrail: byId<HTMLElement>("session-trail"),
  sessionTrailItems: byId<HTMLElement>("session-trail-items"),

  readContent: byId<HTMLElement>("read-content"),
  readTitle: byId<HTMLElement>("read-title"),
  editorMeta: byId<HTMLElement>("editor-meta"),
  btnEdit: byId<HTMLButtonElement>("btn-edit"),
  btnDelete: byId<HTMLButtonElement>("btn-delete"),
  deleteConfirm: byId<HTMLElement>("delete-confirm"),
  btnDeleteConfirm: byId<HTMLButtonElement>("btn-delete-confirm"),
  btnDeleteCancel: byId<HTMLButtonElement>("btn-delete-cancel"),
  readBody: byId<HTMLElement>("read-body"),
  readEmpty: byId<HTMLElement>("read-empty"),

  editContent: byId<HTMLElement>("edit-content"),
  editorTitle: byId<HTMLInputElement>("editor-title"),
  editMeta: byId<HTMLElement>("edit-meta"),
  unsavedMarker: byId<HTMLElement>("unsaved-marker"),
  btnSave: byId<HTMLButtonElement>("btn-save"),
  btnCancelEdit: byId<HTMLButtonElement>("btn-cancel-edit"),
  btnDiscardDraft: byId<HTMLButtonElement>("btn-discard-draft"),
  editorBodyWrap: byId<HTMLElement>("editor-body-wrap"),
  editorBody: byId<HTMLTextAreaElement>("editor-body"),

  comesToMind: byId<HTMLElement>("comes-to-mind"),
  recallChips: byId<HTMLElement>("recall-chips"),
  recallEmpty: byId<HTMLElement>("recall-empty"),

  connectionsSection: byId<HTMLDetailsElement>("connections-section"),
  connectionsCount: byId<HTMLElement>("connections-count"),
  btnAddLink: byId<HTMLButtonElement>("btn-add-link"),
  linkPicker: byId<HTMLElement>("link-picker"),
  linkSearch: byId<HTMLInputElement>("link-search"),
  btnCloseLinkPicker: byId<HTMLButtonElement>("btn-close-link-picker"),
  linkCandidates: byId<HTMLUListElement>("link-candidates"),
  connectionsList: byId<HTMLUListElement>("connections-list"),
  connectionsEmpty: byId<HTMLElement>("connections-empty"),

  graphView: byId<HTMLElement>("graph-view"),
  btnGraphAround: byId<HTMLButtonElement>("btn-graph-around"),
  btnGraphMostUsed: byId<HTMLButtonElement>("btn-graph-most-used"),
  graphMeta: byId<HTMLElement>("graph-meta"),
  btnGraphZoomOut: byId<HTMLButtonElement>("btn-graph-zoom-out"),
  btnGraphZoomIn: byId<HTMLButtonElement>("btn-graph-zoom-in"),
  btnGraphFit: byId<HTMLButtonElement>("btn-graph-fit"),
  btnCloseGraph: byId<HTMLButtonElement>("btn-close-graph"),
  graphCanvas: byId<HTMLCanvasElement>("graph-canvas"),
  graphLabels: byId<HTMLElement>("graph-labels"),
  graphCard: byId<HTMLElement>("graph-card"),
  graphCardTitle: byId<HTMLElement>("graph-card-title"),
  graphCardMeta: byId<HTMLElement>("graph-card-meta"),
  graphCounts: byId<HTMLElement>("graph-counts"),
  graphTitle: byId<HTMLElement>("graph-title"),
  graphNodes: byId<HTMLUListElement>("graph-nodes"),
  graphSearch: byId<HTMLInputElement>("graph-search"),
  graphEmpty: byId<HTMLElement>("graph-empty"),
  graphHint: byId<HTMLElement>("graph-hint"),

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

function loadSavedDrawerOpen(): boolean {
  try {
    return window.localStorage.getItem(DRAWER_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function saveDrawerOpen(open: boolean): void {
  try {
    window.localStorage.setItem(DRAWER_STORAGE_KEY, String(open));
  } catch {
    // Storage may be unavailable in restricted contexts; non-fatal.
  }
}

function isDrawerOverlayViewport(): boolean {
  return window.innerWidth < DRAWER_PUSH_MIN_WIDTH;
}

function applyDrawerState(): void {
  dom.drawer.hidden = !state.drawerOpen;
  dom.drawerBackdrop.hidden = !state.drawerOpen;
  dom.workspace.classList.toggle("is-drawer-open", state.drawerOpen);
  dom.btnToggleDrawer.setAttribute("aria-expanded", String(state.drawerOpen));
}

function setDrawerOpen(open: boolean, focusSearch = false): void {
  state.drawerOpen = open;
  saveDrawerOpen(open);
  applyDrawerState();
  if (open && focusSearch) {
    dom.searchInput.focus();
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
  dom.btnClearSearch.appendChild(createIcon("x", 14));
  dom.btnCloseLinkPicker.appendChild(createIcon("x", 14));
  dom.btnCloseModal.appendChild(createIcon("x", 16));
  dom.btnGraphZoomOut.appendChild(createIcon("minus", 14));
  dom.btnGraphZoomIn.appendChild(createIcon("plus", 14));

  const holders = Array.from(document.querySelectorAll<HTMLElement>("[data-icon]"));
  for (const holder of holders) {
    const name = holder.dataset.icon as IconName | undefined;
    if (!name) continue;
    let size = 15;
    if (holder.parentElement?.classList.contains("topbar-icon-btn")) {
      size = 17;
    } else if (holder.classList.contains("palette-search-icon")) {
      size = 16;
    } else if (holder.classList.contains("connections-chevron")) {
      size = 14;
    } else if (holder.parentElement?.classList.contains("quiet-icon-btn")) {
      size = 15;
    }
    holder.appendChild(createIcon(name, size));
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function showToast(
  message: string,
  tone: "info" | "error" | "learned" = "info",
): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }

  dom.statusToast.replaceChildren();
  dom.statusToast.dataset.tone = tone;

  if (tone === "error") {
    dom.statusToast.appendChild(createIcon("alert", 15));
  }

  const textSpan = document.createElement("span");
  textSpan.className = "toast-text";
  textSpan.textContent = message;
  dom.statusToast.appendChild(textSpan);
  dom.statusToast.hidden = false;

  const duration = tone === "error" ? 5000 : tone === "learned" ? 4200 : 3200;
  toastTimer = window.setTimeout(() => {
    dom.statusToast.hidden = true;
    toastTimer = null;
  }, duration);
}

/* Top bar kebab menu */

function getEnabledMenuItems(): HTMLButtonElement[] {
  return Array.from(
    dom.topbarMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
  );
}

function openMenu(focusFirst = false): void {
  state.menuOpen = true;
  dom.topbarMenu.hidden = false;
  dom.btnMenu.setAttribute("aria-expanded", "true");
  if (focusFirst) {
    const items = getEnabledMenuItems();
    items[0]?.focus();
  }
}

function closeMenu(restoreFocus = false): void {
  if (!state.menuOpen) return;
  state.menuOpen = false;
  dom.topbarMenu.hidden = true;
  dom.btnMenu.setAttribute("aria-expanded", "false");
  if (restoreFocus) {
    dom.btnMenu.focus();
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
  dom.listErrorText.textContent = `Search failed: ${state.listError}`;
  dom.btnListErrorAction.hidden = state.searchMode === "keyword";
}

function renderEmptyState(): void {
  const total = state.stats?.memories ?? 0;
  if (total === 0) {
    dom.emptyTitle.textContent = "Your memory is empty.";
    dom.emptyLead.textContent =
      "Notes stay local on this machine and surface related memories as you read and write.";
  } else {
    dom.emptyTitle.textContent = "No note open.";
    dom.emptyLead.textContent =
      "Press Ctrl+K to jump to a note, open the library with Ctrl+\\, or start writing.";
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

function clearNoteLoadingTimer(): void {
  if (noteLoadingTimer !== null) {
    window.clearTimeout(noteLoadingTimer);
    noteLoadingTimer = null;
  }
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
  if (
    top + cardRect.height > window.innerHeight - margin &&
    linkRect.top - cardRect.height - 8 >= margin
  ) {
    top = linkRect.top - cardRect.height - 8;
  }
  const left = Math.max(
    margin,
    Math.min(linkRect.left, window.innerWidth - cardRect.width - margin),
  );
  dom.wikilinkPreview.style.left = `${left.toFixed(1)}px`;
  dom.wikilinkPreview.style.top = `${top.toFixed(1)}px`;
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

/* Session trail (one quiet line, only when 2+ items) */

function recordSessionTrail(id: number, title: string): void {
  const existingIdx = state.sessionTrail.findIndex((entry) => entry.id === id);
  if (existingIdx >= 0) {
    state.sessionTrail.splice(existingIdx, 1);
  }
  state.sessionTrail.push({ id, title, usedAt: Date.now() });
  renderSessionTrail();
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
  }
}

function renderSessionTrail(): void {
  if (state.sessionTrail.length < 2 || state.graphOpen) {
    dom.sessionTrail.hidden = true;
    dom.sessionTrailItems.replaceChildren();
    return;
  }

  dom.sessionTrail.hidden = false;
  dom.sessionTrailItems.replaceChildren();
  const now = Date.now();
  const openId = state.openMemory?.id ?? null;

  state.sessionTrail.forEach((entry, idx) => {
    if (idx > 0) {
      const arrow = document.createElement("span");
      arrow.className = "trail-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "\u2192";
      dom.sessionTrailItems.appendChild(arrow);
    }

    const stale = now - entry.usedAt > SESSION_WINDOW_MS;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = stale ? "trail-link is-stale" : "trail-link";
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
    dom.sessionTrailItems.appendChild(btn);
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
    dom.listCount.textContent = "...";
    return;
  }
  dom.memoryList.hidden = false;

  const items = currentListItems();
  dom.listHeading.textContent = state.mode === "search" ? "Results" : "Recent";
  dom.listCount.textContent = state.searching ? "..." : String(items.length);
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
        if (isDrawerOverlayViewport()) {
          setDrawerOpen(false);
        }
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
      if (isDrawerOverlayViewport()) {
        setDrawerOpen(false);
      }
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

/* Meta line with Geist Mono for numbers */

function appendNumberedText(target: HTMLElement, text: string): void {
  const re = /(\d+[mhd]?)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      target.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const span = document.createElement("span");
    span.className = "meta-num";
    span.textContent = match[0];
    target.appendChild(span);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    target.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function populateMetaElement(target: HTMLElement): void {
  target.replaceChildren();
  if (state.isNewDraft) {
    target.textContent = "New memory draft";
    target.title = "";
    return;
  }
  const m = state.openMemory;
  if (!m) {
    target.title = "";
    return;
  }

  const usesSpan = document.createElement("span");
  usesSpan.className = "meta-num";
  usesSpan.textContent = String(m.uses);
  target.appendChild(usesSpan);
  target.appendChild(
    document.createTextNode(` ${m.uses === 1 ? "use" : "uses"} \u00B7 Updated `),
  );
  appendNumberedText(target, formatRelativeTime(m.updated_at));
  if (m.source) {
    target.appendChild(document.createTextNode(` \u00B7 ${basename(m.source)}`));
  }
  target.title = m.source ?? "";
}

function renderEditorMeta(): void {
  populateMetaElement(dom.editorMeta);
  populateMetaElement(dom.editMeta);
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
  dom.btnGraphLabel.textContent = state.graphOpen ? "Exit graph view" : "Graph view";

  if (state.graphOpen) {
    hideWikilinkPreview();
    dom.editorScroll.hidden = true;
    dom.graphView.hidden = false;
    return;
  }

  dom.graphView.hidden = true;
  dom.editorScroll.hidden = false;

  const hasBootError = !dom.workspaceError.hidden;
  const hasNoteError = state.noteError !== null;
  const showSkeleton = state.initialLoading || state.noteLoading;

  dom.noteLoading.hidden = !showSkeleton || hasBootError;
  dom.noteError.hidden = !hasNoteError || showSkeleton || hasBootError;
  if (state.noteError) {
    dom.noteErrorMsg.textContent = state.noteError.message;
  }

  const open = isEditorOpen();
  const blockContent = hasBootError || hasNoteError || showSkeleton;
  dom.emptyState.hidden = open || blockContent;
  dom.editorView.hidden = !open || blockContent;

  if (blockContent || !open) {
    hideWikilinkPreview();
    if (!open) {
      clearUnsavedGuard();
      closeDeleteConfirm();
      closeLinkPicker();
      renderEmptyState();
    }
    return;
  }

  renderSessionTrail();

  const editing = state.editorMode === "edit";
  dom.readContent.hidden = editing;
  dom.editContent.hidden = !editing;
  dom.btnEdit.hidden = editing || state.isNewDraft;
  dom.btnDelete.hidden = editing || state.isNewDraft || !dom.deleteConfirm.hidden;
  dom.btnSave.hidden = !editing;
  dom.btnCancelEdit.hidden = !editing || state.isNewDraft;
  dom.btnDiscardDraft.hidden = !state.isNewDraft;

  const showAssociations = !state.isNewDraft && state.openMemory !== null;
  dom.comesToMind.hidden = !showAssociations;
  dom.connectionsSection.hidden = !showAssociations;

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
  if (state.openMemory && !state.isNewDraft && state.editorMode === "read") {
    dom.btnDelete.hidden = false;
  }
}

/* Connections (collapsed disclosure) */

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
      const linked = document.createElement("span");
      linked.className = "conn-badge";
      linked.textContent = "Linked";
      meta.appendChild(linked);
    }

    if (group.hebbEdge) {
      const learned = document.createElement("span");
      learned.className = "conn-badge conn-badge-learned mono-num";
      learned.textContent = `Learned ${formatWeight(group.hebbEdge.weight)} \u00B7 ${group.hebbEdge.count}x`;
      learned.title = "Learned from co-use (effective weight and count)";
      meta.appendChild(learned);
    }

    const unlinkBtn = document.createElement("button");
    unlinkBtn.type = "button";
    unlinkBtn.className = "icon-btn icon-btn-danger conn-unlink";
    unlinkBtn.setAttribute("aria-label", `Unlink ${group.otherTitle}`);
    unlinkBtn.title = "Not related (unlink)";
    unlinkBtn.appendChild(createIcon("x", 13));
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

/* Comes to mind chips (inline under the note body, 4-step tint, max 8 + Show more) */

function renderRecall(drawLearnedIds?: ReadonlySet<number>, allowEntryAnim = true): void {
  const openId = state.openMemory?.id ?? null;
  const isNewNote = openId !== lastRecallNoteId;
  if (isNewNote) {
    state.recallExpanded = false;
    lastRecallNoteId = openId;
  }

  const items = state.suggestions;
  dom.recallChips.replaceChildren();

  if (items.length === 0) {
    dom.recallEmpty.hidden = false;
    dom.recallEmpty.textContent =
      "Nothing comes to mind yet. Link notes or read related memories together to build pathways.";
    return;
  }

  dom.recallEmpty.hidden = true;
  const maxActivation = items.reduce((acc, s) => Math.max(acc, s.activation), 0);
  const canDismiss = state.openMemory !== null;
  const { visible, hiddenCount, hasMore } = truncateChips(items, {
    expanded: state.recallExpanded,
  });

  const renderedChips: Array<{ id: number; el: HTMLDivElement; index: number }> = [];

  visible.forEach((s, index) => {
    const norm = normalizeActivation(s.activation, maxActivation);
    const tintStep = activationToTintStep(norm);
    const primaryReason = pickPrimaryChipReason(s.reasons);

    const chip = document.createElement("div");
    chip.className = canDismiss ? "recall-chip has-dismiss" : "recall-chip";
    chip.setAttribute("role", "listitem");
    chip.dataset.id = String(s.id);
    chip.dataset.tint = String(tintStep);

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "recall-chip-open";
    const fullReasons = s.reasons.map(formatReason).join(" \u00B7 ");
    openBtn.title = fullReasons ? `${s.title} (${fullReasons})` : s.title;

    const titleSpan = document.createElement("span");
    titleSpan.className = "recall-chip-title";
    titleSpan.textContent = s.title;
    openBtn.appendChild(titleSpan);

    if (primaryReason) {
      const dot = document.createElement("span");
      dot.className = "recall-chip-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.textContent = "\u00B7";
      openBtn.appendChild(dot);

      const reasonSpan = document.createElement("span");
      reasonSpan.className = "recall-chip-reason";
      reasonSpan.textContent = primaryReason;
      openBtn.appendChild(reasonSpan);
    }

    openBtn.addEventListener("click", () => {
      guardUnsaved(() => void openMemoryById(s.id));
    });
    chip.appendChild(openBtn);

    if (canDismiss) {
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "recall-chip-dismiss";
      dismissBtn.setAttribute("aria-label", `Not related: ${s.title}`);
      dismissBtn.title = "Not related";
      dismissBtn.appendChild(createIcon("x", 12));
      dismissBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void handleUnlink(s.id, s.title);
      });
      chip.appendChild(dismissBtn);
    }

    dom.recallChips.appendChild(chip);
    renderedChips.push({ id: s.id, el: chip, index });
  });

  if (hasMore) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "recall-show-more";
    moreBtn.textContent = `Show ${hiddenCount} more`;
    moreBtn.addEventListener("click", () => {
      state.recallExpanded = true;
      renderRecall(undefined, false);
    });
    dom.recallChips.appendChild(moreBtn);
  }

  // Authored motion moment: staggered chip slide-up on note open, and single accent ring pulse on learned event.
  if (motionOK()) {
    if (allowEntryAnim && isNewNote) {
      for (const { el, index } of renderedChips) {
        safeAnimate(
          el,
          [
            { opacity: 0, transform: "translateY(6px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          {
            duration: 240,
            delay: index * 30,
            easing: CHIP_ENTRY_EASE,
            fill: "backwards",
          },
        );
      }
    }

    if (drawLearnedIds && drawLearnedIds.size > 0) {
      const ringColor =
        getComputedStyle(document.documentElement).getPropertyValue("--focus-ring").trim() ||
        "#E8553D";
      for (const { id, el } of renderedChips) {
        if (!drawLearnedIds.has(id)) continue;
        safeAnimate(
          el,
          [
            { boxShadow: `0 0 0 0px ${ringColor}` },
            { boxShadow: `0 0 0 3px ${ringColor}`, offset: 0.35 },
            { boxShadow: "0 0 0 0px transparent" },
          ],
          {
            duration: 600,
            easing: CHIP_ENTRY_EASE,
          },
        );
      }
    }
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
    dom.listCount.textContent = "...";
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
    if (state.graphOpen && galaxy) {
      scheduleGraphDraw();
    }
    return;
  }

  state.suggestions = [];
  renderRecall(undefined, false);
  onRendered?.();
  if (state.graphOpen && galaxy) {
    scheduleGraphDraw();
  }
}

async function openMemoryById(id: number): Promise<void> {
  const seq = ++openSeq;
  cancelDwellTimer();
  clearNoteLoadingTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();
  state.noteError = null;

  noteLoadingTimer = window.setTimeout(() => {
    noteLoadingTimer = null;
    if (seq === openSeq) {
      state.noteLoading = true;
      renderEditorShell();
    }
  }, NOTE_LOADING_DELAY_MS);

  try {
    const mem = await api.getMemory(id);
    clearNoteLoadingTimer();
    if (seq !== openSeq) return;
    state.noteLoading = false;

    if (!mem) {
      state.noteError = {
        id,
        message: "That note could not be found.",
      };
      renderEditorShell();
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

    if (switchingNote) {
      dom.connectionsSection.open = false;
    }

    const listMatchIdx = currentListItems().findIndex((item) => item.id === mem.id);
    if (listMatchIdx >= 0) {
      state.activeListIndex = listMatchIdx;
    }
    renderList();
    renderEditorShell();
    if (switchingNote) {
      dom.editorScroll.scrollTop = 0;
    }

    scheduleDwellUse(mem.id);
    await Promise.all([refreshNeighbors(), refreshRecall()]);
  } catch (err) {
    clearNoteLoadingTimer();
    if (seq !== openSeq) return;
    state.noteLoading = false;
    state.noteError = {
      id,
      message: `Could not load this note: ${errorMessage(err)}`,
    };
    renderEditorShell();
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
  clearNoteLoadingTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();

  state.noteLoading = false;
  state.noteError = null;
  state.graphOpen = false;
  state.openMemory = null;
  state.isNewDraft = true;
  state.editorMode = "edit";
  state.markedUsedForOpen = false;
  state.savedTitle = "";
  state.savedBody = "";
  state.neighbors = [];
  state.neighborsForId = null;
  state.suggestions = [];
  lastRecallNoteId = null;
  dom.editorTitle.value = initialTitle;
  dom.editorBody.value = "";
  syncBodyGrow();
  renderEditorShell();
  renderList();
  if (initialTitle.trim().length > 0) {
    dom.editorBody.focus();
  } else {
    dom.editorTitle.focus();
  }
}

function closeEditor(): void {
  cancelDwellTimer();
  clearNoteLoadingTimer();
  hideWikilinkPreview();
  closeDeleteConfirm();
  closeLinkPicker();
  clearUnsavedGuard();

  state.noteLoading = false;
  state.noteError = null;
  state.openMemory = null;
  state.isNewDraft = false;
  state.editorMode = "read";
  state.markedUsedForOpen = false;
  state.savedTitle = "";
  state.savedBody = "";
  state.neighbors = [];
  state.neighborsForId = null;
  state.suggestions = [];
  lastRecallNoteId = null;
  renderEditorShell();
  renderList();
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

    if (wasNewDraft) {
      dom.connectionsSection.open = false;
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
    if (!state.openMemory && !state.isNewDraft && state.recent.length > 0) {
      await openMemoryById(state.recent[0].id);
    }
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
    dom.paletteInput.setAttribute(
      "aria-activedescendant",
      `palette-opt-${state.paletteActiveIndex}`,
    );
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
      void openConnectModal(trigger ?? dom.btnMenu);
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

function openCommandPalette(trigger?: HTMLElement | null): void {
  if (!dom.connectModal.hidden) return;
  closeMenu(false);
  hideWikilinkPreview();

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
  dom.commandPalette.hidden = true;

  if (restoreFocus && trigger && trigger.isConnected) {
    trigger.focus();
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

/* Graph view: a dark note galaxy on one canvas. It moves constantly (operator, 2026-12-17):
   the galaxy turns slowly, far stars twinkle and the hub glow breathes. To spare the battery
   the loop runs at most 30 frames a second, pauses its turn while a star is hovered or
   focused, stops while the view or window is hidden, and stays still under reduced motion. */

const GRAPH_DEFAULT_CAMERA: Camera = { yaw: 0.55, pitch: 0.42, distance: 560, zoom: 1 };
const GRAPH_MIN_ZOOM = 0.4;
const GRAPH_MAX_ZOOM = 4;
const GRAPH_MIN_PITCH = 0.08;
const GRAPH_MAX_PITCH = 1.25;
const GRAPH_DRAG_THRESHOLD_PX = 4;
const GRAPH_PICK_REACH_PX = 12;
const GRAPH_EASE_MS = 420;
const GRAPH_MAX_LABELS = 16;
const GRAPH_DUST_PER_RING = 1400;
const GRAPH_GLOBE_RADIUS = 34;
const GRAPH_FRAME_MS = 1000 / 30;
/** About one full turn every three minutes. */
const GRAPH_SPIN_RAD_PER_S = 0.035;
const GRAPH_TWINKLES = 70;
const G_INK = "237, 231, 218";
const G_GOLD = "226, 197, 143";
const G_CORAL = "#FF7A5C";

interface GraphDust {
  pos: Vec3;
  alpha: number;
  size: number;
}

interface Twinkle {
  /** Position as a fraction of the view, so resizing keeps the pattern. */
  fx: number;
  fy: number;
  phase: number;
  speed: number;
  size: number;
}

interface GalaxyScene {
  layout: GalaxyLayout;
  dust: GraphDust[];
  ringPaths: Vec3[][];
  globe: Vec3[][];
  adjacency: Map<number, Set<number>>;
  maxUses: number;
}

interface GraphDrag {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  orbiting: boolean;
}

let galaxy: GalaxyScene | null = null;
let graphCamera: Camera = { ...GRAPH_DEFAULT_CAMERA };
let graphViewport: Viewport = { width: 0, height: 0 };
let graphBackground: HTMLCanvasElement | null = null;
let graphPickTargets: PickTarget[] = [];
let graphDrawPending = false;
let graphLastFrame = 0;
let graphCssSize: Viewport | null = null;
let graphTitleBox: Box | null = null;
let graphPointer: { x: number; y: number } | null = null;
const graphLabelPool: HTMLSpanElement[] = [];
let graphCardKey = "";
let graphCardSize = { w: 0, h: 0 };
const graphTwinkles: Twinkle[] = (() => {
  const rand = seededRandom(77);
  return Array.from({ length: GRAPH_TWINKLES }, () => ({
    fx: rand(),
    fy: rand(),
    phase: rand() * Math.PI * 2,
    speed: 0.6 + 1.6 * rand(),
    size: rand() < 0.2 ? 1.8 : 1.2,
  }));
})();
let graphEase: { from: Camera; to: Camera; start: number } | null = null;
let graphDrag: GraphDrag | null = null;
let hoveredStarId: number | null = null;
let focusedStarId: number | null = null;
let searchHubId: number | null = null;
let graphMatches: number[] = [];

function circlePath(radius: number, toWorld: (local: Vec3) => Vec3, steps: number): Vec3[] {
  const path: Vec3[] = [];
  for (let k = 0; k <= steps; k += 1) {
    const a = (k / steps) * Math.PI * 2;
    path.push(toWorld({ x: radius * Math.cos(a), y: 0, z: radius * Math.sin(a) }));
  }
  return path;
}

function buildGlobe(radius: number): Vec3[][] {
  const paths: Vec3[][] = [];
  for (const lat of [-60, -30, 0, 30, 60]) {
    const phi = (lat * Math.PI) / 180;
    const y = radius * Math.sin(phi);
    paths.push(circlePath(radius * Math.cos(phi), (p) => ({ x: p.x, y, z: p.z }), 48));
  }
  for (let m = 0; m < 6; m += 1) {
    const theta = (m / 6) * Math.PI;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    // A meridian is a circle in a vertical plane turned by theta about the y axis.
    paths.push(circlePath(radius, (p) => ({ x: p.x * cos, y: p.z, z: p.x * sin }), 48));
  }
  return paths;
}

function buildGalaxyScene(data: GraphData): GalaxyScene {
  const layout = layoutGalaxy(data.nodes, data.edges);
  const adjacency = new Map<number, Set<number>>();
  const link = (u: number, v: number) => {
    let set = adjacency.get(u);
    if (!set) {
      set = new Set<number>();
      adjacency.set(u, set);
    }
    set.add(v);
  };
  for (const e of data.edges) {
    if (e.a === e.b) continue;
    link(e.a, e.b);
    link(e.b, e.a);
  }

  const dust: GraphDust[] = [];
  const ringPaths: Vec3[][] = [];
  layout.rings.forEach((ring, i) => {
    ringPaths.push(circlePath(ring.radius, (p) => placeOnRing(ring, p), 160));
    const rand = seededRandom(9001 + i);
    for (let k = 0; k < GRAPH_DUST_PER_RING; k += 1) {
      const a = rand() * Math.PI * 2;
      // The sum of two randoms bunches the dust toward the ring line.
      const r = ring.radius * (1 + (rand() + rand() - 1) * 0.12);
      const lift = ring.radius * 0.03 * (rand() + rand() - 1);
      dust.push({
        pos: placeOnRing(ring, { x: r * Math.cos(a), y: lift, z: r * Math.sin(a) }),
        alpha: 0.15 + 0.55 * rand(),
        size: rand() < 0.08 ? 1.6 : 1,
      });
    }
  });

  const maxUses = layout.stars.reduce((m, s) => Math.max(m, s.uses), 0);
  return { layout, dust, ringPaths, globe: buildGlobe(GRAPH_GLOBE_RADIUS), adjacency, maxUses };
}

/** Grey nebula and far stars, painted once per canvas size. */
function paintGraphBackground(width: number, height: number): HTMLCanvasElement {
  const bg = document.createElement("canvas");
  bg.width = width;
  bg.height = height;
  const ctx = bg.getContext("2d");
  if (!ctx) return bg;
  ctx.fillStyle = "#08080A";
  ctx.fillRect(0, 0, width, height);
  const rand = seededRandom(424242);
  for (let i = 0; i < 16; i += 1) {
    const x = width * (0.15 + 0.7 * rand());
    const y = height * (0.12 + 0.5 * rand());
    const r = Math.max(width, height) * (0.08 + 0.18 * rand());
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const tone = Math.round(120 + 40 * rand());
    g.addColorStop(0, `rgba(${tone}, ${tone}, ${tone - 4}, ${0.05 + 0.05 * rand()})`);
    g.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  }
  const stars = Math.round((width * height) / 5000);
  for (let i = 0; i < stars; i += 1) {
    ctx.globalAlpha = 0.15 + 0.55 * rand();
    ctx.fillStyle = "#EDE7DA";
    const s = rand() < 0.1 ? 1.5 : 0.8;
    ctx.fillRect(width * rand(), height * rand(), s, s);
  }
  ctx.globalAlpha = 1;
  return bg;
}

/** Matches the canvas backing store to its CSS size; false while the view has no size. */
function syncGraphCanvasSize(): boolean {
  if (!graphCssSize || graphCssSize.width < 2) {
    const r = dom.graphCanvas.getBoundingClientRect();
    graphCssSize = { width: r.width, height: r.height };
  }
  const rect = graphCssSize;
  if (rect.width < 2 || rect.height < 2) return false;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (dom.graphCanvas.width !== w || dom.graphCanvas.height !== h || !graphBackground) {
    dom.graphCanvas.width = w;
    dom.graphCanvas.height = h;
    graphBackground = paintGraphBackground(w, h);
  }
  graphViewport = { width: rect.width, height: rect.height };
  return true;
}

function scheduleGraphDraw(): void {
  if (graphDrawPending) return;
  graphDrawPending = true;
  requestAnimationFrame(drawGraphFrame);
}

function graphAnimates(): boolean {
  return state.graphOpen && !dom.graphView.hidden && !document.hidden && motionOK();
}

function drawGraphFrame(now: number): void {
  graphDrawPending = false;
  if (!state.graphOpen || dom.graphView.hidden || document.hidden) return;
  const animate = graphAnimates();
  const busy = graphEase !== null || (graphDrag?.orbiting ?? false);
  if (animate && !busy && now - graphLastFrame < GRAPH_FRAME_MS) {
    scheduleGraphDraw();
    return;
  }
  // Cap the step so a tab coming back from the background does not jump.
  const dt = graphLastFrame > 0 ? Math.min(100, now - graphLastFrame) : 0;
  graphLastFrame = now;
  if (animate && !busy && hoveredStarId === null && focusedStarId === null) {
    graphCamera = { ...graphCamera, yaw: graphCamera.yaw + (GRAPH_SPIN_RAD_PER_S * dt) / 1000 };
  }
  if (graphEase) {
    const t = Math.min(1, Math.max(0, (now - graphEase.start) / GRAPH_EASE_MS));
    const k = 1 - Math.pow(1 - t, 3);
    const { from, to } = graphEase;
    graphCamera = {
      yaw: from.yaw + (to.yaw - from.yaw) * k,
      pitch: from.pitch + (to.pitch - from.pitch) * k,
      distance: from.distance + (to.distance - from.distance) * k,
      zoom: from.zoom + (to.zoom - from.zoom) * k,
    };
    if (t < 1) {
      scheduleGraphDraw();
    } else {
      graphEase = null;
    }
  }
  drawGalaxy(now);
  // Stars slide under a still pointer, so hover is re-checked on every frame.
  if (graphPointer && !graphDrag) {
    setHoveredStar(pickStar(graphPickTargets, graphPointer.x, graphPointer.y, GRAPH_PICK_REACH_PX));
  }
  if (animate) scheduleGraphDraw();
}

function setHoveredStar(id: number | null): void {
  if (id === hoveredStarId) return;
  hoveredStarId = id;
  dom.graphCanvas.classList.toggle("is-over-star", id !== null);
  scheduleGraphDraw();
}

/** A short eased camera move that then stops; instant under reduced motion. */
function moveGraphCamera(to: Camera): void {
  if (!motionOK()) {
    graphEase = null;
    graphCamera = to;
  } else {
    graphEase = { from: { ...graphCamera }, to, start: performance.now() };
  }
  scheduleGraphDraw();
}

function strokeProjectedPath(ctx: CanvasRenderingContext2D, path: Vec3[]): void {
  ctx.beginPath();
  let pen = false;
  for (const point of path) {
    const p = project(point, graphCamera, graphViewport);
    if (!p) {
      pen = false;
      continue;
    }
    if (pen) {
      ctx.lineTo(p.x, p.y);
    } else {
      ctx.moveTo(p.x, p.y);
      pen = true;
    }
  }
  ctx.stroke();
}

function activeHubId(): number | null {
  if (!galaxy) return null;
  for (const id of [hoveredStarId, focusedStarId, searchHubId, activeGraphFocusId()]) {
    if (id !== null && galaxy.layout.byId.has(id)) return id;
  }
  return defaultHubId(galaxy.layout);
}

function drawGalaxy(now: number): void {
  const ctx = dom.graphCanvas.getContext("2d");
  if (!ctx || !syncGraphCanvasSize() || !graphBackground) return;
  const dpr = dom.graphCanvas.width / graphViewport.width;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(graphBackground, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const t = now / 1000;
  ctx.fillStyle = "#EDE7DA";
  for (const tw of graphTwinkles) {
    ctx.globalAlpha = 0.15 + 0.6 * (0.5 + 0.5 * Math.sin(t * tw.speed + tw.phase));
    ctx.fillRect(tw.fx * graphViewport.width, tw.fy * graphViewport.height, tw.size, tw.size);
  }
  ctx.globalAlpha = 1;

  const scene = galaxy;
  if (!scene) {
    graphPickTargets = [];
    placeGraphOverlays(new Map(), null);
    return;
  }

  ctx.lineWidth = 0.6;
  ctx.strokeStyle = `rgba(${G_INK}, 0.12)`;
  for (const path of scene.ringPaths) strokeProjectedPath(ctx, path);
  ctx.strokeStyle = `rgba(${G_INK}, 0.28)`;
  for (const path of scene.globe) strokeProjectedPath(ctx, path);

  ctx.fillStyle = `rgb(${G_GOLD})`;
  for (const d of scene.dust) {
    const p = project(d.pos, graphCamera, graphViewport);
    if (!p) continue;
    ctx.globalAlpha = d.alpha;
    ctx.fillRect(p.x, p.y, d.size, d.size);
  }
  ctx.globalAlpha = 1;

  const projected = new Map<number, Projected>();
  for (const star of scene.layout.stars) {
    const p = project(star.pos, graphCamera, graphViewport);
    if (p) projected.set(star.id, p);
  }

  const hub = activeHubId();
  const neighbours = hub !== null ? (scene.adjacency.get(hub) ?? new Set<number>()) : new Set<number>();
  const hubPoint = hub !== null ? projected.get(hub) : undefined;

  // Every link is a faint line; the hub's links become rays.
  ctx.lineWidth = 0.5;
  ctx.strokeStyle = `rgba(${G_INK}, 0.06)`;
  ctx.beginPath();
  for (const [id, set] of scene.adjacency) {
    const a = projected.get(id);
    if (!a || id === hub) continue;
    for (const other of set) {
      if (other < id || other === hub) continue;
      const b = projected.get(other);
      if (!b) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
  ctx.stroke();

  if (hubPoint) {
    const glowR = 34 * (1 + 0.12 * Math.sin(t * 1.4));
    const glow = ctx.createRadialGradient(hubPoint.x, hubPoint.y, 0, hubPoint.x, hubPoint.y, glowR);
    glow.addColorStop(0, "rgba(255, 244, 222, 0.35)");
    glow.addColorStop(1, "rgba(255, 244, 222, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(hubPoint.x - glowR, hubPoint.y - glowR, glowR * 2, glowR * 2);
    ctx.lineWidth = 0.9;
    for (const other of neighbours) {
      const b = projected.get(other);
      if (!b) continue;
      const ray = ctx.createLinearGradient(hubPoint.x, hubPoint.y, b.x, b.y);
      ray.addColorStop(0, "rgba(255, 248, 234, 0.9)");
      ray.addColorStop(1, `rgba(${G_GOLD}, 0.3)`);
      ctx.strokeStyle = ray;
      ctx.beginPath();
      ctx.moveTo(hubPoint.x, hubPoint.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  const openId = state.openMemory?.id ?? null;
  const suggested = new Set(state.suggestions.map((s) => s.id));
  const matchSet = new Set(graphMatches);
  const searching = dom.graphSearch.value.trim().length > 0;
  const refScale = (Math.min(graphViewport.width, graphViewport.height) * graphCamera.zoom) / graphCamera.distance;
  const order = scene.layout.stars
    .filter((s) => projected.has(s.id))
    .sort((a, b) => (projected.get(b.id)?.depth ?? 0) - (projected.get(a.id)?.depth ?? 0));

  const targets: PickTarget[] = [];
  for (const star of order) {
    const p = projected.get(star.id);
    if (!p) continue;
    const weight = scene.maxUses > 0 ? Math.sqrt(star.uses / scene.maxUses) : 0;
    const depthScale = Math.min(1.8, Math.max(0.6, p.scale / refScale));
    const isHub = star.id === hub;
    const r = (1.3 + 2.4 * weight) * depthScale + (isHub ? 1.2 : 0);
    let alpha = Math.min(1, 0.45 + 0.4 * depthScale);
    if (searching && !matchSet.has(star.id)) alpha *= 0.3;
    if (neighbours.has(star.id) || isHub) alpha = 1;

    ctx.globalAlpha = alpha;
    ctx.fillStyle = star.id === openId ? G_CORAL : isHub ? "#FFFFFF" : `rgb(${G_INK})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (suggested.has(star.id) || (searching && matchSet.has(star.id))) {
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = `rgba(${G_INK}, 0.35)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (star.id === focusedStarId) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = G_CORAL;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    targets.push({ id: star.id, x: p.x, y: p.y, depth: p.depth, r: r + 2 });
  }
  graphPickTargets = targets;
  placeGraphOverlays(projected, hub);
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Where the card goes: beside the hub, else below or above it, never over the title. */
function placeGraphCard(hub: Projected, w: number, h: number, avoid: Box): Box {
  const view = graphViewport;
  const options: Box[] = [
    { x: hub.x + 14, y: hub.y - h / 2, w, h },
    { x: hub.x - 14 - w, y: hub.y - h / 2, w, h },
    { x: hub.x - w / 2, y: hub.y + 16, w, h },
    { x: hub.x - w / 2, y: hub.y - 16 - h, w, h },
  ];
  const inView = (b: Box) =>
    b.x >= 12 && b.y >= 12 && b.x + b.w <= view.width - 12 && b.y + b.h <= view.height - 12;
  return options.find((b) => inView(b) && !boxesOverlap(b, avoid)) ?? options.find(inView) ?? options[0];
}

/** Neighbour labels and the hover card are DOM, so they use the app's fonts and stay crisp. */
function placeGraphOverlays(projected: Map<number, Projected>, hub: number | null): void {
  const scene = galaxy;
  if (!graphTitleBox) {
    const stage = dom.graphCanvas.getBoundingClientRect();
    const r = dom.graphTitle.getBoundingClientRect();
    graphTitleBox = { x: r.left - stage.left, y: r.top - stage.top, w: r.width, h: r.height };
  }
  const titleBox = graphTitleBox;
  const hubStar = scene && hub !== null ? scene.layout.byId.get(hub) : undefined;
  const hubPoint = hub !== null ? projected.get(hub) : undefined;

  let cardBox: Box | null = null;
  if (hubStar && hubPoint) {
    const usesWord = hubStar.uses === 1 ? "use" : "uses";
    const linksWord = hubStar.degree === 1 ? "link" : "links";
    const meta = `${hubStar.uses} ${usesWord} · ${hubStar.degree} ${linksWord}`;
    dom.graphCard.hidden = false;
    // Measure the card only when its text changes, not on every frame.
    if (graphCardKey !== hubStar.title + meta) {
      graphCardKey = hubStar.title + meta;
      dom.graphCardTitle.textContent = hubStar.title;
      dom.graphCardMeta.textContent = meta;
      graphCardSize = { w: dom.graphCard.offsetWidth, h: dom.graphCard.offsetHeight };
    }
    cardBox = placeGraphCard(hubPoint, graphCardSize.w, graphCardSize.h, titleBox);
    dom.graphCard.style.transform = `translate(${cardBox.x.toFixed(1)}px, ${cardBox.y.toFixed(1)}px)`;
  } else {
    dom.graphCard.hidden = true;
  }

  let used = 0;
  const taken: Box[] = cardBox ? [titleBox, cardBox] : [titleBox];
  if (scene && hub !== null) {
    const searching = dom.graphSearch.value.trim().length > 0;
    const ids = searching ? graphMatches : [...(scene.adjacency.get(hub) ?? [])];
    const picked = ids
      .map((id) => scene.layout.byId.get(id))
      .filter((s): s is Star => s !== undefined && s.id !== hub && projected.has(s.id))
      .sort((a, b) => b.uses - a.uses || a.id - b.id)
      .slice(0, GRAPH_MAX_LABELS);
    for (const star of picked) {
      const p = projected.get(star.id);
      if (!p) continue;
      const text = truncateGraphLabel(star.title);
      // Geist Mono at 11 px is about 6.6 px per character; a label that would collide is dropped.
      const box: Box = { x: p.x + 8, y: p.y - 7, w: Math.min(220, text.length * 6.6), h: 14 };
      if (taken.some((b) => boxesOverlap(b, box))) continue;
      taken.push(box);
      // Reuse label elements across frames; only changed text and positions are written.
      let label = graphLabelPool[used];
      if (!label) {
        label = document.createElement("span");
        graphLabelPool.push(label);
        dom.graphLabels.appendChild(label);
      }
      used += 1;
      const cls = searching ? "graph-label is-match" : "graph-label";
      if (label.className !== cls) label.className = cls;
      if (label.textContent !== text) label.textContent = text;
      label.style.transform = `translate(${box.x.toFixed(1)}px, ${box.y.toFixed(1)}px)`;
      label.hidden = false;
    }
  }
  for (let i = used; i < graphLabelPool.length; i += 1) graphLabelPool[i].hidden = true;
}

function fitGraphCamera(): Camera {
  const base: Camera = { ...GRAPH_DEFAULT_CAMERA, yaw: graphCamera.yaw, zoom: 1 };
  const scene = galaxy;
  if (!scene || scene.ringPaths.length === 0 || !syncGraphCanvasSize()) return base;
  const outer = scene.ringPaths[scene.ringPaths.length - 1];
  const cx = graphViewport.width / 2;
  const cy = graphViewport.height / 2;
  let maxDx = 1;
  let maxDy = 1;
  for (const point of outer) {
    const p = project(point, base, graphViewport);
    if (!p) continue;
    // Stars and dust reach about 12 % past the ring line.
    maxDx = Math.max(maxDx, Math.abs(p.x - cx) * 1.12);
    maxDy = Math.max(maxDy, Math.abs(p.y - cy) * 1.12);
  }
  const zoom = Math.min((cx - 24) / maxDx, (cy - 72) / maxDy);
  return { ...base, zoom: Math.min(GRAPH_MAX_ZOOM, Math.max(GRAPH_MIN_ZOOM, zoom)) };
}

function fitGraphToView(animate: boolean): void {
  const target = fitGraphCamera();
  if (animate) {
    moveGraphCamera(target);
  } else {
    graphEase = null;
    graphCamera = target;
    scheduleGraphDraw();
  }
}

function zoomGraph(factor: number, animate: boolean): void {
  const zoom = Math.min(GRAPH_MAX_ZOOM, Math.max(GRAPH_MIN_ZOOM, graphCamera.zoom * factor));
  if (animate) {
    moveGraphCamera({ ...graphCamera, zoom });
  } else {
    graphEase = null;
    graphCamera = { ...graphCamera, zoom };
    scheduleGraphDraw();
  }
}

/** Turns the camera so a star faces the viewer on the near side of its ring. */
function turnGraphToStar(id: number): void {
  const star = galaxy?.layout.byId.get(id);
  if (!star) return;
  let yaw = Math.atan2(-star.pos.x, -star.pos.z);
  while (yaw - graphCamera.yaw > Math.PI) yaw -= Math.PI * 2;
  while (yaw - graphCamera.yaw < -Math.PI) yaw += Math.PI * 2;
  moveGraphCamera({ ...graphCamera, yaw });
}

function activeGraphFocusId(): number | null {
  if (state.graphScope !== "around") return null;
  return state.graphFocusId ?? state.openMemory?.id ?? null;
}

function updateGraphScopeButtons(): void {
  const hasFocusTarget = (state.graphFocusId ?? state.openMemory?.id ?? null) !== null;
  dom.btnGraphAround.disabled = !hasFocusTarget;
  dom.btnGraphAround.setAttribute("aria-pressed", String(state.graphScope === "around"));
  dom.btnGraphMostUsed.setAttribute("aria-pressed", String(state.graphScope === "most_used"));
}

function recentreGraph(id: number): void {
  state.graphFocusId = id;
  state.graphScope = "around";
  updateGraphScopeButtons();
  void refreshGraph(false);
}

function updateGraphMatches(): void {
  const query = dom.graphSearch.value.trim().toLowerCase();
  const stars = galaxy?.layout.stars ?? [];
  graphMatches = query
    ? stars
        .filter((s) => s.title.toLowerCase().includes(query))
        .sort((a, b) => b.uses - a.uses || a.id - b.id)
        .map((s) => s.id)
    : [];
}

function renderGraphNodeList(scene: GalaxyScene): void {
  const items = [...scene.layout.stars]
    .sort((a, b) => b.uses - a.uses || a.title.localeCompare(b.title))
    .map((star) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.id = String(star.id);
      const usesWord = star.uses === 1 ? "use" : "uses";
      const linksWord = star.degree === 1 ? "link" : "links";
      btn.setAttribute("aria-label", `${star.title}, ${star.uses} ${usesWord}, ${star.degree} ${linksWord}`);
      btn.textContent = star.title;
      li.appendChild(btn);
      return li;
    });
  dom.graphNodes.replaceChildren(...items);
}

/** Rebuilds the scene from state.graphData; the canvas redraws on the next frame. */
function renderGraph(): void {
  updateGraphScopeButtons();
  hoveredStarId = null;
  focusedStarId = null;
  searchHubId = null;
  const data = state.graphData;

  if (!data || data.nodes.length === 0) {
    galaxy = null;
    graphMatches = [];
    dom.graphNodes.replaceChildren();
    dom.graphHint.hidden = true;
    dom.graphTitle.hidden = true;
    graphTitleBox = null;
    dom.graphEmpty.hidden = false;
    dom.graphMeta.textContent = "0 nodes";
    dom.graphCounts.textContent = "0 notes";
    scheduleGraphDraw();
    return;
  }

  dom.graphHint.hidden = false;
  dom.graphTitle.hidden = false;
  graphTitleBox = null;
  dom.graphEmpty.hidden = true;
  galaxy = buildGalaxyScene(data);
  updateGraphMatches();
  renderGraphNodeList(galaxy);

  const focusId = activeGraphFocusId();
  const focusStar = focusId !== null ? galaxy.layout.byId.get(focusId) : undefined;
  const count = data.nodes.length;
  const nodeWord = count === 1 ? "node" : "nodes";
  const edgeWord = data.edges.length === 1 ? "edge" : "edges";
  dom.graphMeta.textContent = focusStar
    ? `Around "${truncateGraphLabel(focusStar.title, 24)}" · ${count} ${nodeWord} · ${data.edges.length} ${edgeWord}`
    : `${count} ${nodeWord} · ${data.edges.length} ${edgeWord}`;

  let links = 0;
  for (const set of galaxy.adjacency.values()) links += set.size;
  links /= 2;
  dom.graphCounts.textContent = `${count} ${count === 1 ? "note" : "notes"} · ${links} ${links === 1 ? "link" : "links"}`;
  scheduleGraphDraw();
}

async function refreshGraph(keepCamera: boolean): Promise<void> {
  const seq = ++graphSeq;
  let focus = activeGraphFocusId();
  if (state.graphScope === "around" && focus === null) {
    state.graphScope = "most_used";
    focus = null;
  }

  try {
    const hadNodes = (galaxy?.layout.stars.length ?? 0) > 0;
    let data = await api.graph(focus, GRAPH_LIMIT);
    if (seq !== graphSeq || !state.graphOpen) return;

    if (focus !== null && data.nodes.length === 0) {
      state.graphFocusId = null;
      state.graphScope = "most_used";
      focus = null;
      data = await api.graph(null, GRAPH_LIMIT);
      if (seq !== graphSeq || !state.graphOpen) return;
    }

    state.graphData = data;
    renderGraph();

    if (!keepCamera || !hadNodes) {
      fitGraphToView(false);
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
  dom.graphSearch.value = "";
  renderEditorShell();
  updateGraphScopeButtons();
  void refreshGraph(false);
}

function exitGraphMode(): void {
  state.graphOpen = false;
  graphDrag = null;
  graphEase = null;
  dom.graphCanvas.classList.remove("is-orbiting", "is-over-star");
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

/* Connect AI modal */

function renderConnectModal(config: McpConfig): void {
  dom.modalMissingExe.hidden = config.exe !== null;
  dom.modalDbPath.textContent = config.db;
  dom.snippetClaudeDesktop.textContent = config.claude_desktop;
  dom.snippetClaudeCode.textContent = config.claude_code;
  dom.snippetCursor.textContent = config.cursor;
}

async function openConnectModal(trigger: HTMLElement): Promise<void> {
  closeMenu(false);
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
  } catch {
    // Error is already surfaced in the drawer list-error banner with Retry.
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
    if (isDrawerOverlayViewport()) {
      setDrawerOpen(false);
    }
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

  if (mod && (e.key === "\\" || e.code === "Backslash")) {
    e.preventDefault();
    closeMenu(false);
    const next = !state.drawerOpen;
    setDrawerOpen(next, next);
    return;
  }

  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openCommandPalette();
    return;
  }
  if (mod && e.key.toLowerCase() === "n") {
    e.preventDefault();
    closeMenu(false);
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

  if (state.graphOpen && !mod && !e.altKey && !isTextInputElement(document.activeElement)) {
    if (e.key === "/") {
      e.preventDefault();
      dom.graphSearch.focus();
      dom.graphSearch.select();
      return;
    }
    if (e.key.toLowerCase() === "f") {
      e.preventDefault();
      fitGraphToView(true);
      return;
    }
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
    if (state.menuOpen) {
      e.preventDefault();
      closeMenu(true);
      return;
    }
    if (!dom.wikilinkPreview.hidden || previewTimer !== null) {
      e.preventDefault();
      hideWikilinkPreview();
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
    if (state.drawerOpen && isDrawerOverlayViewport()) {
      e.preventDefault();
      setDrawerOpen(false);
      dom.btnToggleDrawer.focus();
      return;
    }
    if (state.graphOpen) {
      e.preventDefault();
      exitGraphMode();
      return;
    }
    if (isEditing()) {
      e.preventDefault();
      if (state.isNewDraft) {
        guardUnsaved(() => closeEditor());
      } else {
        guardUnsaved(() => exitEditMode());
      }
      return;
    }
    if (state.drawerOpen) {
      e.preventDefault();
      dom.searchInput.focus();
      dom.searchInput.select();
    }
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

function wireMenuEvents(): void {
  dom.btnMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.menuOpen) {
      closeMenu(false);
    } else {
      openMenu(false);
    }
  });

  dom.btnMenu.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      if (!state.menuOpen) {
        e.preventDefault();
        openMenu(true);
      }
    }
  });

  dom.topbarMenu.addEventListener("keydown", (e) => {
    const items = getEnabledMenuItems();
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(idx + 1 + items.length) % items.length].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1].focus();
    } else if (e.key === "Tab") {
      closeMenu(false);
    }
  });

  document.addEventListener("click", (e) => {
    if (!state.menuOpen) return;
    const target = e.target as Node | null;
    if (target && !dom.topbarMenu.contains(target) && !dom.btnMenu.contains(target)) {
      closeMenu(false);
    }
  });
}

function wireGraphEvents(): void {
  dom.btnGraph.addEventListener("click", () => {
    closeMenu(false);
    toggleGraphMode();
  });

  dom.btnCloseGraph.addEventListener("click", exitGraphMode);

  dom.btnGraphAround.addEventListener("click", () => {
    const target = state.graphFocusId ?? state.openMemory?.id ?? null;
    if (target === null) return;
    recentreGraph(target);
  });

  dom.btnGraphMostUsed.addEventListener("click", () => {
    state.graphScope = "most_used";
    updateGraphScopeButtons();
    void refreshGraph(false);
  });

  dom.btnGraphZoomIn.addEventListener("click", () => zoomGraph(1.25, true));
  dom.btnGraphZoomOut.addEventListener("click", () => zoomGraph(1 / 1.25, true));
  dom.btnGraphFit.addEventListener("click", () => fitGraphToView(true));

  const canvasPoint = (e: PointerEvent | WheelEvent) => {
    const rect = dom.graphCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  dom.graphCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    graphDrag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      orbiting: false,
    };
    dom.graphCanvas.setPointerCapture(e.pointerId);
  });

  dom.graphCanvas.addEventListener("pointermove", (e) => {
    if (graphDrag && graphDrag.pointerId === e.pointerId) {
      const moved = Math.hypot(e.clientX - graphDrag.startX, e.clientY - graphDrag.startY);
      if (!graphDrag.orbiting && moved > GRAPH_DRAG_THRESHOLD_PX) {
        graphDrag.orbiting = true;
        dom.graphCanvas.classList.add("is-orbiting");
        setHoveredStar(null);
      }
      if (graphDrag.orbiting) {
        const dx = e.clientX - graphDrag.lastX;
        const dy = e.clientY - graphDrag.lastY;
        graphEase = null;
        graphCamera = {
          ...graphCamera,
          yaw: graphCamera.yaw + dx * 0.005,
          pitch: Math.min(GRAPH_MAX_PITCH, Math.max(GRAPH_MIN_PITCH, graphCamera.pitch + dy * 0.004)),
        };
        scheduleGraphDraw();
      }
      graphDrag.lastX = e.clientX;
      graphDrag.lastY = e.clientY;
      return;
    }
    const { x, y } = canvasPoint(e);
    graphPointer = { x, y };
    setHoveredStar(pickStar(graphPickTargets, x, y, GRAPH_PICK_REACH_PX));
  });

  const endDrag = (e: PointerEvent, cancelled: boolean) => {
    if (!graphDrag || graphDrag.pointerId !== e.pointerId) return;
    const wasClick = !graphDrag.orbiting && !cancelled;
    graphDrag = null;
    dom.graphCanvas.classList.remove("is-orbiting");
    if (dom.graphCanvas.hasPointerCapture(e.pointerId)) {
      dom.graphCanvas.releasePointerCapture(e.pointerId);
    }
    if (!wasClick) return;
    const { x, y } = canvasPoint(e);
    const id = pickStar(graphPickTargets, x, y, GRAPH_PICK_REACH_PX);
    if (id === null) return;
    if (e.shiftKey) {
      recentreGraph(id);
    } else {
      guardUnsaved(() => void openMemoryById(id));
    }
  };
  dom.graphCanvas.addEventListener("pointerup", (e) => endDrag(e, false));
  dom.graphCanvas.addEventListener("pointercancel", (e) => endDrag(e, true));
  dom.graphCanvas.addEventListener("pointerleave", () => {
    graphPointer = null;
    if (!graphDrag) setHoveredStar(null);
  });

  dom.graphCanvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomGraph(e.deltaY < 0 ? 1.1 : 1 / 1.1, false);
    },
    { passive: false },
  );

  // Keyboard access: a visually hidden list of node buttons; focus lights up the star.
  const nodeId = (target: EventTarget | null): number | null => {
    const raw = target instanceof HTMLElement ? target.dataset.id : undefined;
    return raw === undefined ? null : Number(raw);
  };
  dom.graphNodes.addEventListener("focusin", (e) => {
    focusedStarId = nodeId(e.target);
    scheduleGraphDraw();
  });
  dom.graphNodes.addEventListener("focusout", () => {
    focusedStarId = null;
    scheduleGraphDraw();
  });
  dom.graphNodes.addEventListener("keydown", (e) => {
    const id = nodeId(e.target);
    if (id === null || e.key !== "Enter") return;
    e.preventDefault();
    if (e.shiftKey) {
      recentreGraph(id);
    } else {
      guardUnsaved(() => void openMemoryById(id));
    }
  });
  dom.graphNodes.addEventListener("click", (e) => {
    const id = nodeId(e.target);
    if (id !== null) guardUnsaved(() => void openMemoryById(id));
  });

  dom.graphSearch.addEventListener("input", () => {
    searchHubId = null;
    updateGraphMatches();
    scheduleGraphDraw();
  });
  dom.graphSearch.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const first = graphMatches[0];
      if (first === undefined) return;
      searchHubId = first;
      turnGraphToStar(first);
    } else if (e.key === "Escape" && dom.graphSearch.value) {
      e.preventDefault();
      e.stopPropagation();
      dom.graphSearch.value = "";
      searchHubId = null;
      updateGraphMatches();
      scheduleGraphDraw();
    }
  });

  new ResizeObserver((entries) => {
    const box = entries[entries.length - 1]?.contentRect;
    if (box) graphCssSize = { width: box.width, height: box.height };
    graphTitleBox = null;
    if (state.graphOpen) scheduleGraphDraw();
  }).observe(dom.graphCanvas);
  window
    .matchMedia("(prefers-reduced-motion: reduce)")
    .addEventListener?.("change", () => {
      if (state.graphOpen) scheduleGraphDraw();
    });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.graphOpen) scheduleGraphDraw();
  });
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
  dom.btnToggleDrawer.addEventListener("click", () => {
    closeMenu(false);
    setDrawerOpen(!state.drawerOpen, !state.drawerOpen);
  });
  dom.drawerBackdrop.addEventListener("click", () => setDrawerOpen(false));

  dom.btnNew.addEventListener("click", () => {
    closeMenu(false);
    guardUnsaved(() => startNewDraft());
  });
  dom.emptyNew.addEventListener("click", () => startNewDraft());

  dom.btnImport.addEventListener("click", () => {
    closeMenu(false);
    void handleImportFolder();
  });
  dom.emptyImport.addEventListener("click", () => void handleImportFolder());
  dom.btnResync.addEventListener("click", () => {
    closeMenu(false);
    void handleResync();
  });

  dom.btnConnect.addEventListener("click", () => void openConnectModal(dom.btnMenu));
  dom.btnCloseModal.addEventListener("click", closeConnectModal);
  dom.connectModal.addEventListener("click", (e) => {
    if (e.target === dom.connectModal) {
      closeConnectModal();
    }
  });

  dom.btnModeKeyword.addEventListener("click", () => setSearchMode("keyword"));
  dom.btnModeMeaning.addEventListener("click", () => setSearchMode("meaning"));
  dom.btnModeHybrid.addEventListener("click", () => setSearchMode("hybrid"));
  dom.btnListErrorRetry.addEventListener("click", () => void runSearchAndRecall());
  dom.btnListErrorAction.addEventListener("click", () => setSearchMode("keyword"));

  dom.btnRetryInit.addEventListener("click", () => void bootLoad());
  dom.btnRetryNote.addEventListener("click", () => {
    if (state.noteError) {
      void openMemoryById(state.noteError.id);
    }
  });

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
  dom.readBody.addEventListener("dblclick", (e) => {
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

  wireMenuEvents();
  wirePaletteEvents();
  wireWikilinkPreviewEvents();
  wireGraphEvents();
  wireCopyButtons();
  window.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("resize", () => {
    hideWikilinkPreview();
    closeMenu(false);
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
  state.noteError = null;
  dom.workspaceError.hidden = true;
  renderList();
  renderEditorShell();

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
    await Promise.all([refreshStats(), refreshList(false)]);

    if (!state.openMemory && !state.isNewDraft && state.recent.length > 0) {
      await openMemoryById(state.recent[0].id);
    } else {
      renderEditorShell();
    }
  } catch (err) {
    state.initialLoading = false;
    renderList();
    const msg = errorMessage(err);
    dom.workspaceErrorMsg.textContent = `Could not open your memory store: ${msg}`;
    dom.workspaceError.hidden = false;
    renderEditorShell();
  }
}

async function init(): Promise<void> {
  mountStaticIcons();
  state.drawerOpen = loadSavedDrawerOpen();
  applyDrawerState();
  renderSearchModes();
  wireEvents();

  await bootLoad();

  window.setInterval(() => {
    void pollDataVersion();
  }, POLL_INTERVAL_MS);

  window.setInterval(() => {
    if (state.sessionTrail.length >= 2) {
      renderSessionTrail();
    }
  }, TRAIL_STALE_CHECK_MS);
}

void init();
