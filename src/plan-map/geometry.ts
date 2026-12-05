/** Plan metres, top down: x to the right, y down the map (world z). */
export type Point = readonly [number, number];

export interface Segment {
  readonly a: Point;
  readonly b: Point;
}

/** An oriented rectangle: centre, half sizes along and across `angle`, in radians. */
export interface Box {
  readonly angle: number;
  readonly cx: number;
  readonly cy: number;
  readonly halfH: number;
  readonly halfW: number;
}

export const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const pointSegmentDistance = (p: Point, s: Segment): number => {
  const dx = s.b[0] - s.a[0];
  const dy = s.b[1] - s.a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / length2));
  return Math.hypot(p[0] - (s.a[0] + dx * t), p[1] - (s.a[1] + dy * t));
};

const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Where two segments cross, as the fraction along the first, or undefined when they do not. */
export const segmentCrossing = (s: Segment, t: Segment): number | undefined => {
  const rx = s.b[0] - s.a[0];
  const ry = s.b[1] - s.a[1];
  const qx = t.b[0] - t.a[0];
  const qy = t.b[1] - t.a[1];
  const denominator = rx * qy - ry * qx;
  if (Math.abs(denominator) < 1e-12) return undefined;
  const u = ((t.a[0] - s.a[0]) * qy - (t.a[1] - s.a[1]) * qx) / denominator;
  const v = ((t.a[0] - s.a[0]) * ry - (t.a[1] - s.a[1]) * rx) / denominator;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? u : undefined;
};

export const segmentDistance = (s: Segment, t: Segment): number => {
  if (segmentCrossing(s, t) !== undefined) return 0;
  return Math.min(pointSegmentDistance(s.a, t), pointSegmentDistance(s.b, t), pointSegmentDistance(t.a, s), pointSegmentDistance(t.b, s));
};

export const boxCorners = (box: Box): Point[] => {
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) =>
    [box.cx + c * u! * box.halfW - s * v! * box.halfH, box.cy + s * u! * box.halfW + c * v! * box.halfH] as Point);
};

export const pointInPolygon = (p: Point, polygon: readonly Point[]): boolean => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

/** Distance from a segment to a convex polygon's area: zero when they touch or overlap. */
export const segmentPolygonDistance = (s: Segment, polygon: readonly Point[]): number => {
  if (pointInPolygon(s.a, polygon) || pointInPolygon(s.b, polygon)) return 0;
  let best = Infinity;
  for (let i = 0; i < polygon.length; i += 1) {
    best = Math.min(best, segmentDistance(s, { a: polygon[i]!, b: polygon[(i + 1) % polygon.length]! }));
  }
  return best;
};

/** Separating-axis test for two convex polygons, each grown by `margin`. */
export const polygonsOverlap = (p: readonly Point[], q: readonly Point[], margin = 0): boolean => {
  for (const polygon of [p, q]) {
    for (let i = 0; i < polygon.length; i += 1) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = -(b[1] - a[1]) / length;
      const ny = (b[0] - a[0]) / length;
      let minP = Infinity, maxP = -Infinity, minQ = Infinity, maxQ = -Infinity;
      for (const point of p) {
        const d = point[0] * nx + point[1] * ny;
        minP = Math.min(minP, d);
        maxP = Math.max(maxP, d);
      }
      for (const point of q) {
        const d = point[0] * nx + point[1] * ny;
        minQ = Math.min(minQ, d);
        maxQ = Math.max(maxQ, d);
      }
      if (maxP + margin < minQ || maxQ + margin < minP) return false;
    }
  }
  return true;
};

/** Signed shoelace area; positive for clockwise rings on a y-down map. */
export const signedArea = (ring: readonly Point[]): number => {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
};

export const turnSign = (o: Point, a: Point, b: Point): number => Math.sign(cross(o, a, b));

/** A small deterministic generator, so the same map always draws the same city. */
export const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** A stable seed from a list of numbers. */
export const hashNumbers = (values: readonly number[]): number => {
  let hash = 2166136261;
  for (const value of values) {
    hash ^= Math.round(value * 100) | 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};
