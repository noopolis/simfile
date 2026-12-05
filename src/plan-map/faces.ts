import { segmentCrossing, signedArea, type Point, type Segment } from "./geometry.js";

export interface PlanarGraph {
  readonly edges: ReadonlyArray<readonly [number, number]>;
  readonly points: readonly Point[];
}

export interface Bounds {
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
}

const keyOf = (p: Point): string => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;

/**
 * Builds a planar graph from segments: endpoints at the same spot become one
 * node and segments that cross or touch mid-way are split where they meet,
 * so every face the streets enclose is closed.
 */
export const planarGraph = (segments: readonly Segment[]): PlanarGraph => {
  const cuts = segments.map(() => [0, 1]);
  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i + 1; j < segments.length; j += 1) {
      const u = segmentCrossing(segments[i]!, segments[j]!);
      if (u === undefined) continue;
      cuts[i]!.push(u);
      const v = segmentCrossing(segments[j]!, segments[i]!);
      if (v !== undefined) cuts[j]!.push(v);
    }
  }
  const points: Point[] = [];
  const index = new Map<string, number>();
  const node = (p: Point): number => {
    const key = keyOf(p);
    let found = index.get(key);
    if (found === undefined) {
      found = points.length;
      points.push(p);
      index.set(key, found);
    }
    return found;
  };
  const edges = new Map<string, readonly [number, number]>();
  segments.forEach((segment, i) => {
    const fractions = [...new Set(cuts[i])].sort((a, b) => a - b);
    const along = fractions.map((t) => node([
      segment.a[0] + (segment.b[0] - segment.a[0]) * t,
      segment.a[1] + (segment.b[1] - segment.a[1]) * t,
    ]));
    for (let k = 1; k < along.length; k += 1) {
      const a = along[k - 1]!;
      const b = along[k]!;
      if (a === b) continue;
      edges.set(a < b ? `${a}:${b}` : `${b}:${a}`, a < b ? [a, b] : [b, a]);
    }
  });
  return { edges: [...edges.values()], points };
};

/**
 * The bounded faces of a planar graph, each a ring of points with positive
 * shoelace area (clockwise on a y-down map). Each half-edge is walked once,
 * turning to the first edge clockwise from the one it arrived on, so a dead
 * end folds back on itself and never closes a face of its own.
 */
export const boundedFaces = (graph: PlanarGraph, minArea = 1e-6): Point[][] => {
  const around = graph.points.map(() => [] as number[]);
  for (const [a, b] of graph.edges) {
    around[a]!.push(b);
    around[b]!.push(a);
  }
  const angle = (from: number, to: number) =>
    Math.atan2(graph.points[to]![1] - graph.points[from]![1], graph.points[to]![0] - graph.points[from]![0]);
  around.forEach((list, from) => list.sort((p, q) => angle(from, p) - angle(from, q)));
  const used = new Set<string>();
  const faces: Point[][] = [];
  for (const [a, b] of graph.edges) {
    for (const [start, next] of [[a, b], [b, a]] as const) {
      if (used.has(`${start}>${next}`)) continue;
      const ring: number[] = [];
      let u = start;
      let v = next;
      while (!used.has(`${u}>${v}`)) {
        used.add(`${u}>${v}`);
        ring.push(u);
        const list = around[v]!;
        const back = list.indexOf(u);
        const w = list[(back - 1 + list.length) % list.length]!;
        u = v;
        v = w;
      }
      const points = ring.map((i) => graph.points[i]!);
      if (signedArea(points) > minArea) faces.push(points);
    }
  }
  return faces;
};

/**
 * City blocks: the faces the street centre lines enclose, plus the frame
 * around the map so land between the outermost streets is a block too.
 * Each block is later shown inset by half its streets' width and a sidewalk.
 */
export const deriveBlocks = (streets: readonly Segment[], frame: Bounds, minArea = 4): Point[][] => {
  const corners: Point[] = [[frame.minX, frame.minY], [frame.maxX, frame.minY], [frame.maxX, frame.maxY], [frame.minX, frame.maxY]];
  const edges = corners.map((a, i) => ({ a, b: corners[(i + 1) % 4]! }));
  return boundedFaces(planarGraph([...streets, ...edges]), minArea);
};
