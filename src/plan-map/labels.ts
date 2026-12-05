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

/**
 * Greedy map labelling: labels go in priority order, each to its first
 * candidate that stays inside the viewport and clear of every label already
 * placed and every obstacle. A label with no free spot is left out, as a map
 * leaves out a name it has no room for.
 */
export const placeLabels = (
  requests: readonly LabelRequest[],
  viewport: { readonly height: number; readonly width: number },
  obstacles: ReadonlyArray<readonly Point[]> = [],
  gap = 3,
): PlacedLabel[] => {
  const ordered = [...requests].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const placed: PlacedLabel[] = [];
  const shapes: Point[][] = [];
  for (const request of ordered) {
    for (const candidate of request.candidates) {
      const label = { ...candidate, height: request.height, id: request.id, width: request.width };
      const corners = cornersOf(label);
      if (corners.some(([x, y]) => x < 2 || y < 2 || x > viewport.width - 2 || y > viewport.height - 2)) continue;
      if (shapes.some((shape) => polygonsOverlap(shape, corners, gap))) continue;
      if (obstacles.some((shape) => polygonsOverlap(shape, corners, 0))) continue;
      placed.push(label);
      shapes.push(corners);
      break;
    }
  }
  return placed;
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
