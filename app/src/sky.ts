// Living constellation sky: pure deterministic PRNG, star & filament layout,
// plus a DPR-aware, 30 fps capped Canvas renderer that halts completely when idle or hidden.
// Pure functions have zero DOM access so they run directly in Node unit tests.

import {
  layoutGraph,
  truncateGraphLabel,
  type GraphEdgeInput,
  type GraphNodeInput,
} from "./graph.ts";
import { motionOK } from "./motion.ts";
import type { Reason } from "./types.ts";

export const SKY_MAX_STARS = 12;
export const SKY_MIN_STAR_DISTANCE = 24;
export const SKY_DUST_COUNT = 180;
export const SKY_DEFAULT_SEED = 0x57a4c0de;

const FRAME_INTERVAL_MS = 1000 / 30;
const IDLE_STOP_MS = 20_000;
const DRAW_IN_MS = 500;
const DRAW_STAGGER_MS = 40;
const PULSE_DELAY_MS = 140;
const PULSE_DURATION_MS = 520;
const LEARNED_GLOW_MS = 900;
const PAN_DURATION_MS = 300;
const STAR_MIN_RADIUS = 3;
const STAR_MAX_RADIUS = 9;
const STAR_HIT_MIN_RADIUS = 16;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StarDustPoint {
  x: number;
  y: number;
  radius: number;
  opacity: number;
}

export type FilamentKind = "linked" | "learned" | "via";

export interface SkyStarInput {
  id: number;
  title: string;
  activation: number;
  reasons?: ReadonlyArray<Reason>;
}

export interface SkyStar {
  id: number;
  title: string;
  x: number;
  y: number;
  radius: number;
  rank: number;
  activation: number;
  kind: FilamentKind;
  twinklePhase: number;
  twinklePeriodMs: number;
  labelAlign: "left" | "right" | "below";
}

export interface SkyAnchor {
  id: number | null;
  title: string;
  x: number;
  y: number;
  radius: number;
}

export interface SkyFilament {
  id: number;
  kind: FilamentKind;
  rank: number;
  fromX: number;
  fromY: number;
  ctrlX: number;
  ctrlY: number;
  toX: number;
  toY: number;
  length: number;
}

export interface SkyLayoutOptions {
  rect: Rect;
  sheetRect?: Rect | null;
  minDistance?: number;
  maxStars?: number;
  seed?: number;
  openId?: number | null;
  openTitle?: string;
}

export interface SkyLayoutResult {
  anchor: SkyAnchor | null;
  stars: SkyStar[];
  filaments: SkyFilament[];
}

/**
 * Deterministic Mulberry32 PRNG producing floats in [0, 1).
 */
export function createSkyRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mixSeed(base: number, salt: number): number {
  return (Math.imul((base >>> 0) ^ (salt >>> 0), 0x9e3779b1) ^ 0x85ebca6b) >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  if (hi < lo) return (lo + hi) / 2;
  return Math.max(lo, Math.min(hi, v));
}

function easeOutExpo(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const denom = 1 - Math.pow(2, -10);
  return (1 - Math.pow(2, -10 * t)) / denom;
}

function easeOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/**
 * Generates deterministic static star dust across a canvas rect.
 */
export function generateStarDust(
  width: number,
  height: number,
  count = SKY_DUST_COUNT,
  seed = SKY_DEFAULT_SEED,
): StarDustPoint[] {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;
  const safeCount = Math.max(0, Math.floor(count));
  if (safeW === 0 || safeH === 0 || safeCount === 0) return [];

  const rng = createSkyRng(seed);
  const points: StarDustPoint[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    points.push({
      x: rng() * safeW,
      y: rng() * safeH,
      radius: 0.5 + rng() * 0.7,
      opacity: 0.1 + rng() * 0.25,
    });
  }
  return points;
}

/**
 * Maps a suggestion's reasons to the primary filament colour class.
 * Learned takes precedence over linked, which takes precedence over via/search.
 */
export function classifySuggestionKind(reasons?: ReadonlyArray<Reason>): FilamentKind {
  if (!reasons || reasons.length === 0) return "via";
  if (reasons.some((r) => r.kind === "used_together")) return "learned";
  if (reasons.some((r) => r.kind === "linked")) return "linked";
  return "via";
}

function quadPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    y: mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  };
}

function approxQuadLength(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
): number {
  const steps = 18;
  let total = 0;
  let prevX = x0;
  let prevY = y0;
  for (let i = 1; i <= steps; i += 1) {
    const p = quadPoint(x0, y0, cx, cy, x1, y1, i / steps);
    total += Math.hypot(p.x - prevX, p.y - prevY);
    prevX = p.x;
    prevY = p.y;
  }
  return Math.max(1, total);
}

/**
 * Builds one gently curved filament per related star connecting it to the open note's anchor.
 * `from` is the star and `to` is the sheet anchor so pulses travel cleanly from 0 -> 1 toward the sheet.
 */
export function buildSkyFilaments(
  anchor: { x: number; y: number },
  stars: ReadonlyArray<SkyStar>,
): SkyFilament[] {
  return stars.map((star) => {
    const dx = anchor.x - star.x;
    const dy = anchor.y - star.y;
    const dist = Math.hypot(dx, dy);
    const mx = (star.x + anchor.x) / 2;
    const my = (star.y + anchor.y) / 2;
    let ctrlX = mx;
    let ctrlY = my;
    if (dist > 1e-3) {
      const nx = -dy / dist;
      const ny = dx / dist;
      // Alternating subtle bend keeps adjacent filaments visually separate without looping.
      const sign = star.rank % 2 === 0 ? 1 : -1;
      const mag = Math.min(34, dist * (0.11 + (star.rank % 3) * 0.03));
      ctrlX = mx + nx * sign * mag;
      ctrlY = my + ny * sign * mag;
    }
    const length = approxQuadLength(star.x, star.y, ctrlX, ctrlY, anchor.x, anchor.y);
    return {
      id: star.id,
      kind: star.kind,
      rank: star.rank,
      fromX: star.x,
      fromY: star.y,
      ctrlX,
      ctrlY,
      toX: anchor.x,
      toY: anchor.y,
      length,
    };
  });
}

function insideRect(x: number, y: number, r: Rect): boolean {
  return x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height;
}

function pushOutsideSheet(
  x: number,
  y: number,
  sheet: Rect,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): { x: number; y: number } {
  if (!insideRect(x, y, sheet)) return { x, y };

  const candidates: Array<{ x: number; y: number; dist: number }> = [];
  const rightX = sheet.x + sheet.width;
  const leftX = sheet.x;
  const topY = sheet.y;
  const bottomY = sheet.y + sheet.height;

  if (rightX <= bounds.maxX) {
    candidates.push({ x: rightX, y, dist: Math.abs(rightX - x) * 0.65 });
  }
  if (topY >= bounds.minY) {
    candidates.push({ x, y: topY, dist: Math.abs(y - topY) });
  }
  if (bottomY <= bounds.maxY) {
    candidates.push({ x, y: bottomY, dist: Math.abs(bottomY - y) });
  }
  if (leftX >= bounds.minX) {
    candidates.push({ x: leftX, y, dist: Math.abs(x - leftX) });
  }

  if (candidates.length === 0) {
    return {
      x: clamp(x, bounds.minX, bounds.maxX),
      y: clamp(y, bounds.minY, bounds.maxY),
    };
  }
  candidates.sort((a, b) => a.dist - b.dist);
  return {
    x: clamp(candidates[0].x, bounds.minX, bounds.maxX),
    y: clamp(candidates[0].y, bounds.minY, bounds.maxY),
  };
}

/**
 * Deterministic layout for the open note anchor and up to 12 related memory stars.
 * Reuses `layoutGraph` seeded by note IDs, then maps stars into the visible sky around
 * `sheetRect` (or across `rect` when no sheet is provided) while enforcing >= `minDistance`.
 */
export function layoutSkyStars(
  suggestions: ReadonlyArray<SkyStarInput>,
  options: SkyLayoutOptions,
): SkyLayoutResult {
  const { rect } = options;
  const minDistance = Math.max(1, options.minDistance ?? SKY_MIN_STAR_DISTANCE);
  const maxStars = Math.max(0, Math.floor(options.maxStars ?? SKY_MAX_STARS));
  const openId = options.openId ?? null;
  const openTitle = options.openTitle ?? "";

  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return { anchor: null, stars: [], filaments: [] };
  }

  const sheetRect = options.sheetRect ?? null;
  const padX = Math.min(18, rect.width * 0.12);
  const padY = Math.min(18, rect.height * 0.12);
  const minX = rect.x + padX;
  const maxX = rect.x + rect.width - padX;
  const minY = rect.y + padY;
  const maxY = rect.y + rect.height - padY;
  const bounds = { minX, maxX, minY, maxY };

  const anchor: SkyAnchor | null =
    openId !== null || suggestions.length > 0
      ? sheetRect
        ? {
            id: openId,
            title: openTitle,
            x: clamp(sheetRect.x + sheetRect.width + 1, rect.x + 8, rect.x + rect.width - 8),
            y: clamp(sheetRect.y + sheetRect.height * 0.32, minY + 12, maxY - 12),
            radius: 5.5,
          }
        : {
            id: openId,
            title: openTitle,
            x: clamp(rect.x + rect.width * 0.16, minX, maxX),
            y: clamp(rect.y + rect.height * 0.45, minY, maxY),
            radius: 5.5,
          }
      : null;

  const capped = suggestions.slice(0, maxStars);
  if (capped.length === 0 || !anchor) {
    return { anchor, stars: [], filaments: [] };
  }

  let seed = options.seed ?? SKY_DEFAULT_SEED;
  if (openId !== null) {
    seed = mixSeed(seed, openId);
  }
  for (const s of capped) {
    seed = mixSeed(seed, s.id);
  }

  const maxAct = capped.reduce((acc, s) => Math.max(acc, Number.isFinite(s.activation) ? s.activation : 0), 0);

  // Reuse graph.ts deterministic FR layout seeded by note IDs for organic relative coordinates.
  const anchorGraphId = openId !== null && !capped.some((s) => s.id === openId) ? openId : -1;
  const graphNodes: GraphNodeInput[] = [
    { id: anchorGraphId, title: openTitle || "Open", uses: 10 },
    ...capped.map((s) => ({
      id: s.id,
      title: s.title,
      uses: Math.max(1, Math.round((maxAct > 0 ? s.activation / maxAct : 0.5) * 12)),
    })),
  ];
  const graphEdges: GraphEdgeInput[] = capped.map((s) => ({
    a: anchorGraphId,
    b: s.id,
    kind: classifySuggestionKind(s.reasons) === "learned" ? "learned" : "linked",
    weight: maxAct > 0 ? Math.max(0.2, s.activation / maxAct) : 0.5,
  }));

  const graphLayout = layoutGraph(graphNodes, graphEdges, {
    width: Math.max(200, rect.width),
    height: Math.max(200, rect.height),
    iterations: 90,
    seed,
    focusId: anchorGraphId,
  });

  // Compute normalized [0, 1] relative coordinates from graph layout.
  const relPos = new Map<number, { nx: number; ny: number }>();
  let gMinX = Infinity;
  let gMaxX = -Infinity;
  let gMinY = Infinity;
  let gMaxY = -Infinity;
  for (const s of capped) {
    const p = graphLayout.positions.get(s.id);
    if (!p) continue;
    gMinX = Math.min(gMinX, p.x);
    gMaxX = Math.max(gMaxX, p.x);
    gMinY = Math.min(gMinY, p.y);
    gMaxY = Math.max(gMaxY, p.y);
  }
  const gSpanX = Math.max(1, gMaxX - gMinX);
  const gSpanY = Math.max(1, gMaxY - gMinY);
  for (const s of capped) {
    const p = graphLayout.positions.get(s.id);
    if (p) {
      relPos.set(s.id, {
        nx: (p.x - gMinX) / gSpanX,
        ny: (p.y - gMinY) / gSpanY,
      });
    } else {
      relPos.set(s.id, { nx: 0.5, ny: 0.5 });
    }
  }

  const expandedSheet: Rect | null = sheetRect
    ? {
        x: sheetRect.x - 16,
        y: sheetRect.y - 16,
        width: sheetRect.width + 32,
        height: sheetRect.height + 32,
      }
    : null;

  const rightMinX = expandedSheet ? Math.max(minX, expandedSheet.x + expandedSheet.width + 10) : minX;
  const rightBandW = maxX - rightMinX;
  const topBandH = expandedSheet ? expandedSheet.y - 10 - minY : 0;
  const bottomBandY = expandedSheet ? expandedSheet.y + expandedSheet.height + 10 : maxY;
  const bottomBandH = expandedSheet ? maxY - bottomBandY : 0;
  const leftBandMaxX = expandedSheet ? expandedSheet.x - 10 : minX;
  const leftBandW = expandedSheet ? leftBandMaxX - minX : 0;

  const xs = new Float64Array(capped.length);
  const ys = new Float64Array(capped.length);
  const rng = createSkyRng(mixSeed(seed, 0x1337));

  for (let i = 0; i < capped.length; i += 1) {
    const s = capped[i];
    const rel = relPos.get(s.id) ?? { nx: 0.5, ny: 0.5 };
    const normAct = maxAct > 0 ? clamp(s.activation / maxAct, 0, 1) : 0.5;
    const rankFrac = capped.length > 1 ? i / (capped.length - 1) : 0.5;

    if (expandedSheet && rightBandW >= 36) {
      // Place top stars along the right sky margin; overflow lower-rank stars to top/bottom/left sky edges if roomy.
      const overflowToTop = i >= 6 && i % 2 === 0 && topBandH >= 32;
      const overflowToBottom = i >= 7 && i % 2 === 1 && bottomBandH >= 32;
      const overflowToLeft = i >= 9 && leftBandW >= 48;

      if (overflowToLeft) {
        xs[i] = minX + (0.2 + 0.65 * rel.nx) * Math.max(1, leftBandW);
        ys[i] = minY + (0.14 + 0.72 * rel.ny) * Math.max(1, maxY - minY);
      } else if (overflowToTop) {
        xs[i] = minX + (0.12 + 0.76 * rel.nx) * Math.max(1, maxX - minX);
        ys[i] = minY + (0.25 + 0.55 * rel.ny) * Math.max(1, topBandH);
      } else if (overflowToBottom) {
        xs[i] = minX + (0.12 + 0.76 * rel.nx) * Math.max(1, maxX - minX);
        ys[i] = bottomBandY + (0.2 + 0.6 * rel.ny) * Math.max(1, bottomBandH);
      } else {
        // Right constellation field: higher-activation stars sit closer to the sheet edge,
        // vertically fanned around the anchor with organic graph offsets.
        const depthBias = 0.14 + 0.68 * (1 - normAct * 0.55) * (0.35 + 0.65 * rel.nx);
        const yBand = minY + 14 + (maxY - minY - 28) * (0.12 + 0.76 * (0.55 * rankFrac + 0.45 * rel.ny));
        xs[i] = rightMinX + depthBias * rightBandW;
        ys[i] = yBand;
      }
    } else if (expandedSheet && (topBandH >= 28 || bottomBandH >= 28 || leftBandW >= 36)) {
      if (topBandH >= bottomBandH && topBandH >= 28) {
        xs[i] = minX + (0.08 + 0.84 * ((i + 0.5) / capped.length)) * Math.max(1, maxX - minX);
        ys[i] = minY + (0.25 + 0.5 * rel.ny) * Math.max(1, topBandH);
      } else if (bottomBandH >= 28) {
        xs[i] = minX + (0.08 + 0.84 * ((i + 0.5) / capped.length)) * Math.max(1, maxX - minX);
        ys[i] = bottomBandY + (0.25 + 0.5 * rel.ny) * Math.max(1, bottomBandH);
      } else {
        xs[i] = minX + (0.2 + 0.6 * rel.nx) * Math.max(1, leftBandW);
        ys[i] = minY + (0.1 + 0.8 * ((i + 0.5) / capped.length)) * Math.max(1, maxY - minY);
      }
    } else {
      // Standalone rect layout (no sheet exclusion): spread cleanly across rect using graph layout.
      xs[i] = minX + (0.06 + 0.88 * rel.nx) * Math.max(1, maxX - minX);
      ys[i] = minY + (0.06 + 0.88 * rel.ny) * Math.max(1, maxY - minY);
    }

    xs[i] = clamp(xs[i], minX, maxX);
    ys[i] = clamp(ys[i], minY, maxY);
  }

  // Deterministic relaxation to enforce >= minDistance pairwise separation and sheet clearance.
  const targetDist = minDistance + 2;
  for (let pass = 0; pass < 90; pass += 1) {
    let moved = false;
    for (let i = 0; i < capped.length; i += 1) {
      for (let j = i + 1; j < capped.length; j += 1) {
        const vx = xs[i] - xs[j];
        const vy = ys[i] - ys[j];
        const dist = Math.hypot(vx, vy);
        if (dist < targetDist) {
          let ux: number;
          let uy: number;
          if (dist < 1e-4) {
            const angle = (((i * 73 + j * 37 + 19) % 360) * Math.PI) / 180;
            ux = Math.cos(angle);
            uy = Math.sin(angle);
          } else {
            ux = vx / dist;
            uy = vy / dist;
          }
          const push = (targetDist - dist) * 0.54;
          xs[i] = clamp(xs[i] + ux * push, minX, maxX);
          ys[i] = clamp(ys[i] + uy * push, minY, maxY);
          xs[j] = clamp(xs[j] - ux * push, minX, maxX);
          ys[j] = clamp(ys[j] - uy * push, minY, maxY);
          moved = true;
        }
      }
      if (expandedSheet) {
        const pushed = pushOutsideSheet(xs[i], ys[i], expandedSheet, bounds);
        if (Math.abs(pushed.x - xs[i]) > 1e-3 || Math.abs(pushed.y - ys[i]) > 1e-3) {
          xs[i] = pushed.x;
          ys[i] = pushed.y;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Deterministic farthest-point repair if tight bounds still leave any pair closer than minDistance.
  for (let i = 1; i < capped.length; i += 1) {
    let minPrev = Infinity;
    for (let j = 0; j < i; j += 1) {
      minPrev = Math.min(minPrev, Math.hypot(xs[i] - xs[j], ys[i] - ys[j]));
    }
    if (minPrev >= minDistance) continue;

    const cols = 18;
    const rows = 14;
    let bestX = xs[i];
    let bestY = ys[i];
    let bestClearance = minPrev;
    for (let gx = 0; gx <= cols; gx += 1) {
      const cx = minX + ((maxX - minX) * gx) / cols;
      for (let gy = 0; gy <= rows; gy += 1) {
        const cy = minY + ((maxY - minY) * gy) / rows;
        if (expandedSheet && insideRect(cx, cy, expandedSheet)) continue;
        let clearance = Infinity;
        for (let j = 0; j < i; j += 1) {
          clearance = Math.min(clearance, Math.hypot(cx - xs[j], cy - ys[j]));
        }
        if (clearance > bestClearance) {
          bestClearance = clearance;
          bestX = cx;
          bestY = cy;
        }
      }
    }
    xs[i] = bestX;
    ys[i] = bestY;
  }

  const stars: SkyStar[] = capped.map((s, rank) => {
    const normAct = maxAct > 0 ? clamp(s.activation / maxAct, 0, 1) : 0.5;
    const radius = STAR_MIN_RADIUS + (STAR_MAX_RADIUS - STAR_MIN_RADIUS) * normAct;
    const x = xs[rank];
    const y = ys[rank];
    const spaceRight = rect.x + rect.width - x;
    const spaceLeft = expandedSheet && x >= expandedSheet.x + expandedSheet.width
      ? x - (expandedSheet.x + expandedSheet.width)
      : x - rect.x;
    let labelAlign: "left" | "right" | "below";
    if (spaceRight >= 104) {
      labelAlign = "right";
    } else if (spaceLeft >= 104) {
      labelAlign = "left";
    } else {
      labelAlign = "below";
    }
    return {
      id: s.id,
      title: s.title,
      x,
      y,
      radius,
      rank,
      activation: s.activation,
      kind: classifySuggestionKind(s.reasons),
      twinklePhase: rng() * Math.PI * 2,
      twinklePeriodMs: 4000 + rng() * 3000,
      labelAlign,
    };
  });

  const filaments = buildSkyFilaments(anchor, stars);
  return { anchor, stars, filaments };
}

interface SkyPalette {
  isDark: boolean;
  skyTop: string;
  skyBottom: string;
  dustRgb: string;
  anchorCore: string;
  anchorGlow: string;
  linked: string;
  learned: string;
  via: string;
  labelText: string;
  labelActive: string;
  labelHalo: string;
  pulseLearned: string;
  pulseLinked: string;
  pulseVia: string;
}

const NIGHT_PALETTE: SkyPalette = {
  isDark: true,
  skyTop: "#0B1426",
  skyBottom: "#060A14",
  dustRgb: "232, 238, 249",
  anchorCore: "#F2B84B",
  anchorGlow: "rgba(242, 184, 75, 0.34)",
  linked: "#8FB7FF",
  learned: "#F2B84B",
  via: "#6E7FA3",
  labelText: "#9AA8C2",
  labelActive: "#E8EEF9",
  labelHalo: "rgba(6, 10, 20, 0.88)",
  pulseLearned: "#FFE3A3",
  pulseLinked: "#D2E4FF",
  pulseVia: "#B8C6DF",
};

const ATLAS_PALETTE: SkyPalette = {
  isDark: false,
  skyTop: "#F4F1E8",
  skyBottom: "#F4F1E8",
  dustRgb: "14, 26, 51",
  anchorCore: "#B0700A",
  anchorGlow: "rgba(176, 112, 10, 0.20)",
  linked: "#2B5FB8",
  learned: "#B0700A",
  via: "#4A5878",
  labelText: "#4A5878",
  labelActive: "#0E1A33",
  labelHalo: "rgba(244, 241, 232, 0.92)",
  pulseLearned: "#B0700A",
  pulseLinked: "#2B5FB8",
  pulseVia: "#4A5878",
};

export interface SkyControllerOptions {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  getSheetRect: () => Rect | null;
  onSelectStar: (id: number) => void;
  onHoverStar: (id: number | null) => void;
}

export class SkyController {
  private readonly canvas: HTMLCanvasElement;
  private readonly container: HTMLElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly getSheetRect: () => Rect | null;
  private readonly onSelectStar: (id: number) => void;
  private readonly onHoverStar: (id: number | null) => void;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private dust: StarDustPoint[] = [];
  private dustCache: HTMLCanvasElement | null = null;
  private dustCacheDark: boolean | null = null;

  private openNote: { id: number; title: string } | null = null;
  private suggestions: SkyStarInput[] = [];
  private emptyVault = false;
  private layout: SkyLayoutResult = { anchor: null, stars: [], filaments: [] };
  private hoveredId: number | null = null;
  private pointerHoveredId: number | null = null;
  private paused = false;
  private destroyed = false;

  private openAnimStartMs: number | null = null;
  private learnedGlow = new Map<number, number>();
  private panAnim: {
    startMs: number;
    dx: number;
    dy: number;
  } | null = null;

  private lastInputMs = 0;
  private lastFrameMs = 0;
  private rafId: number | null = null;

  private darkQuery: MediaQueryList | null = null;
  private reducedQuery: MediaQueryList | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly boundResize: () => void;
  private readonly boundVisibility: () => void;
  private readonly boundActivity: () => void;
  private readonly boundThemeChange: () => void;
  private readonly boundMotionChange: () => void;
  private readonly boundPointerMove: (e: PointerEvent) => void;
  private readonly boundPointerLeave: () => void;
  private readonly boundClick: (e: MouseEvent) => void;
  private readonly boundTick: (now: number) => void;

  constructor(options: SkyControllerOptions) {
    this.canvas = options.canvas;
    this.container = options.container;
    this.ctx = options.canvas.getContext("2d");
    this.getSheetRect = options.getSheetRect;
    this.onSelectStar = options.onSelectStar;
    this.onHoverStar = options.onHoverStar;
    this.lastInputMs = performance.now();

    this.boundResize = () => this.handleResize();
    this.boundVisibility = () => this.handleVisibility();
    this.boundActivity = () => this.noteActivity();
    this.boundThemeChange = () => {
      this.dustCache = null;
      this.renderOnce(performance.now());
    };
    this.boundMotionChange = () => {
      if (!motionOK()) {
        this.openAnimStartMs = null;
        this.learnedGlow.clear();
        this.panAnim = null;
        this.stopLoop();
        this.renderOnce(performance.now());
      } else {
        this.noteActivity();
      }
    };
    this.boundPointerMove = (e) => this.handlePointerMove(e);
    this.boundPointerLeave = () => this.handlePointerLeave();
    this.boundClick = (e) => this.handleClick(e);
    this.boundTick = (now) => this.tick(now);

    this.bindListeners();
    this.handleResize();
  }

  private bindListeners(): void {
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(this.boundResize);
      this.resizeObserver.observe(this.container);
    }
    window.addEventListener("resize", this.boundResize, { passive: true });
    document.addEventListener("visibilitychange", this.boundVisibility);

    window.addEventListener("pointerdown", this.boundActivity, { passive: true });
    window.addEventListener("keydown", this.boundActivity, { passive: true });
    window.addEventListener("wheel", this.boundActivity, { passive: true });
    window.addEventListener("focus", this.boundActivity);

    if (typeof window.matchMedia === "function") {
      this.darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
      this.darkQuery.addEventListener?.("change", this.boundThemeChange);
      this.reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedQuery.addEventListener?.("change", this.boundMotionChange);
    }

    this.canvas.addEventListener("pointermove", this.boundPointerMove);
    this.canvas.addEventListener("pointerleave", this.boundPointerLeave);
    this.canvas.addEventListener("click", this.boundClick);
  }

  destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    this.resizeObserver?.disconnect();
    window.removeEventListener("resize", this.boundResize);
    document.removeEventListener("visibilitychange", this.boundVisibility);
    window.removeEventListener("pointerdown", this.boundActivity);
    window.removeEventListener("keydown", this.boundActivity);
    window.removeEventListener("wheel", this.boundActivity);
    window.removeEventListener("focus", this.boundActivity);
    this.darkQuery?.removeEventListener?.("change", this.boundThemeChange);
    this.reducedQuery?.removeEventListener?.("change", this.boundMotionChange);
    this.canvas.removeEventListener("pointermove", this.boundPointerMove);
    this.canvas.removeEventListener("pointerleave", this.boundPointerLeave);
    this.canvas.removeEventListener("click", this.boundClick);
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.stopLoop();
    } else {
      this.handleResize();
      this.noteActivity();
    }
  }

  setData(data: {
    openNote: { id: number; title: string } | null;
    suggestions: ReadonlyArray<SkyStarInput>;
    emptyVault: boolean;
    animate: boolean;
  }): void {
    this.openNote = data.openNote;
    this.suggestions = [...data.suggestions];
    this.emptyVault = data.emptyVault;
    this.recomputeLayout();

    const now = performance.now();
    this.lastInputMs = now;
    if (data.animate && motionOK() && this.layout.filaments.length > 0) {
      this.openAnimStartMs = now;
    } else {
      this.openAnimStartMs = null;
    }

    this.renderOnce(now);
    this.ensureLoop();
  }

  refreshLayout(): void {
    this.recomputeLayout();
    this.renderOnce(performance.now());
  }

  triggerLearnedGlow(ids: ReadonlySet<number>): void {
    if (ids.size === 0) return;
    const now = performance.now();
    this.lastInputMs = now;
    if (motionOK()) {
      for (const id of ids) {
        this.learnedGlow.set(id, now);
      }
    }
    this.renderOnce(now);
    this.ensureLoop();
  }

  setHoveredId(id: number | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.renderOnce(performance.now());
  }

  private isDark(): boolean {
    if (this.darkQuery) return this.darkQuery.matches;
    if (typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return false;
  }

  private palette(): SkyPalette {
    return this.isDark() ? NIGHT_PALETTE : ATLAS_PALETTE;
  }

  private handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(0, Math.round(rect.width));
    const h = Math.max(0, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
      this.dust = generateStarDust(w, h, SKY_DUST_COUNT, SKY_DEFAULT_SEED);
      this.dustCache = null;
    }

    this.recomputeLayout();
    this.renderOnce(performance.now());
  }

  private recomputeLayout(): void {
    if (this.width <= 0 || this.height <= 0) {
      this.layout = { anchor: null, stars: [], filaments: [] };
      return;
    }
    const sheetRect = this.getSheetRect();
    this.layout = layoutSkyStars(this.suggestions, {
      rect: { x: 0, y: 0, width: this.width, height: this.height },
      sheetRect,
      minDistance: SKY_MIN_STAR_DISTANCE,
      maxStars: SKY_MAX_STARS,
      openId: this.openNote?.id ?? null,
      openTitle: this.openNote?.title ?? "",
    });
  }

  private rebuildDustCache(pal: SkyPalette): void {
    if (this.width <= 0 || this.height <= 0) return;
    const off = document.createElement("canvas");
    off.width = Math.max(1, Math.round(this.width * this.dpr));
    off.height = Math.max(1, Math.round(this.height * this.dpr));
    const octx = off.getContext("2d");
    if (!octx) return;

    octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (pal.skyTop !== pal.skyBottom) {
      const grad = octx.createLinearGradient(0, 0, 0, this.height);
      grad.addColorStop(0, pal.skyTop);
      grad.addColorStop(0.55, pal.skyBottom);
      grad.addColorStop(1, pal.skyBottom);
      octx.fillStyle = grad;
    } else {
      octx.fillStyle = pal.skyBottom;
    }
    octx.fillRect(0, 0, this.width, this.height);

    const dustOpacityScale = pal.isDark ? 1 : 0.78;
    for (const p of this.dust) {
      octx.fillStyle = `rgba(${pal.dustRgb}, ${(p.opacity * dustOpacityScale).toFixed(3)})`;
      octx.beginPath();
      octx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      octx.fill();
    }

    this.dustCache = off;
    this.dustCacheDark = pal.isDark;
  }

  private hitTest(clientX: number, clientY: number): SkyStar | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: SkyStar | null = null;
    let bestDist = Infinity;
    for (const star of this.layout.stars) {
      const d = Math.hypot(x - star.x, y - star.y);
      const hitR = Math.max(STAR_HIT_MIN_RADIUS, star.radius + 10);
      if (d <= hitR && d < bestDist) {
        best = star;
        bestDist = d;
      }
    }
    return best;
  }

  private handlePointerMove(e: PointerEvent): void {
    this.noteActivity();
    const hit = this.hitTest(e.clientX, e.clientY);
    const hitId = hit?.id ?? null;
    this.canvas.style.cursor = hit ? "pointer" : "default";
    if (hitId !== this.pointerHoveredId) {
      this.pointerHoveredId = hitId;
      this.hoveredId = hitId;
      this.onHoverStar(hitId);
      this.renderOnce(performance.now());
    }
  }

  private handlePointerLeave(): void {
    this.canvas.style.cursor = "default";
    if (this.pointerHoveredId !== null) {
      this.pointerHoveredId = null;
      this.hoveredId = null;
      this.onHoverStar(null);
      this.renderOnce(performance.now());
    }
  }

  private handleClick(e: MouseEvent): void {
    const hit = this.hitTest(e.clientX, e.clientY);
    if (!hit) return;
    const now = performance.now();
    this.lastInputMs = now;
    if (motionOK() && this.layout.anchor) {
      const dx = (this.layout.anchor.x - hit.x) * 0.24;
      const dy = (this.layout.anchor.y - hit.y) * 0.24;
      this.panAnim = { startMs: now, dx, dy };
      this.ensureLoop();
    }
    this.onSelectStar(hit.id);
  }

  private noteActivity(): void {
    this.lastInputMs = performance.now();
    this.ensureLoop();
  }

  private handleVisibility(): void {
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.lastInputMs = performance.now();
      this.renderOnce(this.lastInputMs);
      this.ensureLoop();
    }
  }

  private isOpenAnimActive(now: number): boolean {
    if (this.openAnimStartMs === null || this.layout.filaments.length === 0) return false;
    const maxRank = this.layout.filaments.length - 1;
    const totalDur = maxRank * DRAW_STAGGER_MS + PULSE_DELAY_MS + PULSE_DURATION_MS + 40;
    if (now - this.openAnimStartMs >= totalDur) {
      this.openAnimStartMs = null;
      return false;
    }
    return true;
  }

  private hasActiveLearnedGlow(now: number): boolean {
    if (this.learnedGlow.size === 0) return false;
    for (const [id, start] of this.learnedGlow.entries()) {
      if (now - start >= LEARNED_GLOW_MS) {
        this.learnedGlow.delete(id);
      }
    }
    return this.learnedGlow.size > 0;
  }

  private isPanAnimActive(now: number): boolean {
    if (!this.panAnim) return false;
    if (now - this.panAnim.startMs >= PAN_DURATION_MS) {
      this.panAnim = null;
      return false;
    }
    return true;
  }

  private shouldAnimate(now: number): boolean {
    if (this.destroyed || this.paused) return false;
    if (typeof document !== "undefined" && document.hidden) return false;
    if (!motionOK()) return false;
    if (
      this.isOpenAnimActive(now) ||
      this.hasActiveLearnedGlow(now) ||
      this.isPanAnimActive(now)
    ) {
      return true;
    }
    const hasStars =
      this.layout.stars.length > 0 || this.layout.anchor !== null || this.emptyVault;
    if (!hasStars) return false;
    return now - this.lastInputMs < IDLE_STOP_MS;
  }

  private ensureLoop(): void {
    const now = performance.now();
    if (!this.shouldAnimate(now)) {
      this.stopLoop();
      return;
    }
    if (this.rafId === null) {
      this.canvas.dataset.running = "true";
      this.rafId = window.requestAnimationFrame(this.boundTick);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.canvas.dataset.running = "false";
  }

  private tick(now: number): void {
    this.rafId = null;
    if (!this.shouldAnimate(now)) {
      this.canvas.dataset.running = "false";
      // Draw one clean resting frame so stars settle at base opacity when entering idle.
      this.renderOnce(now, true);
      return;
    }

    if (now - this.lastFrameMs >= FRAME_INTERVAL_MS - 1) {
      this.lastFrameMs = now;
      this.renderOnce(now, false);
    }

    this.canvas.dataset.running = "true";
    this.rafId = window.requestAnimationFrame(this.boundTick);
  }

  private filamentColor(kind: FilamentKind, pal: SkyPalette): string {
    switch (kind) {
      case "learned":
        return pal.learned;
      case "linked":
        return pal.linked;
      default:
        return pal.via;
    }
  }

  private pulseColor(kind: FilamentKind, pal: SkyPalette): string {
    switch (kind) {
      case "learned":
        return pal.pulseLearned;
      case "linked":
        return pal.pulseLinked;
      default:
        return pal.pulseVia;
    }
  }

  private renderOnce(now: number, resting = false): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) return;

    const pal = this.palette();
    if (!this.dustCache || this.dustCacheDark !== pal.isDark) {
      this.rebuildDustCache(pal);
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.dustCache) {
      ctx.drawImage(this.dustCache, 0, 0, this.width, this.height);
    } else {
      ctx.fillStyle = pal.skyBottom;
      ctx.fillRect(0, 0, this.width, this.height);
    }

    const allowMotion = motionOK() && !resting;

    // Empty vault single first star.
    if (this.emptyVault && !this.openNote && this.layout.stars.length === 0) {
      const sx = this.width / 2;
      const sy = Math.max(72, Math.min(this.height * 0.24, 176));
      const twinkle = allowMotion ? 1 + 0.14 * Math.sin((now / 5200) * Math.PI * 2) : 1;
      this.drawHeroStar(ctx, sx, sy, 5.5, pal, twinkle);
      return;
    }

    if (!this.layout.anchor && this.layout.stars.length === 0) {
      return;
    }

    // Subtle pan shift during 300ms click transition.
    let panX = 0;
    let panY = 0;
    if (allowMotion && this.panAnim) {
      const p = clamp((now - this.panAnim.startMs) / PAN_DURATION_MS, 0, 1);
      // Ease out toward clicked star then release smoothly.
      const envelope = Math.sin(p * Math.PI);
      panX = this.panAnim.dx * envelope;
      panY = this.panAnim.dy * envelope;
    }

    ctx.save();
    if (panX !== 0 || panY !== 0) {
      ctx.translate(panX, panY);
    }

    // 1. Filaments
    for (const fil of this.layout.filaments) {
      const isHovered = this.hoveredId === fil.id;
      const someHovered = this.hoveredId !== null;
      const glowStart = allowMotion ? this.learnedGlow.get(fil.id) : undefined;
      let glowIntensity = 0;
      if (glowStart !== undefined) {
        const elapsed = now - glowStart;
        if (elapsed >= 0 && elapsed < LEARNED_GLOW_MS) {
          glowIntensity = elapsed < 180 ? elapsed / 180 : 1 - (elapsed - 180) / (LEARNED_GLOW_MS - 180);
        }
      }

      let drawProgress = 1;
      let pulseU: number | null = null;
      if (allowMotion && this.openAnimStartMs !== null) {
        const delay = fil.rank * DRAW_STAGGER_MS;
        const elapsed = now - this.openAnimStartMs - delay;
        if (elapsed <= 0) {
          drawProgress = 0;
        } else {
          drawProgress = easeOutExpo(clamp(elapsed / DRAW_IN_MS, 0, 1));
          const pulseElapsed = elapsed - PULSE_DELAY_MS;
          if (pulseElapsed >= 0 && pulseElapsed <= PULSE_DURATION_MS) {
            pulseU = easeOutCubic(pulseElapsed / PULSE_DURATION_MS);
          }
        }
      }

      if (drawProgress <= 0.001) continue;

      const baseColor = glowIntensity > 0 ? pal.learned : this.filamentColor(fil.kind, pal);
      let alpha =
        fil.kind === "learned"
          ? pal.isDark
            ? 0.52
            : 0.56
          : fil.kind === "linked"
            ? pal.isDark
              ? 0.36
              : 0.42
            : pal.isDark
              ? 0.30
              : 0.34;
      if (isHovered) {
        alpha = 0.94;
      } else if (someHovered) {
        alpha *= 0.42;
      }
      if (glowIntensity > 0) {
        alpha = Math.min(1, alpha + 0.48 * glowIntensity);
      }

      ctx.save();
      ctx.beginPath();
      // Draw from anchor out toward the star so stroke-dash extends outward from the sheet.
      ctx.moveTo(fil.toX, fil.toY);
      ctx.quadraticCurveTo(fil.ctrlX, fil.ctrlY, fil.fromX, fil.fromY);
      if (drawProgress < 0.999) {
        const drawn = fil.length * drawProgress;
        ctx.setLineDash([drawn, fil.length + 12]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = baseColor;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = isHovered ? 1.6 : 1 + glowIntensity * 1.4;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();

      // Single light pulse traveling from star (u=0) toward sheet anchor (u=1).
      if (pulseU !== null) {
        this.drawPulse(ctx, fil, pulseU, this.pulseColor(fil.kind, pal), pal.isDark);
      }
      if (glowIntensity > 0 && glowStart !== undefined) {
        const gPulseU = easeOutCubic(clamp((now - glowStart) / LEARNED_GLOW_MS, 0, 1));
        this.drawPulse(ctx, fil, gPulseU, pal.pulseLearned, pal.isDark);
      }
    }

    // 2. Open note anchor star at the sheet edge
    if (this.layout.anchor) {
      const a = this.layout.anchor;
      const anchorTwinkle = allowMotion ? 1 + 0.1 * Math.sin((now / 4800) * Math.PI * 2) : 1;
      this.drawHeroStar(ctx, a.x, a.y, a.radius, pal, anchorTwinkle);
    }

    // 3. Related memory stars + 12 px Geist labels
    for (const star of this.layout.stars) {
      const isHovered = this.hoveredId === star.id;
      const someHovered = this.hoveredId !== null;
      const glowStart = allowMotion ? this.learnedGlow.get(star.id) : undefined;
      let glowIntensity = 0;
      if (glowStart !== undefined) {
        const elapsed = now - glowStart;
        if (elapsed >= 0 && elapsed < LEARNED_GLOW_MS) {
          glowIntensity = elapsed < 180 ? elapsed / 180 : 1 - (elapsed - 180) / (LEARNED_GLOW_MS - 180);
        }
      }

      const twinkle = allowMotion
        ? 1 + 0.15 * Math.sin((now / star.twinklePeriodMs) * Math.PI * 2 + star.twinklePhase)
        : 1;
      let baseAlpha = someHovered && !isHovered ? 0.48 : 0.92;
      baseAlpha = clamp(baseAlpha * twinkle, 0.25, 1);

      const starColor = glowIntensity > 0 ? pal.learned : this.filamentColor(star.kind, pal);
      const r = isHovered ? star.radius + 1.4 : star.radius;

      ctx.save();
      if (pal.isDark) {
        // Soft atmospheric halo in Night mode.
        const haloR = r * (isHovered || glowIntensity > 0 ? 3.2 : 2.3);
        const halo = ctx.createRadialGradient(star.x, star.y, 0, star.x, star.y, haloR);
        halo.addColorStop(0, starColor);
        halo.addColorStop(1, "rgba(6, 10, 20, 0)");
        ctx.globalAlpha = (isHovered ? 0.55 : 0.28 + glowIntensity * 0.45) * twinkle;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(star.x, star.y, haloR, 0, Math.PI * 2);
        ctx.fill();
      } else if (isHovered || glowIntensity > 0) {
        // Crisp ink compass ring in Star Atlas mode.
        ctx.strokeStyle = starColor;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(star.x, star.y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = starColor;
      ctx.beginPath();
      ctx.arc(star.x, star.y, r, 0, Math.PI * 2);
      ctx.fill();

      // Bright inner pinpoint in Night mode for starlight precision.
      if (pal.isDark && r >= 4) {
        ctx.fillStyle = "#F5F8FF";
        ctx.globalAlpha = clamp(0.65 * baseAlpha, 0, 1);
        ctx.beginPath();
        ctx.arc(star.x, star.y, Math.max(1.2, r * 0.36), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Label in Geist 12 px beside (or cleanly below) each star
      const label = truncateGraphLabel(star.title, star.labelAlign === "below" ? 16 : 20);
      ctx.save();
      ctx.font = `${isHovered ? 500 : 400} 12px "Geist", system-ui, sans-serif`;
      let lx: number;
      let ly: number;
      if (star.labelAlign === "right") {
        lx = star.x + r + 7;
        ly = star.y + 4;
        ctx.textAlign = "left";
      } else if (star.labelAlign === "left") {
        lx = star.x - (r + 7);
        ly = star.y + 4;
        ctx.textAlign = "right";
      } else {
        const measured = ctx.measureText(label).width;
        const half = measured / 2;
        const sheetRight = this.layout.anchor ? this.layout.anchor.x + 8 : 10;
        lx = clamp(star.x, Math.min(sheetRight + half, this.width - half - 8), this.width - half - 8);
        ly = star.y + r + 14;
        if (ly > this.height - 8) {
          ly = star.y - r - 7;
        }
        ctx.textAlign = "center";
      }
      ctx.textBaseline = "alphabetic";
      ctx.globalAlpha = isHovered ? 1 : someHovered ? 0.45 : 0.88;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeStyle = pal.labelHalo;
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = isHovered ? pal.labelActive : pal.labelText;
      ctx.fillText(label, lx, ly);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawHeroStar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    pal: SkyPalette,
    twinkle: number,
  ): void {
    ctx.save();
    if (pal.isDark) {
      const halo = ctx.createRadialGradient(x, y, 0, x, y, r * 3.6);
      halo.addColorStop(0, pal.anchorGlow);
      halo.addColorStop(1, "rgba(6, 10, 20, 0)");
      ctx.globalAlpha = clamp(twinkle, 0.7, 1);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, r * 3.6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = pal.anchorCore;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, r + 4.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalAlpha = clamp(0.95 * twinkle, 0.65, 1);
    ctx.fillStyle = pal.anchorCore;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();

    if (pal.isDark) {
      ctx.fillStyle = "#FFF6DF";
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.5, r * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawPulse(
    ctx: CanvasRenderingContext2D,
    fil: SkyFilament,
    u: number,
    color: string,
    isDark: boolean,
  ): void {
    const head = quadPoint(fil.fromX, fil.fromY, fil.ctrlX, fil.ctrlY, fil.toX, fil.toY, u);
    const fade = u < 0.12 ? u / 0.12 : u > 0.85 ? (1 - u) / 0.15 : 1;

    ctx.save();
    ctx.fillStyle = color;
    // Soft subtle tail dots behind the pulse bead.
    for (let step = 1; step <= 2; step += 1) {
      const tu = Math.max(0, u - step * 0.045);
      const tail = quadPoint(fil.fromX, fil.fromY, fil.ctrlX, fil.ctrlY, fil.toX, fil.toY, tu);
      ctx.globalAlpha = clamp(fade * (0.48 - step * 0.16), 0, 1);
      ctx.beginPath();
      ctx.arc(tail.x, tail.y, Math.max(1.1, 2.4 - step * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }

    if (isDark) {
      const glow = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 8);
      glow.addColorStop(0, color);
      glow.addColorStop(1, "rgba(6, 10, 20, 0)");
      ctx.globalAlpha = clamp(fade * 0.72, 0, 1);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = clamp(fade, 0, 1);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
