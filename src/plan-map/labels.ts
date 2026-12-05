import { boxCorners, polygonsOverlap, type Point } from "./geometry.js";

/** A spot a label may take: its centre in screen pixels and the angle of its baseline. */
export interface LabelCandidate {
  readonly angle: number;
  readonly x: number;
  readonly y: number;
}

export interface LabelRequest {
  readonly candidates: readonly LabelCandidate[];
  readonly height: number;
  readonly id: string;
  /** Higher places first and wins a contested spot. */
  readonly priority: number;
  readonly width: number;
}

export interface PlacedLabel extends LabelCandidate {
  readonly height: number;
  readonly id: string;
  readonly width: number;
}

const cornersOf = (label: { angle: number; height: number; width: number; x: number; y: number }): Point[] =>
  boxCorners({ angle: label.angle, cx: label.x, cy: label.y, halfH: label.height / 2, halfW: label.width / 2 });

/** Who wins a contested spot, highest first; room names give way to everything. */
export const labelPriority = { selected: 100, place: 50, stop: 40, street: 30, vehicle: 20, walker: 10, room: 5 } as const;

/** How a placed label is drawn. `shift` moves the text along its baseline, leaving room for a count. */
export interface LabelInk {
  readonly color: string;
  readonly font: string;
  readonly shift?: number;
  readonly spacing: string;
  readonly text: string;
}

/** Label requests with the ink each one is drawn in, keyed by request id. */
export interface LabelSet {
  readonly inks: ReadonlyMap<string, LabelInk>;
  readonly requests: readonly LabelRequest[];
}

const CELL = 64;

/**
 * Greedy map labelling in one pass for every name on the map: labels go in
 * priority order, each to its first candidate that stays inside the viewport
 * and clear of every label already placed and every obstacle. A label with no
 * free spot is left out, as a map leaves out a name it has no room for. A
 * grid of placed outlines keeps each test local.
 */
export const placeLabels = (
  requests: readonly LabelRequest[],
  viewport: { readonly height: number; readonly width: number },
  obstacles: ReadonlyArray<readonly Point[]> = [],
  gap = 3,
): PlacedLabel[] => {
  const ordered = [...requests].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const placed: PlacedLabel[] = [];
  const grid = new Map<string, Point[][]>();
  const cells = (corners: readonly Point[], visit: (key: string) => boolean | void): boolean => {
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    for (let cx = Math.floor((Math.min(...xs) - gap) / CELL); cx <= Math.floor((Math.max(...xs) + gap) / CELL); cx += 1) {
      for (let cy = Math.floor((Math.min(...ys) - gap) / CELL); cy <= Math.floor((Math.max(...ys) + gap) / CELL); cy += 1) {
        if (visit(`${cx},${cy}`) === true) return true;
      }
    }
    return false;
  };
  for (const request of ordered) {
    for (const candidate of request.candidates) {
      const label = { ...candidate, height: request.height, id: request.id, width: request.width };
      const corners = cornersOf(label);
      if (corners.some(([x, y]) => x < 2 || y < 2 || x > viewport.width - 2 || y > viewport.height - 2)) continue;
      if (cells(corners, (key) => grid.get(key)?.some((shape) => polygonsOverlap(shape, corners, gap)))) continue;
      if (obstacles.some((shape) => polygonsOverlap(shape, corners, 0))) continue;
      placed.push(label);
      cells(corners, (key) => {
        grid.set(key, [...grid.get(key) ?? [], corners]);
      });
      break;
    }
  }
  return placed;
};

/** Spots around a point mark of radius `r`: up right, down right, up left, down left, above, below. */
export const aroundMark = (x: number, y: number, r: number, width: number, height: number): LabelCandidate[] => {
  const dx = r + 4 + width / 2;
  const dy = r + 2 + height / 2;
  return [[dx, -dy], [dx, dy], [-dx, -dy], [-dx, dy], [0, -(r + 5 + height / 2)], [0, r + 5 + height / 2]]
    .map(([ox, oy]) => ({ angle: 0, x: x + ox!, y: y + oy! }));
};

/** Spots along a straight piece of street, middle first, sliding out while the text still fits. */
export const alongPiece = (ax: number, ay: number, bx: number, by: number, width: number, pad = 3): LabelCandidate[] => {
  const length = Math.hypot(bx - ax, by - ay);
  if (length < width + pad * 2) return [];
  const angle = uprightAngle(Math.atan2(by - ay, bx - ax));
  const reach = 0.5 - (width / 2 + pad) / length;
  const steps = Math.max(0, Math.floor(reach / 0.08));
  const fractions = [0.5];
  for (let i = 1; i <= steps; i += 1) fractions.push(0.5 - i * 0.08, 0.5 + i * 0.08);
  if (steps * 0.08 < reach - 1e-9) fractions.push(0.5 - reach, 0.5 + reach);
  return fractions.map((t) => ({ angle, x: ax + (bx - ax) * t, y: ay + (by - ay) * t }));
};

/** Readable text angle for a direction: never upside down. */
export const uprightAngle = (angle: number): number => {
  let a = Math.atan2(Math.sin(angle), Math.cos(angle));
  if (a > Math.PI / 2) a -= Math.PI;
  if (a < -Math.PI / 2) a += Math.PI;
  return a;
};

/** "market-east" to "Market East". */
export const titleCase = (id: string): string =>
  id.split(/[-_\s]+/u).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ");

/** One name for stops that share a platform: their common leading words, or the first name. */
export const sharedName = (names: readonly string[]): string => {
  const split = names.map((name) => name.split(" "));
  const common: string[] = [];
  for (let i = 0; i < split[0]!.length; i += 1) {
    const word = split[0]![i]!;
    if (split.every((words) => words[i] === word)) common.push(word);
    else break;
  }
  return common.length ? common.join(" ") : names[0]!;
};
