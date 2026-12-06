import { hashNumbers, seededRandom, type Point, type Segment } from "./geometry.js";
import { furnish, type PlanItem } from "./furnish.js";

/**
 * What a place is drawn as, read from its declared `kind` only (a room is a
 * building, a square is open ground): presentation only. A world declares no
 * rooms and no use; the maps draw a neutral plan from the kind, the footprint
 * size and a seed, so the same place always draws the same plan. Names never
 * decide the drawing.
 */
export type PlaceUse = "building" | "square";

/** An axis-aligned rectangle in plan coordinates: x along the front, y from the front inwards. */
export interface Rect {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

export interface PlanRoom {
  readonly id: string;
  readonly name: string;
  readonly rect: Rect;
}

/** An opening between two rooms, or between a room and `outside`, centred on `at` in the wall between them. */
export interface PlanDoor {
  readonly at: Point;
  readonly rooms: readonly [string, string];
  /** True when the wall runs along y (the door opens in x). */
  readonly vertical: boolean;
  readonly width: number;
}

/**
 * A floor plan in its own frame: `width` along the front, `depth` from the
 * front (y = 0, where the entrance is) to the back (y = depth).
 */
export interface FloorPlan {
  readonly depth: number;
  readonly doors: readonly PlanDoor[];
  readonly items: readonly PlanItem[];
  /** The room occupants stand in. */
  readonly rest: string;
  readonly rooms: readonly PlanRoom[];
  readonly use: PlaceUse;
  readonly width: number;
}

export type { PlanItem, PlanItemKind } from "./furnish.js";

/** The use of a place, from its declared kind. */
export const placeUse = (kind: "room" | "square"): PlaceUse => (kind === "square" ? "square" : "building");

/**
 * The footprint a building takes, frontage by depth, in metres: a neutral size
 * that varies with the place's seed, so a town is not a row of identical boxes.
 */
export const footprintSize = (seed: number): readonly [number, number] => [12 + (seed % 7), 8 + (Math.floor(seed / 7) % 4)];

/** A stable number for a place id, to seed its plan. */
export const placeSeed = (id: string): number => hashNumbers([...id].map((c) => c.codePointAt(0)!));

type Cut = readonly [string, string, number, number, number, number];

const rect = (x0: number, y0: number, x1: number, y1: number): Rect => ({ x0, x1, y0, y1 });

/** Rooms given as fractions of the plan, mirrored across the frontage when `mirror`. */
const lay = (width: number, depth: number, cuts: readonly Cut[], mirror: boolean): PlanRoom[] =>
  cuts.map(([id, name, fx0, fy0, fx1, fy1]) => {
    const [x0, x1] = mirror ? [width * (1 - fx1), width * (1 - fx0)] : [width * fx0, width * fx1];
    return { id, name, rect: rect(x0, depth * fy0, x1, depth * fy1) };
  });

/** A door in the wall two rooms share, at fraction `k` along the shared stretch (measured from the unmirrored side). */
const doorBetween = (a: PlanRoom, b: PlanRoom, k = 0.5, mirror = false, width = 0.9): PlanDoor | undefined => {
  const eps = 1e-6;
  const ra = a.rect;
  const rb = b.rect;
  if (Math.abs(ra.x1 - rb.x0) < eps || Math.abs(rb.x1 - ra.x0) < eps) {
    const x = Math.abs(ra.x1 - rb.x0) < eps ? ra.x1 : ra.x0;
    const y0 = Math.max(ra.y0, rb.y0);
    const y1 = Math.min(ra.y1, rb.y1);
    if (y1 - y0 < width + 0.4) return undefined;
    return { at: [x, y0 + (y1 - y0) * k], rooms: [a.id, b.id], vertical: true, width };
  }
  if (Math.abs(ra.y1 - rb.y0) < eps || Math.abs(rb.y1 - ra.y0) < eps) {
    const y = Math.abs(ra.y1 - rb.y0) < eps ? ra.y1 : ra.y0;
    const x0 = Math.max(ra.x0, rb.x0);
    const x1 = Math.min(ra.x1, rb.x1);
    if (x1 - x0 < width + 0.4) return undefined;
    return { at: [x0 + (x1 - x0) * (mirror ? 1 - k : k), y], rooms: [a.id, b.id], vertical: false, width };
  }
  return undefined;
};

const entrance = (room: PlanRoom, width = 1.2): PlanDoor =>
  ({ at: [(room.rect.x0 + room.rect.x1) / 2, 0], rooms: ["outside", room.id], vertical: false, width });

type Scheme = { cuts: Cut[]; doors: Array<readonly [string, string, number?]>; entry: string; rest: string };

/** Footprints from this area (square metres) get three rooms off the hall instead of two. */
const largeArea = 150;

/** A neutral plan chosen by footprint size alone: a hall across the front and rooms behind it. */
const buildingScheme = (width: number, depth: number): Scheme => width * depth >= largeArea
  ? {
    cuts: [
      ["hall", "Hall", 0, 0, 1, 0.34], ["room-1", "Room", 0, 0.34, 0.34, 1], ["room-2", "Room", 0.34, 0.34, 0.67, 1], ["room-3", "Room", 0.67, 0.34, 1, 1],
    ],
    doors: [["hall", "room-1"], ["hall", "room-2"], ["hall", "room-3"]],
    entry: "hall",
    rest: "hall",
  }
  : {
    cuts: [["hall", "Hall", 0, 0, 1, 0.4], ["room-1", "Room", 0, 0.4, 0.5, 1], ["room-2", "Room", 0.5, 0.4, 1, 1]],
    doors: [["hall", "room-1"], ["hall", "room-2"]],
    entry: "hall",
    rest: "hall",
  };

/**
 * A plausible plan for a place of this use on a `width` by `depth` footprint,
 * entrance at the front. `clear` lists segments (in plan coordinates) that
 * open ground keeps free, such as the paths across a square.
 */
export const floorPlan = (use: PlaceUse, width: number, depth: number, seed: number, clear: readonly Segment[] = []): FloorPlan => {
  const random = seededRandom(seed);
  const mirror = random() < 0.5;
  const scheme = use === "building" ? buildingScheme(width, depth) : undefined;
  if (scheme === undefined || width < 6 || depth < 5) {
    const open = use === "square";
    const room: PlanRoom = { id: open ? "ground" : "hall", name: open ? "" : "Hall", rect: rect(0, 0, width, depth) };
    const doors = open ? [] : [entrance(room)];
    return { depth, doors, items: furnish(use, [room], width, depth, clear, doors), rest: room.id, rooms: [room], use, width };
  }
  const rooms = lay(width, depth, scheme.cuts, mirror);
  const byId = new Map(rooms.map((room) => [room.id, room]));
  const doors: PlanDoor[] = [entrance(byId.get(scheme.entry)!)];
  for (const [a, b, k] of scheme.doors) {
    const door = doorBetween(byId.get(a)!, byId.get(b)!, k ?? 0.5, mirror);
    if (door) doors.push(door);
  }
  return { depth, doors, items: furnish(use, rooms, width, depth, clear, doors), rest: scheme.rest, rooms, use, width };
};

const inside = (p: Point, r: Rect, pad = 0): boolean => p[0] >= r.x0 + pad && p[0] <= r.x1 - pad && p[1] >= r.y0 + pad && p[1] <= r.y1 - pad;

/**
 * Spots for `count` occupants in the plan's resting room, clear of its
 * furniture, nearest the room's middle first; they repeat if the room is full.
 */
export const restSpots = (plan: FloorPlan, count: number, spacing = 1.1): Point[] => {
  if (count <= 0) return [];
  const room = plan.rooms.find((candidate) => candidate.id === plan.rest) ?? plan.rooms[0];
  if (!room) return Array.from({ length: count }, () => [plan.width / 2, plan.depth / 2] as Point);
  const { x0, x1, y0, y1 } = room.rect;
  const middle: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
  const spots: Point[] = [];
  for (let x = x0 + 0.7; x <= x1 - 0.7 + 1e-9; x += spacing) {
    for (let y = y0 + 0.7; y <= y1 - 0.7 + 1e-9; y += spacing) {
      const p: Point = [x, y];
      if (!plan.items.some((item) => inside(p, item.rect, -0.35))) spots.push(p);
    }
  }
  if (spots.length === 0) spots.push(middle);
  spots.sort((a, b) => Math.hypot(a[0] - middle[0], a[1] - middle[1]) - Math.hypot(b[0] - middle[0], b[1] - middle[1]) || a[0] - b[0] || a[1] - b[1]);
  return Array.from({ length: count }, (_, i) => spots[i % spots.length]!);
};
