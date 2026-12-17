import test from "node:test";
import assert from "node:assert/strict";
import { defaultHubId, layoutGalaxy, pickStar, project } from "../src/galaxy.ts";

function sample(count) {
  const nodes = [];
  const edges = [];
  for (let i = 1; i <= count; i += 1) {
    nodes.push({ id: i * 7, title: `Note ${i}`, uses: (i * 5) % 11 });
  }
  // Node 7 links to everything: the hub.
  for (let i = 2; i <= count; i += 1) edges.push({ a: 7, b: i * 7 });
  for (let i = 2; i < count; i += 3) edges.push({ a: i * 7, b: (i + 1) * 7 });
  return { nodes, edges };
}

function positionsById(layout) {
  return new Map(layout.stars.map((s) => [s.id, s.pos]));
}

test("layout depends on note ids, not on input order", () => {
  const { nodes, edges } = sample(40);
  const a = positionsById(layoutGalaxy(nodes, edges));
  const shuffled = [...nodes].reverse();
  const b = positionsById(layoutGalaxy(shuffled, [...edges].reverse()));
  assert.equal(a.size, 40);
  for (const [id, p] of a) {
    assert.deepEqual(b.get(id), p);
  }
});

test("3 rings up to 36 notes, 4 rings above that", () => {
  assert.equal(layoutGalaxy(sample(30).nodes, sample(30).edges).rings.length, 3);
  assert.equal(layoutGalaxy(sample(120).nodes, sample(120).edges).rings.length, 4);
  assert.equal(layoutGalaxy([], []).rings.length, 0);
  assert.equal(layoutGalaxy(sample(1).nodes, []).rings.length, 1);
});

test("every star sits near its ring's radius", () => {
  const layout = layoutGalaxy(sample(60).nodes, sample(60).edges);
  for (const star of layout.stars) {
    const ring = layout.rings[star.ring];
    const r = Math.hypot(star.pos.x, star.pos.y, star.pos.z);
    assert.ok(Math.abs(r - ring.radius) / ring.radius < 0.12, `star ${star.id} off its ring`);
  }
});

test("the most-linked note sits on the inner ring and is the default hub", () => {
  const { nodes, edges } = sample(50);
  const layout = layoutGalaxy(nodes, edges);
  assert.equal(layout.byId.get(7).ring, 0);
  assert.equal(defaultHubId(layout), 7);
  assert.equal(defaultHubId(layoutGalaxy([], [])), null);
});

test("no two stars share a spot", () => {
  const layout = layoutGalaxy(sample(120).nodes, sample(120).edges);
  const pts = layout.stars.map((s) => s.pos);
  let min = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 1; j < pts.length; j += 1) {
      min = Math.min(min, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y, pts[i].z - pts[j].z));
    }
  }
  assert.ok(min > 2, `closest pair ${min.toFixed(2)} apart`);
});

const view = { width: 1000, height: 800 };
const cam = { yaw: 0, pitch: 0.3, distance: 400, zoom: 1 };

test("the origin projects to the centre of the view", () => {
  const p = project({ x: 0, y: 0, z: 0 }, cam, view);
  assert.ok(p);
  assert.ok(Math.abs(p.x - 500) < 1e-9 && Math.abs(p.y - 400) < 1e-9);
});

test("looking down, the far side of a ring draws above the near side", () => {
  const far = project({ x: 0, y: 0, z: 100 }, cam, view);
  const near = project({ x: 0, y: 0, z: -100 }, cam, view);
  assert.ok(far.y < 400 && near.y > 400);
  assert.ok(near.scale > far.scale, "nearer points draw bigger");
  assert.ok(near.depth < far.depth);
});

test("points at or behind the camera are culled, not mirrored", () => {
  const straightCam = { yaw: 0, pitch: 0, distance: 400, zoom: 1 };
  assert.equal(project({ x: 10, y: 0, z: -400 }, straightCam, view), null);
  assert.equal(project({ x: 10, y: 0, z: -900 }, straightCam, view), null);
});

test("zoom scales distances from the centre", () => {
  const a = project({ x: 50, y: 0, z: 0 }, cam, view);
  const b = project({ x: 50, y: 0, z: 0 }, { ...cam, zoom: 2 }, view);
  assert.ok(Math.abs((b.x - 500) - 2 * (a.x - 500)) < 1e-9);
});

test("picking returns the nearest star within reach, else null", () => {
  const pts = [
    { id: 1, x: 100, y: 100, depth: 300, r: 3 },
    { id: 2, x: 130, y: 100, depth: 300, r: 3 },
  ];
  assert.equal(pickStar(pts, 104, 101, 12), 1);
  assert.equal(pickStar(pts, 125, 100, 12), 2);
  assert.equal(pickStar(pts, 300, 300, 12), null);
  assert.equal(pickStar([], 0, 0, 12), null);
});

test("when two stars overlap on screen, the nearer one is picked", () => {
  const pts = [
    { id: 1, x: 200, y: 200, depth: 500, r: 3 },
    { id: 2, x: 200.5, y: 200, depth: 250, r: 3 },
  ];
  assert.equal(pickStar(pts, 200, 200, 12), 2);
  assert.equal(pickStar([...pts].reverse(), 200, 200, 12), 2);
});

test("a linked and a learned edge between the same notes count as one link", () => {
  const nodes = [
    { id: 1, title: "A", uses: 1 },
    { id: 2, title: "B", uses: 1 },
    { id: 3, title: "C", uses: 1 },
  ];
  const edges = [
    { a: 1, b: 2 },
    { a: 2, b: 1 },
    { a: 1, b: 3 },
  ];
  const layout = layoutGalaxy(nodes, edges);
  assert.equal(layout.byId.get(1).degree, 2);
  assert.equal(layout.byId.get(2).degree, 1);
});
