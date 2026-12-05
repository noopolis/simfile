import { poseOnCourse, upperBound } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import { footSlices, pose, type Walker } from "./foot-walker.js";

// Interest management for foot traffic. Every walker keeps its route, schedule and timing;
// only the collision work is skipped for a walker that nobody can reach during the tick.
// The choice depends on the walkers' own situation alone, never on who watches the run.

const eps = 1e-10;
// Within one tick steering may carry a walker two steps a slice ahead or back, and a retreat backs
// one step a slice. The interest region covers that whole reach on every passing lane.
const reach = 2 * footSlices;
const lanes = [1.85, -1.85];
// A yielder stands at most two and a half body widths off its course, a leader reserves less of
// its next bend, and walkable spots lie within this height of where a walker stands. Half a body
// width more on each side keeps two padded regions apart whenever their bodies cannot touch.
const offCourse = 2.5;
const rise = 1.2;
const boundless = 64;

type Box = [number, number, number, number, number, number];

function extend(box: Box, x: number, y: number, z: number): void {
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (z < box[2]) box[2] = z;
  if (x > box[3]) box[3] = x;
  if (y > box[4]) box[4] = y;
  if (z > box[5]) box[5] = z;
}

function extendCourse(box: Box, course: ClearanceCourse, from: number, to: number): void {
  const [x, y, z] = poseOnCourse(course, from);
  extend(box, x, y, z);
  for (let i = upperBound(course, from); i < course.length && course[i][0] < to; i++) extend(box, course[i][1], course[i][2], course[i][3]);
  const [u, v, w] = poseOnCourse(course, to);
  extend(box, u, v, w);
}

function pad(box: Box, flat: number, height: number): Box {
  return [box[0] - flat, box[1] - height, box[2] - flat, box[3] + flat, box[4] + height, box[5] + flat];
}

const overlaps = (a: Box, b: Box) => a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] && a[2] <= b[5] && b[2] <= a[5];

// Everywhere this walker could stand or reserve space during the tick, before padding.
export function interestReach(w: Walker): Box {
  const total = w.trip.totalSteps,
    limit = Math.max(w.trip.stopAt ?? total, w.step);
  const from = Math.max(0, w.step - reach) / total,
    to = Math.min(limit, w.step + reach) / total;
  const box: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const side of lanes) extendCourse(box, w.lane.side(side), from, to);
  const at = w.at ?? pose(w, w.step),
    aside = w.token.retreat?.aside;
  extend(box, at[0], at[1], at[2]);
  if (aside) extend(box, aside[0], aside[1], aside[2]);
  return box;
}

// Fixed interest zones: entrances and destinations (doors, stops, spots), closures, passages that
// admit one direction or one person at a time, and anyone already waiting, yielding or entering.
export function inInterestZone(w: Walker): boolean {
  const total = w.trip.totalSteps,
    limit = w.trip.stopAt ?? total;
  if (!w.at || w.done || w.token.retreat || w.token.held.length || w.trip.stopAt !== undefined) return true;
  if (w.step < footSlices || w.step + footSlices >= total - eps) return true;
  const a = w.step / total,
    b = Math.min(limit, w.step + footSlices) / total;
  return w.lane.gates.some((g) => !(a > g.end + eps || b < g.start - eps));
}

// Marks each mover coarse or full for this tick. Two regions padded so that bodies inside them can
// never touch promote both walkers; a resting body does the same to any walker near it.
export function assignDetail(movers: Walker[], resting: Iterable<{ at: BodyPose }>, maximum: number, margin = 0): void {
  const flat = (offCourse + 0.5) * maximum + margin,
    height = flat + rise;
  const boxes: Box[] = [],
    owners: (Walker | undefined)[] = [];
  for (const w of movers) {
    w.coarse = !inInterestZone(w);
    boxes.push(pad(interestReach(w), flat, height));
    owners.push(w);
  }
  for (const { at } of resting) {
    boxes.push(pad([at[0], at[1], at[2], at[0], at[1], at[2]], flat, height));
    owners.push(undefined);
  }
  const promote = (i: number, j: number) => {
    const a = owners[i],
      b = owners[j];
    if ((!a?.coarse && !b?.coarse) || !overlaps(boxes[i], boxes[j])) return;
    if (a) a.coarse = false;
    if (b) b.coarse = false;
  };
  const spans = boxes.map((b) => Math.max(b[3] - b[0], b[5] - b[2])).sort((p, q) => p - q);
  const unit = Math.max(offCourse * maximum * 4, spans[spans.length >> 1] ?? 1);
  const cells = new Map<number, number[]>(),
    large: number[] = [];
  boxes.forEach((box, i) => {
    const x0 = Math.floor(box[0] / unit),
      x1 = Math.floor(box[3] / unit),
      z0 = Math.floor(box[2] / unit),
      z1 = Math.floor(box[5] / unit);
    if (![x0, x1, z0, z1].every((n) => Math.abs(n) < 2 ** 20) || (x1 - x0 + 1) * (z1 - z0 + 1) > boundless) {
      large.push(i);
      return;
    }
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        const key = (x + 2 ** 20) * 2 ** 21 + z + 2 ** 20,
          bucket = cells.get(key);
        if (bucket) bucket.push(i);
        else cells.set(key, [i]);
      }
  });
  for (const bucket of cells.values())
    for (let p = 1; p < bucket.length; p++) for (let q = 0; q < p; q++) promote(bucket[q], bucket[p]);
  for (const i of large) for (let j = 0; j < boxes.length; j++) if (j !== i) promote(i, j);
}
