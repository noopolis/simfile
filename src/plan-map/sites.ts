import type { Bounds } from "./faces.js";
import {
  boxCorners, hashNumbers, polygonsOverlap, seededRandom, segmentPolygonDistance,
  type Box, type Point, type Segment,
} from "./geometry.js";

/** A segment buildings keep clear of by `clearance` metres: a street edge, a path, a track. */
interface Keepout extends Segment {
  readonly clearance: number;
}

const CELL = 12;

/**
 * Where a building may stand: inside the frame, clear of every street, path
 * and track by their clearances, off every plaza and apart from every
 * building already placed. A uniform grid keeps each check local, so a large
 * city builds in about the time a small one does.
 */
export class BuildingSites {
  private readonly cells = new Map<string, { boxes: Point[][]; keepouts: Keepout[] }>();
  private readonly plazas: Point[][] = [];

  constructor(private readonly frame: Bounds) {}

  private cell(cx: number, cy: number) {
    const key = `${cx},${cy}`;
    let found = this.cells.get(key);
    if (!found) {
      found = { boxes: [], keepouts: [] };
      this.cells.set(key, found);
    }
    return found;
  }

  private span(minX: number, minY: number, maxX: number, maxY: number, visit: (cx: number, cy: number) => void): void {
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy += 1) visit(cx, cy);
    }
  }

  keepClear(segment: Segment, clearance: number): void {
    const keepout = { ...segment, clearance };
    this.span(Math.min(segment.a[0], segment.b[0]) - clearance, Math.min(segment.a[1], segment.b[1]) - clearance,
      Math.max(segment.a[0], segment.b[0]) + clearance, Math.max(segment.a[1], segment.b[1]) + clearance,
      (cx, cy) => this.cell(cx, cy).keepouts.push(keepout));
  }

  keepPlaza(corners: Point[]): void {
    this.plazas.push(corners);
  }

  fits(box: Box, gap = 0.8): boolean {
    const corners = boxCorners(box);
    const inset = 1;
    if (corners.some(([x, y]) => x < this.frame.minX + inset || x > this.frame.maxX - inset
      || y < this.frame.minY + inset || y > this.frame.maxY - inset)) return false;
    if (this.plazas.some((plaza) => polygonsOverlap(plaza, corners, 1))) return false;
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    let ok = true;
    const seen = new Set<Keepout | Point[]>();
    this.span(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (cx, cy) => {
      if (!ok) return;
      const cell = this.cells.get(`${cx},${cy}`);
      if (!cell) return;
      for (const keepout of cell.keepouts) {
        if (seen.has(keepout)) continue;
        seen.add(keepout);
        if (segmentPolygonDistance(keepout, corners) < keepout.clearance) {
          ok = false;
          return;
        }
      }
      for (const other of cell.boxes) {
        if (seen.has(other)) continue;
        seen.add(other);
        if (polygonsOverlap(other, corners, gap)) {
          ok = false;
          return;
        }
      }
    });
    return ok;
  }

  add(box: Box): void {
    const corners = boxCorners(box);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    this.span(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (cx, cy) => this.cell(cx, cy).boxes.push(corners));
  }
}

/** Sidewalk between a street's edge and the building line, in metres. */
export const SIDEWALK = 1.2;
/** The most generic buildings one map draws, so a huge network stays light. */
export const fillerLimit = 6000;

/**
 * Generic buildings lining the streets, the way a city plan shows a built-up
 * block: each side of each street, a front row facing it and a second row
 * behind, with seeded frontages and depths so the same map always draws the
 * same city. They are decoration only and are never hit-tested.
 */
export const lineStreets = (
  streets: ReadonlyArray<Segment & { readonly width: number }>,
  sites: BuildingSites,
  seed: readonly number[],
): Box[] => {
  const random = seededRandom(hashNumbers(seed));
  const placed: Box[] = [];
  for (const row of [0, 1, 2]) {
    for (const street of streets) {
      const dx = street.b[0] - street.a[0];
      const dy = street.b[1] - street.a[1];
      const length = Math.hypot(dx, dy);
      if (length < 6) continue;
      const ux = dx / length;
      const uy = dy / length;
      const angle = Math.atan2(uy, ux);
      for (const side of [1, -1]) {
        // One building depth per row of a street side, as a terrace has, with a little play.
        const rowDepth = 7.5 + random() * 3.5;
        let t = street.width / 2 + random() * 1.5;
        while (t < length - 1 && placed.length < fillerLimit) {
          const frontage = 4.5 + random() * 5;
          const depth = rowDepth + (random() - 0.5) * 1.2;
          const offset = street.width / 2 + SIDEWALK + 0.3 + row * 12 + depth / 2;
          const along = t + frontage / 2;
          const box: Box = {
            angle,
            cx: street.a[0] + ux * along - uy * side * offset,
            cy: street.a[1] + uy * along + ux * side * offset,
            halfH: depth / 2,
            halfW: frontage / 2,
          };
          if (random() > [0.02, 0.06, 0.25][row]! && sites.fits(box, 0.2)) {
            sites.add(box);
            placed.push(box);
          }
          t += frontage + 0.3 + random() * 0.4;
        }
      }
    }
  }
  return placed;
};
