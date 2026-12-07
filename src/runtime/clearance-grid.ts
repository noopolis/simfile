// Broad phase for the clearance sweep: a uniform grid over the ground plane that hands back every
// item whose box may touch a query box. It only ever skips items whose boxes cannot overlap, so the
// exact checks behind it decide exactly as an all-pairs loop would.

/** An axis-aligned box in the layout of `Envelope`'s bounds. */
export interface Box { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }

/** Below this many items an all-pairs loop is cheaper than building a grid. */
export const GRID_MIN_ITEMS = 24;
/** An item covering more cells than this is kept on a list every query visits. */
const MAX_CELLS = 256;
const KEY_SPAN = 1 << 21;

/** The bounds of several boxes, or undefined when there are none. */
export function unionBox(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const b of boxes) {
    // Math.min and Math.max carry NaN through, so a box with NaN stays NaN and is treated as unbounded.
    minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
    minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
    minZ = Math.min(minZ, b.minZ); maxZ = Math.max(maxZ, b.maxZ);
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/** The same strict test `overlaps` applies to two envelopes' bounds; NaN bounds never separate. */
export const boxesMayOverlap = (a: Box, b: Box): boolean =>
  !(a.maxX <= b.minX || b.maxX <= a.minX || a.maxZ <= b.minZ || b.maxZ <= a.minZ || a.maxY <= b.minY || b.maxY <= a.minY);

const finite = (b: Box): boolean =>
  Number.isFinite(b.minX) && Number.isFinite(b.maxX) && Number.isFinite(b.minZ) && Number.isFinite(b.maxZ);

/** Cells sized to twice the mean footprint of the boxes, so the grid holds whatever units a world uses. */
export class BoxGrid<T> {
  private readonly cells = new Map<number, T[]>();
  private readonly wild: T[] = [];
  private readonly cell: number;

  constructor(boxes: Iterable<Box>) {
    let sum = 0, count = 0;
    for (const b of boxes) {
      if (!finite(b)) continue;
      sum += Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
      count++;
    }
    const mean = count ? sum / count : 0;
    this.cell = mean > 0 && Number.isFinite(mean) ? 2 * mean : 1;
  }

  private range(b: Box): [number, number, number, number] | undefined {
    if (!finite(b)) return undefined;
    const x0 = Math.floor(b.minX / this.cell), x1 = Math.floor(b.maxX / this.cell);
    const z0 = Math.floor(b.minZ / this.cell), z1 = Math.floor(b.maxZ / this.cell);
    if (x0 < -KEY_SPAN || z0 < -KEY_SPAN || x1 >= KEY_SPAN || z1 >= KEY_SPAN) return undefined;
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > MAX_CELLS) return undefined;
    return [x0, x1, z0, z1];
  }

  insert(item: T, box: Box): void {
    const r = this.range(box);
    if (!r) { this.wild.push(item); return; }
    for (let x = r[0]; x <= r[1]; x++) for (let z = r[2]; z <= r[3]; z++) {
      const key = (x + KEY_SPAN) * 2 * KEY_SPAN + (z + KEY_SPAN);
      const list = this.cells.get(key);
      if (list) list.push(item); else this.cells.set(key, [item]);
    }
  }

  /** Every item inserted with a box that may overlap `box`, each once, in no set order; undefined means all. */
  near(box: Box): Set<T> | undefined {
    const r = this.range(box);
    if (!r) return undefined;
    const found = new Set<T>(this.wild);
    for (let x = r[0]; x <= r[1]; x++) for (let z = r[2]; z <= r[3]; z++) {
      const list = this.cells.get((x + KEY_SPAN) * 2 * KEY_SPAN + (z + KEY_SPAN));
      if (list) for (const item of list) found.add(item);
    }
    return found;
  }
}

/** A grid of the indexed boxes, or undefined when there are too few for one to pay. */
export function indexGrid(boxes: readonly (Box | undefined)[]): BoxGrid<number> | undefined {
  const present = boxes.filter((b): b is Box => b !== undefined);
  if (present.length < GRID_MIN_ITEMS) return undefined;
  const grid = new BoxGrid<number>(present);
  boxes.forEach((b, i) => { if (b) grid.insert(i, b); });
  return grid;
}

/**
 * The indices after `i` whose boxes may overlap box `i`, ascending, so a pairwise loop that walks them meets
 * every pair it could act on in its original order; an index without a box is never a candidate.
 */
export function laterCandidates(i: number, boxes: readonly (Box | undefined)[], grid: BoxGrid<number> | undefined): number[] {
  const own = boxes[i];
  const near = own && grid ? grid.near(own) : undefined;
  const out: number[] = [];
  if (!own || !near) {
    for (let j = i + 1; j < boxes.length; j++) if (boxes[j]) out.push(j);
    return out;
  }
  for (const j of near) if (j > i && boxesMayOverlap(own, boxes[j]!)) out.push(j);
  return out.sort((a, b) => a - b);
}
