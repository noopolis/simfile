import { distance, pointInPolygon, type Box, type Point, type Segment } from "./geometry.js";
import { floorPlan, footprintSize, placeSeed, type FloorPlan, type PlaceUse } from "./floorplan.js";
import type { BuildingSites } from "./sites.js";

/** Where a floor plan sits on the map: its centre, the outward normal of its front, and its size. */
export interface PlanFrame {
  readonly cx: number;
  readonly cy: number;
  readonly depth: number;
  readonly nx: number;
  readonly ny: number;
  readonly width: number;
}

/** A point of a plan (x along the front, y from the front inwards) on the map. */
export const framePoint = (frame: PlanFrame, p: Point): Point => {
  const along = p[0] - frame.width / 2;
  const out = frame.depth / 2 - p[1];
  return [frame.cx - frame.ny * along + frame.nx * out, frame.cy + frame.nx * along + frame.ny * out];
};

/** A map point in a plan's own coordinates. */
export const planPoint = (frame: PlanFrame, p: Point): Point => {
  const dx = p[0] - frame.cx;
  const dy = p[1] - frame.cy;
  return [-dx * frame.ny + dy * frame.nx + frame.width / 2, frame.depth / 2 - (dx * frame.nx + dy * frame.ny)];
};

const plazaReach = 12;

/** The old-style plaza: the square's spot and the network points around it, at least 14 metres across. */
export const plazaFor = (at: Point, nodes: readonly Point[]): Box => {
  const near = nodes.filter((node) => distance(node, at) <= plazaReach);
  const xs = [at[0], ...near.map((n) => n[0])];
  const ys = [at[1], ...near.map((n) => n[1])];
  const halfW = Math.max(7, (Math.max(...xs) - Math.min(...xs)) / 2 + 3);
  const halfH = Math.max(7, (Math.max(...ys) - Math.min(...ys)) / 2 + 3);
  return { angle: 0, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, halfH, halfW };
};

/**
 * A square fills the block it stands in, up to the sidewalks, when it stands
 * in one; otherwise it is a plaza around its own spot.
 */
export const squareBox = (at: Point, nodes: readonly Point[], blocks: readonly Point[][], inset: number): Box => {
  const block = blocks.find((candidate) => pointInPolygon(at, candidate));
  if (block) {
    const xs = block.map((p) => p[0]);
    const ys = block.map((p) => p[1]);
    const halfW = (Math.max(...xs) - Math.min(...xs)) / 2 - inset;
    const halfH = (Math.max(...ys) - Math.min(...ys)) / 2 - inset;
    if (halfW >= 6 && halfH >= 6) {
      return { angle: 0, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, halfH, halfW };
    }
  }
  return plazaFor(at, nodes);
};

export const insideBox = (p: Point, box: Box, pad = 0): boolean => {
  const dx = p[0] - box.cx;
  const dy = p[1] - box.cy;
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  return Math.abs(dx * c + dy * s) <= box.halfW + pad + 1e-9 && Math.abs(-dx * s + dy * c) <= box.halfH + pad + 1e-9;
};

/**
 * A building for a place: the spot nearest its door, searched on a one metre
 * grid in both street orientations, that stands clear of every street, path
 * and track. A place with no clear spot keeps a footprint on its door.
 */
export const footprintFor = (at: Point, nearestAngle: number, sites: BuildingSites, use: PlaceUse): Box => {
  const [frontage, depth] = footprintSize(use);
  let best: Box | undefined;
  let bestScore = Infinity;
  for (let ring = 0; ring <= 18; ring += 1) {
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        for (const turn of [0, Math.PI / 2]) {
          const box: Box = { angle: nearestAngle + turn, cx: at[0] + dx, cy: at[1] + dy, halfH: depth / 2, halfW: frontage / 2 };
          const score = Math.hypot(dx, dy) + turn * 0.3;
          if (score < bestScore && sites.fits(box, 1)) {
            best = box;
            bestScore = score;
          }
        }
      }
    }
    if (best && bestScore <= ring) break;
  }
  return best ?? { angle: nearestAngle, cx: at[0], cy: at[1], halfH: depth / 2, halfW: frontage / 2 };
};

/** The frame of a building whose entrance faces its door point: the box side the door is nearest. */
export const buildingFrame = (box: Box, door: Point): PlanFrame => {
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  const dx = door[0] - box.cx;
  const dy = door[1] - box.cy;
  const u = dx * c + dy * s;
  const v = -dx * s + dy * c;
  if (Math.abs(v) / box.halfH >= Math.abs(u) / box.halfW) {
    const sign = v >= 0 ? 1 : -1;
    return { cx: box.cx, cy: box.cy, depth: box.halfH * 2, nx: -s * sign, ny: c * sign, width: box.halfW * 2 };
  }
  const sign = u >= 0 ? 1 : -1;
  return { cx: box.cx, cy: box.cy, depth: box.halfW * 2, nx: c * sign, ny: s * sign, width: box.halfH * 2 };
};

/** The frame of open ground: front along its top edge, so its aisles run down the map. */
export const groundFrame = (box: Box): PlanFrame => ({ cx: box.cx, cy: box.cy, depth: box.halfH * 2, nx: 0, ny: -1, width: box.halfW * 2 });

/** The plan of a place in its frame, with the map paths that cross it kept clear. */
export const placePlan = (id: string, use: PlaceUse, frame: PlanFrame, crossing: readonly Segment[]): FloorPlan =>
  floorPlan(use, frame.width, frame.depth, placeSeed(id), crossing.map((segment) => ({ a: planPoint(frame, segment.a), b: planPoint(frame, segment.b) })));
