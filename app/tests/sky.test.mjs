import test from "node:test";
import assert from "node:assert/strict";
import {
  classifySuggestionKind,
  createSkyRng,
  generateStarDust,
  layoutSkyStars,
  SKY_MAX_STARS,
  SKY_MIN_STAR_DISTANCE,
} from "../src/sky.ts";

test("createSkyRng is deterministic for a seed and varies across seeds", () => {
  const rngA = createSkyRng(0x12345678);
  const rngB = createSkyRng(0x12345678);
  const rngC = createSkyRng(0x87654321);

  const seqA = Array.from({ length: 32 }, () => rngA());
  const seqB = Array.from({ length: 32 }, () => rngB());
  const seqC = Array.from({ length: 32 }, () => rngC());

  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of seqA) {
    assert.ok(Number.isFinite(v) && v >= 0 && v < 1, `out-of-range PRNG value: ${v}`);
  }

  const dustA = generateStarDust(800, 600, 180, 42);
  const dustB = generateStarDust(800, 600, 180, 42);
  assert.equal(dustA.length, 180);
  assert.deepEqual(dustA, dustB);
  for (const p of dustA) {
    assert.ok(p.x >= 0 && p.x <= 800 && p.y >= 0 && p.y <= 600);
    assert.ok(p.radius >= 0.5 && p.radius <= 1.2 + 1e-9);
    assert.ok(p.opacity >= 0.1 && p.opacity <= 0.35 + 1e-9);
  }
});

test("layoutSkyStars places N stars inside rect with no two closer than 24 px", () => {
  const rect = { x: 0, y: 0, width: 760, height: 640 };
  const sheetRect = { x: 28, y: 56, width: 480, height: 540 };
  const suggestions = Array.from({ length: 12 }, (_, idx) => ({
    id: 100 + idx,
    title: `Memory star ${idx + 1}`,
    activation: 1 - idx * 0.07,
    reasons: [
      {
        kind: idx % 3 === 0 ? "used_together" : idx % 3 === 1 ? "linked" : "via",
        with_id: 1,
        with_title: "Open note",
        count: idx % 3 === 0 ? idx + 2 : null,
      },
    ],
  }));

  for (const activeSheet of [null, sheetRect]) {
    const runA = layoutSkyStars(suggestions, {
      rect,
      sheetRect: activeSheet,
      openId: 1,
      openTitle: "Open note",
    });
    const runB = layoutSkyStars(suggestions, {
      rect,
      sheetRect: activeSheet,
      openId: 1,
      openTitle: "Open note",
    });

    assert.equal(runA.stars.length, 12);
    assert.deepEqual(runA.stars, runB.stars);

    for (const star of runA.stars) {
      assert.ok(Number.isFinite(star.x) && Number.isFinite(star.y));
      assert.ok(
        star.x >= rect.x && star.x <= rect.x + rect.width,
        `star ${star.id} x=${star.x} outside rect`,
      );
      assert.ok(
        star.y >= rect.y && star.y <= rect.y + rect.height,
        `star ${star.id} y=${star.y} outside rect`,
      );
      assert.ok(
        star.radius >= 3 && star.radius <= 9,
        `star ${star.id} radius=${star.radius} outside [3, 9]`,
      );
      assert.ok(
        star.twinklePeriodMs >= 4000 && star.twinklePeriodMs <= 7000,
        `twinklePeriodMs=${star.twinklePeriodMs} outside [4000, 7000]`,
      );
    }

    for (let i = 0; i < runA.stars.length; i += 1) {
      for (let j = i + 1; j < runA.stars.length; j += 1) {
        const a = runA.stars[i];
        const b = runA.stars[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        assert.ok(
          dist >= SKY_MIN_STAR_DISTANCE,
          `stars ${a.id} and ${b.id} too close: ${dist.toFixed(2)}px < ${SKY_MIN_STAR_DISTANCE}px`,
        );
      }
    }
  }

  // Caps at SKY_MAX_STARS (12) when given more.
  const many = Array.from({ length: 18 }, (_, i) => ({
    id: 200 + i,
    title: `Star ${i}`,
    activation: 1 / (i + 1),
    reasons: [],
  }));
  const capped = layoutSkyStars(many, { rect, openId: 1 });
  assert.equal(capped.stars.length, SKY_MAX_STARS);
  assert.equal(capped.filaments.length, SKY_MAX_STARS);
});

test("filament list matches suggestions (one per suggestion, colour class by reason kind)", () => {
  const suggestions = [
    {
      id: 10,
      title: "Co-used note",
      activation: 0.9,
      reasons: [
        { kind: "linked", with_id: 1, with_title: "Root", count: null },
        { kind: "used_together", with_id: 1, with_title: "Root", count: 4 },
      ],
    },
    {
      id: 20,
      title: "Linked note",
      activation: 0.7,
      reasons: [{ kind: "linked", with_id: 1, with_title: "Root", count: null }],
    },
    {
      id: 30,
      title: "Two-hop note",
      activation: 0.4,
      reasons: [{ kind: "via", with_id: 20, with_title: "Linked note", count: null }],
    },
    {
      id: 40,
      title: "Search hit",
      activation: 0.25,
      reasons: [{ kind: "matches_search", with_id: null, with_title: null, count: null }],
    },
  ];

  assert.equal(classifySuggestionKind(suggestions[0].reasons), "learned");
  assert.equal(classifySuggestionKind(suggestions[1].reasons), "linked");
  assert.equal(classifySuggestionKind(suggestions[2].reasons), "via");
  assert.equal(classifySuggestionKind(suggestions[3].reasons), "via");

  const result = layoutSkyStars(suggestions, {
    rect: { x: 0, y: 0, width: 720, height: 560 },
    openId: 1,
    openTitle: "Root",
  });

  assert.ok(result.anchor !== null);
  assert.equal(result.filaments.length, suggestions.length);
  assert.deepEqual(
    result.filaments.map((f) => ({ id: f.id, kind: f.kind, rank: f.rank })),
    [
      { id: 10, kind: "learned", rank: 0 },
      { id: 20, kind: "linked", rank: 1 },
      { id: 30, kind: "via", rank: 2 },
      { id: 40, kind: "via", rank: 3 },
    ],
  );

  for (let i = 0; i < result.filaments.length; i += 1) {
    const f = result.filaments[i];
    const s = result.stars[i];
    assert.equal(f.fromX, s.x);
    assert.equal(f.fromY, s.y);
    assert.equal(f.toX, result.anchor.x);
    assert.equal(f.toY, result.anchor.y);
    assert.ok(Number.isFinite(f.length) && f.length > 0);
  }
});
