// Pure math for the galaxy graph view: a deterministic 3D orbit layout,
// a perspective projection and nearest-star picking. No DOM, no imports,
// so Node can load it straight from the tests.

export interface GalaxyNodeInput {
  id: number;
  title: string;
  uses: number;
}

export interface GalaxyEdgeInput {
  a: number;
  b: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Ring {
  radius: number;
  /** Tilt of the ring's plane about the x axis, in radians. */
  tilt: number;
  /** Rotation of the tilted ring about the y axis, in radians. */
  turn: number;
}

export interface Star extends GalaxyNodeInput {
  ring: number;
  degree: number;
  pos: Vec3;
}

export interface GalaxyLayout {
  stars: Star[];
  rings: Ring[];
  byId: Map<number, Star>;
}

const BASE_RADIUS = 100;
const RING_STEP = 0.55;
const RING_TILTS = [0.1, -0.14, 0.18, -0.08];
const RING_TURNS = [0, 1.1, 2.3, 3.6];

/** Mulberry32: a small seeded generator, so a seed always gives the same sequence. */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function ringCount(n: number): number {
  if (n === 0) return 0;
  return Math.min(4, Math.max(Math.min(3, n), Math.ceil(n / 12)));
}

/** Places a point given in a ring's own plane (y up) into world space. */
export function placeOnRing(ring: Ring, local: Vec3): Vec3 {
  const cosT = Math.cos(ring.tilt);
  const sinT = Math.sin(ring.tilt);
  const y1 = local.y * cosT - local.z * sinT;
  const z1 = local.y * sinT + local.z * cosT;
  const cosR = Math.cos(ring.turn);
  const sinR = Math.sin(ring.turn);
  return {
    x: local.x * cosR + z1 * sinR,
    y: y1,
    z: -local.x * sinR + z1 * cosR,
  };
}

/** Lays notes out on 3 to 4 tilted orbit rings; the most-linked notes take the inner ring. */
export function layoutGalaxy(
  nodes: readonly GalaxyNodeInput[],
  edges: readonly GalaxyEdgeInput[],
): GalaxyLayout {
  // Degree counts distinct linked notes: a linked and a learned edge to the same note are one link.
  const neighbours = new Map<number, Set<number>>();
  const link = (u: number, v: number) => {
    const set = neighbours.get(u) ?? new Set<number>();
    set.add(v);
    neighbours.set(u, set);
  };
  for (const e of edges) {
    if (e.a === e.b) continue;
    link(e.a, e.b);
    link(e.b, e.a);
  }
  const degree = new Map<number, number>();
  for (const [id, set] of neighbours) degree.set(id, set.size);

  const ranked = [...nodes].sort(
    (p, q) =>
      (degree.get(q.id) ?? 0) - (degree.get(p.id) ?? 0) || q.uses - p.uses || p.id - q.id,
  );

  const count = ringCount(ranked.length);
  const rings: Ring[] = [];
  for (let i = 0; i < count; i += 1) {
    rings.push({
      radius: BASE_RADIUS * (1 + RING_STEP * i),
      tilt: RING_TILTS[i],
      turn: RING_TURNS[i],
    });
  }

  // Outer rings are longer, so they take a share of notes in proportion to their radius.
  const totalRadius = rings.reduce((sum, r) => sum + r.radius, 0);
  const members: GalaxyNodeInput[][] = rings.map(() => []);
  let cursor = 0;
  for (let i = 0; i < count; i += 1) {
    const take =
      i === count - 1
        ? ranked.length - cursor
        : Math.max(1, Math.round((ranked.length * rings[i].radius) / totalRadius));
    members[i] = ranked.slice(cursor, cursor + take);
    cursor += take;
  }

  const stars: Star[] = [];
  members.forEach((group, ringIndex) => {
    const ring = rings[ringIndex];
    // Order within a ring by a hash of the id, then space evenly with jitter, so stars never stack.
    const keyed = group
      .map((node) => ({ node, rand: seededRandom(node.id * 2654435761) }))
      .map((entry) => ({ ...entry, key: entry.rand() }))
      .sort((p, q) => p.key - q.key || p.node.id - q.node.id);
    const k = keyed.length;
    const phase = ringIndex * 0.7;
    keyed.forEach(({ node, rand }, i) => {
      const angle = phase + ((i + 0.5 + 0.6 * (rand() - 0.5)) / k) * Math.PI * 2;
      const r = ring.radius * (1 + 0.08 * (rand() - 0.5));
      const lift = ring.radius * 0.04 * (rand() - 0.5);
      const pos = placeOnRing(ring, { x: r * Math.cos(angle), y: lift, z: r * Math.sin(angle) });
      stars.push({ ...node, ring: ringIndex, degree: degree.get(node.id) ?? 0, pos });
    });
  });

  return { stars, rings, byId: new Map(stars.map((s) => [s.id, s])) };
}

/** The note that shoots rays when nothing is hovered: the most-linked, then most-used, then lowest id. */
export function defaultHubId(layout: GalaxyLayout): number | null {
  let best: Star | null = null;
  for (const s of layout.stars) {
    if (
      !best ||
      s.degree > best.degree ||
      (s.degree === best.degree && (s.uses > best.uses || (s.uses === best.uses && s.id < best.id)))
    ) {
      best = s;
    }
  }
  return best ? best.id : null;
}

export interface Camera {
  /** Turn about the vertical axis, in radians (drag left and right). */
  yaw: number;
  /** Tilt toward looking down, in radians (drag up and down). */
  pitch: number;
  distance: number;
  zoom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface Projected {
  x: number;
  y: number;
  /** Distance in front of the camera; smaller is nearer. */
  depth: number;
  /** Screen pixels per world unit at this depth. */
  scale: number;
}

const NEAR_PLANE = 1;

/** Perspective projection to CSS pixels; null for points at or behind the near plane. */
export function project(p: Vec3, cam: Camera, view: Viewport): Projected | null {
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const x1 = p.x * cosY - p.z * sinY;
  const z1 = p.x * sinY + p.z * cosY;
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);
  const y2 = p.y * cosP + z1 * sinP;
  const z2 = -p.y * sinP + z1 * cosP;
  const depth = z2 + cam.distance;
  if (depth <= NEAR_PLANE) return null;
  const scale = (Math.min(view.width, view.height) * cam.zoom) / depth;
  return { x: view.width / 2 + x1 * scale, y: view.height / 2 - y2 * scale, depth, scale };
}

export interface PickTarget {
  id: number;
  x: number;
  y: number;
  depth: number;
  r: number;
}

/** Overlap within this many pixels counts as a tie, and the nearer star wins it. */
const PICK_TIE_PX = 2;

/** The star under the pointer: nearest on screen within reach, nearer in depth on a tie. */
export function pickStar(
  targets: readonly PickTarget[],
  px: number,
  py: number,
  reach: number,
): number | null {
  let best: PickTarget | null = null;
  let bestDist = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - px, t.y - py);
    if (d > Math.max(reach, t.r)) continue;
    const clearlyCloser = d < bestDist - PICK_TIE_PX;
    const tieButNearer = Math.abs(d - bestDist) <= PICK_TIE_PX && best !== null && t.depth < best.depth;
    if (best === null || clearlyCloser || tieButNearer) {
      best = t;
      bestDist = d;
    }
  }
  return best ? best.id : null;
}
