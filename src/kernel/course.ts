import type { BodyPose, ClearanceCourse, NavigationGates } from "../schema/movement.js";

// Published headings must have the same bytes in a browser and in the native CLI.
const turn = 2 * Math.PI;
export const angle = (a: number, b: number): number => {
  const delta = (b - a) % turn;
  if (delta > Math.PI) return delta - turn;
  return delta < -Math.PI ? delta + turn : delta;
};
export const fromStation = ([, x, y, z, heading]: ClearanceCourse[number]): BodyPose => [x, y, z, heading];

export function upperBound(path: ClearanceCourse, progress: number): number {
  let lo = 0, hi = path.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (path[mid][0] <= progress) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function poseOnCourse(path: ClearanceCourse, progress: number): BodyPose {
  return poseAtSegment(path, progress, upperBound(path, progress));
}

/** Interpolate when a caller also needs the first station beyond the sample. */
export function poseAtSegment(path: ClearanceCourse, progress: number, i: number): BodyPose {
  if (!i || i === path.length) return fromStation(path[i ? i - 1 : 0]);
  const a = path[i - 1], b = path[i], f = (progress - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f,
    a[4] + angle(a[4], b[4]) * f];
}

export function reverseCourse(path: ClearanceCourse): ClearanceCourse {
  return [...path].reverse().map(([p, x, y, z, heading]) => [1 - p, x, y, z, heading]);
}

export function reverseGates(gates: NavigationGates | undefined): NavigationGates | undefined {
  return gates && [...gates].reverse().map(([p, node]) => [1 - p, node]);
}

export function stationaryShare(path: ClearanceCourse, end: boolean): number {
  const points = end ? [...path].reverse() : path;
  const origin = points[0];
  let last = origin[0];
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    if (Math.abs(point[1] - origin[1]) > 1e-9 || Math.abs(point[2] - origin[2]) > 1e-9 ||
        Math.abs(point[3] - origin[3]) > 1e-9 || Math.abs(angle(point[4], origin[4])) > 1e-9) break;
    last = point[0];
  }
  return end ? 1 - last : last;
}
