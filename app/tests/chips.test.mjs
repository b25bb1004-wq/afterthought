import test from "node:test";
import assert from "node:assert/strict";
import {
  activationToTintStep,
  formatChipReason,
  MAX_VISIBLE_CHIPS,
  normalizeActivation,
  pickPrimaryChipReason,
  truncateChips,
} from "../src/chips.ts";

test("formatChipReason produces short reason text for each Reason kind", () => {
  assert.equal(
    formatChipReason({
      kind: "used_together",
      with_id: 1,
      with_title: "Spreading activation",
      count: 6,
    }),
    "used together 6x",
  );
  assert.equal(
    formatChipReason({
      kind: "used_together",
      with_id: 1,
      with_title: "Note",
      count: null,
    }),
    "used together 1x",
  );
  assert.equal(
    formatChipReason({
      kind: "linked",
      with_id: 2,
      with_title: "Hebbian co-activation",
      count: null,
    }),
    "linked",
  );
  assert.equal(
    formatChipReason({
      kind: "via",
      with_id: 11,
      with_title: "Git co-change",
      count: null,
    }),
    "via Git co-change",
  );
  assert.equal(
    formatChipReason({
      kind: "via",
      with_id: null,
      with_title: "   ",
      count: null,
    }),
    "via another note",
  );
  assert.equal(
    formatChipReason({
      kind: "matches_search",
      with_id: null,
      with_title: null,
      count: null,
    }),
    "matches search",
  );
});

test("pickPrimaryChipReason prefers learned co-use over explicit link, via, and search", () => {
  assert.equal(pickPrimaryChipReason([]), null);
  assert.equal(
    pickPrimaryChipReason([
      { kind: "linked", with_id: 1, with_title: "Root", count: null },
      { kind: "used_together", with_id: 1, with_title: "Root", count: 6 },
    ]),
    "used together 6x",
  );
  assert.equal(
    pickPrimaryChipReason([
      { kind: "via", with_id: 3, with_title: "Bridge", count: null },
      { kind: "linked", with_id: 1, with_title: "Root", count: null },
    ]),
    "linked",
  );
  assert.equal(
    pickPrimaryChipReason([
      { kind: "matches_search", with_id: null, with_title: null, count: null },
      { kind: "via", with_id: 3, with_title: "Bridge", count: null },
    ]),
    "via Bridge",
  );
  assert.equal(
    pickPrimaryChipReason([
      { kind: "matches_search", with_id: null, with_title: null, count: null },
    ]),
    "matches search",
  );
});

test("activationToTintStep maps [0, 1] monotonically across 4 steps and clamps outside 0..1", () => {
  // Clamping below 0 and above 1
  assert.equal(activationToTintStep(-5), 1);
  assert.equal(activationToTintStep(-0.001), 1);
  assert.equal(activationToTintStep(Number.NEGATIVE_INFINITY), 1);
  assert.equal(activationToTintStep(Number.NaN), 1);
  assert.equal(activationToTintStep(1), 4);
  assert.equal(activationToTintStep(1.5), 4);
  assert.equal(activationToTintStep(Number.POSITIVE_INFINITY), 4);

  // All 4 distinct steps are reachable
  const seenSteps = new Set();
  const samples = [-0.5, 0, 0.1, 0.24, 0.25, 0.4, 0.49, 0.5, 0.65, 0.74, 0.75, 0.9, 1, 2];
  let prev = 1;
  for (const x of samples) {
    const step = activationToTintStep(x);
    assert.ok(step >= 1 && step <= 4, `step out of range for ${x}: ${step}`);
    assert.ok(step >= prev, `not monotonic at ${x}: ${prev} -> ${step}`);
    prev = step;
    seenSteps.add(step);
  }
  assert.deepEqual([...seenSteps].sort(), [1, 2, 3, 4]);

  // Helper normalization stays in [0, 1]
  assert.equal(normalizeActivation(0.25, 0.5), 0.5);
  assert.equal(normalizeActivation(0.8, 0.5), 1);
  assert.equal(normalizeActivation(-0.1, 0.5), 0);
  assert.equal(normalizeActivation(0.5, 0), 0);
});

test("truncateChips caps at 8 with a show-more count and respects expanded mode", () => {
  assert.equal(MAX_VISIBLE_CHIPS, 8);

  const empty = truncateChips([]);
  assert.deepEqual(empty, { visible: [], hiddenCount: 0, hasMore: false });

  const five = Array.from({ length: 5 }, (_, i) => i + 1);
  assert.deepEqual(truncateChips(five), {
    visible: [1, 2, 3, 4, 5],
    hiddenCount: 0,
    hasMore: false,
  });

  const exactEight = Array.from({ length: 8 }, (_, i) => i + 1);
  assert.deepEqual(truncateChips(exactEight), {
    visible: [1, 2, 3, 4, 5, 6, 7, 8],
    hiddenCount: 0,
    hasMore: false,
  });

  const eleven = Array.from({ length: 11 }, (_, i) => i + 1);
  assert.deepEqual(truncateChips(eleven), {
    visible: [1, 2, 3, 4, 5, 6, 7, 8],
    hiddenCount: 3,
    hasMore: true,
  });

  assert.deepEqual(truncateChips(eleven, { expanded: true }), {
    visible: eleven,
    hiddenCount: 0,
    hasMore: false,
  });
});
