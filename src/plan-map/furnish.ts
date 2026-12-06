import { segmentPolygonDistance, type Point, type Segment } from "./geometry.js";
import type { PlaceUse, PlanRoom, Rect } from "./floorplan.js";

export type PlanItemKind = "tree";

/** Ground cover in plan coordinates; a tree is the circle inside its rect. A building holds no furniture: a world declares none, so none is guessed. */
export interface PlanItem {
  readonly kind: PlanItemKind;
  readonly rect: Rect;
  readonly room: string;
}

const eps = 1e-6;
const box = (x0: number, y0: number, x1: number, y1: number): Rect => ({ x0, x1, y0, y1 });
const corners = (r: Rect): Point[] => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
const overlaps = (a: Rect, b: Rect, gap = 0): boolean =>
  a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

/** Open ground: a tree at each corner of a square, kept clear of the paths across it. */
const groundItems = (use: PlaceUse, width: number, depth: number): Array<[PlanItemKind, Rect]> =>
  use === "square"
    ? ([[2.5, 2.5], [width - 2.5, 2.5], [2.5, depth - 2.5], [width - 2.5, depth - 2.5]] as const).map(([x, y]) => ["tree", box(x - 1.4, y - 1.4, x + 1.4, y + 1.4)])
    : [];

/**
 * The items of a plan: none inside a building; on open ground, trees clear of
 * the paths across it.
 */
export const furnish = (
  use: PlaceUse,
  rooms: readonly PlanRoom[],
  width: number,
  depth: number,
  clear: readonly Segment[],
  doors: ReadonlyArray<{ readonly at: Point; readonly width: number }> = [],
): PlanItem[] => {
  const placed: PlanItem[] = [];
  const candidates: Array<[PlanItemKind, Rect, string]> = [];
  for (const room of rooms) {
    if (room.id === "ground") for (const [kind, rect] of groundItems(use, width, depth)) candidates.push([kind, rect, room.id]);
  }
  for (const [kind, rect, roomId] of candidates) {
    const room = rooms.find((candidate) => candidate.id === roomId)!.rect;
    if (rect.x0 < room.x0 - eps || rect.x1 > room.x1 + eps || rect.y0 < room.y0 - eps || rect.y1 > room.y1 + eps) continue;
    if (doors.some((door) => overlaps(rect, box(door.at[0], door.at[1], door.at[0], door.at[1]), door.width / 2 + 0.6))) continue;
    if (clear.some((segment) => segmentPolygonDistance(segment, corners(rect)) < 1)) continue;
    if (placed.some((item) => overlaps(item.rect, rect, 0.1))) continue;
    placed.push({ kind, rect, room: roomId });
  }
  return placed;
};
