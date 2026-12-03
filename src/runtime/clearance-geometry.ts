import { angle, fromStation, upperBound } from "../kernel/course.js";
import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";

type Point = [number, number];
export interface Envelope {
  polygon: Point[];
  padding: number;
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
}

export { poseOnCourse } from "../kernel/course.js";

export function courseSweep(path: ClearanceCourse, start: number, end: number, from: BodyPose, to: BodyPose): BodyPose[] {
  const poses = [from];
  for (let i = upperBound(path, start); i < path.length && path[i][0] < end; i++) poses.push(fromStation(path[i]));
  poses.push(to);
  return poses;
}

// An authored hold ends this movement. Work depends on geometry, not its travel time.
export function courseHorizon(path: ClearanceCourse, start: number, from: BodyPose, distance: number): number {
  let previous = from, progress = start;
  for (let i = upperBound(path, start); i < path.length; i++) {
    const station = path[i], end = fromStation(station);
    if (samePose(previous, end)) break;
    const length = Math.hypot(end[0] - previous[0], end[1] - previous[1], end[2] - previous[2]);
    if (length >= distance) return progress + (station[0] - progress) * distance / length;
    distance -= length; previous = end; progress = station[0];
  }
  return progress;
}

const cross = (a: Point, b: Point, c: Point): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function hull(points: Point[]): Point[] {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lower: Point[] = [], upper: Point[] = [];
  const push = (part: Point[], at: Point): void => {
    while (part.length >= 2 && cross(part[part.length - 2], part[part.length - 1], at) <= 0) part.pop();
    part.push(at);
  };
  for (const p of points) push(lower, p);
  for (let i = points.length - 1; i >= 0; i--) push(upper, points[i]);
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

// Bound the whole swept footprint, including the corner's arc as the rectangle rotates.
export function sweptEnvelope(size: BodySpec["size"], poses: readonly BodyPose[]): Envelope {
  const [length, width, height] = size, points: Point[] = [];
  const radius = Math.hypot(length, width) / 2;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let turn = Math.abs(angle(poses[0][3], poses.at(-1)![3]));
  for (let i = 0; i < poses.length; i++) {
    const [x, y, z, direction] = poses[i], dx = Math.cos(direction), dz = Math.sin(direction);
    if (i) turn = Math.max(turn, Math.abs(angle(poses[i - 1][3], direction)));
    minY = Math.min(minY, y); maxY = Math.max(maxY, y + height);
    for (const along of [-length / 2, length / 2]) for (const side of [-width / 2, width / 2]) {
      const xx = x + dx * along - dz * side, zz = z + dz * along + dx * side;
      minX = Math.min(minX, xx); maxX = Math.max(maxX, xx);
      minZ = Math.min(minZ, zz); maxZ = Math.max(maxZ, zz);
      points.push([xx, zz]);
    }
  }
  const padding = radius * (1 - Math.cos(turn / 2)) + 0.001;
  return { polygon: hull(points), padding, minX: minX - padding, maxX: maxX + padding,
    minY, maxY, minZ: minZ - padding, maxZ: maxZ + padding };
}

function separatingEdge(first: Envelope, second: Envelope): boolean {
  const p = first.polygon;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], dx = b[0] - a[0], dz = b[1] - a[1];
    const tolerance = (first.padding + second.padding) * Math.hypot(dx, dz);
    if (second.polygon.every(q => dx * (q[1] - a[1]) - dz * (q[0] - a[0]) < -tolerance)) return true;
  }
  return false;
}

export function sweptEnvelopes(size: BodySpec["size"], poses: readonly BodyPose[]): Envelope[] {
  if (poses.length <= 2) return [sweptEnvelope(size, poses)];
  const segments: Envelope[] = [];
  for (let i = 1; i < poses.length; i++) segments.push(sweptEnvelope(size, [poses[i - 1], poses[i]]));
  return segments;
}

export function overlaps(a: Envelope, b: Envelope): boolean {
  if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxZ <= b.minZ || b.maxZ <= a.minZ ||
      a.maxY <= b.minY || b.maxY <= a.minY) return false;
  return !separatingEdge(a, b) && !separatingEdge(b, a);
}

export function overlapsAny(a: readonly Envelope[], b: readonly Envelope[]): boolean {
  for (const first of a) for (const second of b) if (overlaps(first, second)) return true;
  return false;
}

export const samePose = (a: BodyPose, b: BodyPose, tolerance = 1e-8): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tolerance && Math.abs(angle(a[3], b[3])) < tolerance;
