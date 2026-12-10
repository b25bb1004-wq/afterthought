// Pure helpers for "Comes to mind" chips.
// Zero DOM access; safe to run directly in Node unit tests.

import type { Reason } from "./types";

export const MAX_VISIBLE_CHIPS = 8;
export const CHIP_ENTRY_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";

export type TintStep = 1 | 2 | 3 | 4;

export interface TruncatedChips<T> {
  visible: T[];
  hiddenCount: number;
  hasMore: boolean;
}

/**
 * Formats a single Reason into the concise chip label shown after the title dot.
 */
export function formatChipReason(reason: Reason): string {
  switch (reason.kind) {
    case "used_together": {
      const count =
        typeof reason.count === "number" && Number.isFinite(reason.count) && reason.count > 0
          ? Math.round(reason.count)
          : 1;
      return `used together ${count}x`;
    }
    case "linked":
      return "linked";
    case "via": {
      const viaTitle = reason.with_title?.trim();
      return viaTitle ? `via ${viaTitle}` : "via another note";
    }
    case "matches_search":
      return "matches search";
    default: {
      const fallback = reason.with_title?.trim();
      return fallback || "related";
    }
  }
}

/**
 * Picks the highest-signal reason for a chip: learned co-use first, then explicit link,
 * then multi-hop bridge, then search match.
 */
export function pickPrimaryChipReason(reasons: ReadonlyArray<Reason>): string | null {
  if (reasons.length === 0) return null;
  const order = ["used_together", "linked", "via", "matches_search"] as const;
  for (const kind of order) {
    const match = reasons.find((r) => r.kind === kind);
    if (match) {
      return formatChipReason(match);
    }
  }
  return formatChipReason(reasons[0]);
}

/**
 * Normalizes a raw activation score against the top suggestion's activation into [0, 1].
 */
export function normalizeActivation(activation: number, maxActivation: number): number {
  if (
    !Number.isFinite(activation) ||
    activation <= 0 ||
    !Number.isFinite(maxActivation) ||
    maxActivation <= 0
  ) {
    return 0;
  }
  return Math.min(1, Math.max(0, activation / maxActivation));
}

/**
 * Maps a normalized activation value in [0, 1] monotonically to 4 tint steps (1..4).
 * Values outside [0, 1] clamp cleanly to 1 (below 0 / NaN) or 4 (above 1).
 */
export function activationToTintStep(activation: number): TintStep {
  if (Number.isNaN(activation) || activation <= 0) {
    return 1;
  }
  if (activation >= 1) {
    return 4;
  }
  if (activation < 0.25) return 1;
  if (activation < 0.5) return 2;
  if (activation < 0.75) return 3;
  return 4;
}

/**
 * Caps visible chips at `maxVisible` (default 8) unless `expanded` is true,
 * reporting how many remain for the "Show more" control.
 */
export function truncateChips<T>(
  items: ReadonlyArray<T>,
  options: { maxVisible?: number; expanded?: boolean } = {},
): TruncatedChips<T> {
  const rawLimit = options.maxVisible ?? MAX_VISIBLE_CHIPS;
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : MAX_VISIBLE_CHIPS;

  if (options.expanded || items.length <= limit) {
    return {
      visible: [...items],
      hiddenCount: 0,
      hasMore: false,
    };
  }

  return {
    visible: items.slice(0, limit),
    hiddenCount: items.length - limit,
    hasMore: true,
  };
}
