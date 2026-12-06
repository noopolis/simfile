import { segmentPolygonDistance, type Point, type Segment } from "./geometry.js";
import type { PlaceUse, PlanRoom, Rect } from "./floorplan.js";

export type PlanItemKind = "bath" | "bed" | "bench" | "counter" | "desk" | "lawn" | "shelf" | "sofa" | "stall" | "table" | "tree";

/** A piece of furniture or ground cover in plan coordinates; a tree is the circle inside its rect. */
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

/** Which side walls of a room are outside walls of the plan, so furniture stands against them. */
const outerSide = (room: PlanRoom, width: number): "x0" | "x1" | undefined =>
  room.rect.x0 < eps ? "x0" : Math.abs(room.rect.x1 - width) < eps ? "x1" : undefined;

/** A rect `depth` deep against the room's outer side wall, `length` long, centred along it. */
const againstSide = (room: PlanRoom, width: number, depth: number, length: number, at = 0.5): Rect | undefined => {
  const side = outerSide(room, width);
  if (!side) return undefined;
  const { x0, x1, y0, y1 } = room.rect;
  const span = Math.min(length, y1 - y0 - 0.6);
  if (span <= 0.4) return undefined;
  const cy = y0 + 0.3 + span / 2 + (y1 - y0 - 0.6 - span) * at;
  return side === "x0" ? box(x0 + 0.15, cy - span / 2, x0 + 0.15 + depth, cy + span / 2) : box(x1 - 0.15 - depth, cy - span / 2, x1 - 0.15, cy + span / 2);
};

/** Rects of a size on a grid inside a room, inset from its walls. */
const grid = (r: Rect, w: number, h: number, stepX: number, stepY: number, inset: number): Rect[] => {
  const out: Rect[] = [];
  const cols = Math.max(0, Math.floor((r.x1 - r.x0 - inset * 2 - w) / stepX) + 1);
  const rows = Math.max(0, Math.floor((r.y1 - r.y0 - inset * 2 - h) / stepY) + 1);
  const offX = r.x0 + (r.x1 - r.x0 - (cols - 1) * stepX - w) / 2;
  const offY = r.y0 + (r.y1 - r.y0 - (rows - 1) * stepY - h) / 2;
  for (let i = 0; i < cols; i += 1) {
    for (let j = 0; j < rows; j += 1) out.push(box(offX + i * stepX, offY + j * stepY, offX + i * stepX + w, offY + j * stepY + h));
  }
  return out;
};

const roomFurniture = (use: PlaceUse, room: PlanRoom, width: number, random: () => number): Array<[PlanItemKind, Rect | undefined]> => {
  const r = room.rect;
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  switch (`${use}:${room.id}`) {
    case "home:living": {
      const sofa = againstSide(room, width, 0.9, 2.2);
      const inward = outerSide(room, width) === "x0" ? 1.4 : -1.4;
      const cy = sofa ? (sofa.y0 + sofa.y1) / 2 : 0;
      return [["sofa", sofa], ["table", sofa && box(sofa.x0 + inward + 0.15, cy - 0.5, sofa.x1 + inward - 0.15, cy + 0.5)]];
    }
    case "home:kitchen": return [["counter", againstSide(room, width, 0.6, h * 0.75)], ["table", box(r.x0 + w / 2 - 0.4, r.y0 + h / 2 - 0.6, r.x0 + w / 2 + 0.6, r.y0 + h / 2 + 0.6)]];
    case "home:bedroom-1":
    case "home:bedroom-2": return [["bed", againstSide(room, width, 2, 1.5 + random() * 0.3)]];
    case "home:bath": return [["bath", againstSide(room, width, 0.75, 1.7)]];
    case "library:reading": return grid(r, 1.6, 0.9, 2.8, 2.3, 1.1).map((rect) => ["table", rect]);
    case "library:stacks": {
      const rows: Array<[PlanItemKind, Rect]> = [];
      for (let x = r.x0 + 1.2; x + 0.5 <= r.x1 - 1; x += 1.9) rows.push(["shelf", box(x, r.y0 + 1.8, x + 0.5, r.y1 - 0.8)]);
      return rows;
    }
    case "library:lobby": return [["desk", againstSide(room, width, 0.7, 2.2) ?? box(r.x0 + 0.5, r.y0 + h * 0.45, r.x0 + 1.2, r.y0 + h * 0.45 + 2)]];
    case "library:office": return [["desk", againstSide(room, width, 0.7, 1.4)], ["shelf", box(r.x0 + w * 0.3, r.y1 - 0.65, r.x1 - w * 0.3, r.y1 - 0.15)]];
    case "works:office": return grid(r, 1.4, 1.5, 3.1, 2.9, 1.2).map((rect) => ["desk", rect]);
    case "works:workshop": return grid(r, 3, 0.9, 4.4, 2.6, 1.3).map((rect) => ["bench", rect]);
    case "works:meeting": return [["table", box(r.x0 + 1.4, r.y0 + h / 2 - 0.6, r.x1 - 1.4, r.y0 + h / 2 + 0.6)]];
    case "works:reception": return [["desk", againstSide(room, width, 0.7, 1.8)]];
    case "cafe:dining": return [...grid(box(r.x0, r.y0, r.x1, r.y1 - 1), 0.8, 0.8, 2, 1.9, 0.9).map((rect) => ["table", rect] as [PlanItemKind, Rect]),
      ["counter", box(r.x0 + 0.3, r.y1 - 0.7, r.x1 - 0.3, r.y1 - 0.15)]];
    case "cafe:kitchen": return [["counter", box(r.x0 + 0.3, r.y1 - 0.75, r.x1 - 0.3, r.y1 - 0.15)], ["counter", againstSide(room, width, 0.6, h * 0.6)]];
    default: return [];
  }
};

/** Open ground: stall rows either side of a central aisle, or lawns with trees, clear of the paths across it. */
const groundItems = (use: PlaceUse, width: number, depth: number, random: () => number): Array<[PlanItemKind, Rect]> => {
  const items: Array<[PlanItemKind, Rect]> = [];
  if (use === "market") {
    const aisle = 4;
    for (const [from, to] of [[1.5, width / 2 - aisle / 2], [width / 2 + aisle / 2, width - 1.5]] as const) {
      for (let y = 2; y + 2 <= depth - 2; y += 4.6) {
        for (let x = from; x + 2.6 <= to + eps; x += 3) items.push(["stall", box(x, y, x + 2.6, y + 2)]);
      }
    }
  } else if (use === "park") {
    const gap = 3;
    const lawns = [box(1.5, 1.5, width / 2 - gap / 2, depth / 2 - gap / 2), box(width / 2 + gap / 2, 1.5, width - 1.5, depth / 2 - gap / 2),
      box(1.5, depth / 2 + gap / 2, width / 2 - gap / 2, depth - 1.5), box(width / 2 + gap / 2, depth / 2 + gap / 2, width - 1.5, depth - 1.5)];
    for (const lawn of lawns) items.push(["lawn", lawn]);
    for (let x = 4; x <= width - 4; x += 5.5) {
      for (let y = 4; y <= depth - 4; y += 5.5) {
        const r = 1.4 + random() * 0.9;
        const cx = x + (random() - 0.5) * 2.4;
        const cy = y + (random() - 0.5) * 2.4;
        if (random() < 0.62) items.push(["tree", box(cx - r, cy - r, cx + r, cy + r)]);
      }
    }
  } else if (use === "square") {
    for (const [x, y] of [[2.5, 2.5], [width - 2.5, 2.5], [2.5, depth - 2.5], [width - 2.5, depth - 2.5]] as const) {
      items.push(["tree", box(x - 1.4, y - 1.4, x + 1.4, y + 1.4)]);
    }
  }
  return items;
};

/**
 * The furniture of a plan: what each room of this use holds, kept inside its
 * room, off every door and apart from other pieces; on open ground, stalls or
 * lawns and trees, clear of the paths across it.
 */
export const furnish = (
  use: PlaceUse,
  rooms: readonly PlanRoom[],
  width: number,
  depth: number,
  random: () => number,
  clear: readonly Segment[],
  doors: ReadonlyArray<{ readonly at: Point; readonly width: number }> = [],
): PlanItem[] => {
  const placed: PlanItem[] = [];
  const candidates: Array<[PlanItemKind, Rect | undefined, string]> = [];
  for (const room of rooms) {
    if (room.id === "ground") for (const [kind, rect] of groundItems(use, width, depth, random)) candidates.push([kind, rect, room.id]);
    else for (const [kind, rect] of roomFurniture(use, room, width, random)) candidates.push([kind, rect, room.id]);
  }
  for (const [kind, rect, roomId] of candidates) {
    if (!rect) continue;
    const room = rooms.find((candidate) => candidate.id === roomId)!.rect;
    if (rect.x0 < room.x0 - eps || rect.x1 > room.x1 + eps || rect.y0 < room.y0 - eps || rect.y1 > room.y1 + eps) continue;
    if (doors.some((door) => overlaps(rect, box(door.at[0], door.at[1], door.at[0], door.at[1]), door.width / 2 + 0.6))) continue;
    const keep = kind === "lawn" ? 0 : kind === "tree" ? 1 : 1.6;
    if (keep > 0 && clear.some((segment) => segmentPolygonDistance(segment, corners(rect)) < keep)) continue;
    if (kind !== "lawn" && placed.some((item) => item.kind !== "lawn" && overlaps(item.rect, rect, 0.1))) continue;
    placed.push({ kind, rect, room: roomId });
  }
  return placed;
};
