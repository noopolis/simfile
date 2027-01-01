import { poseOnCourse, upperBound } from "../kernel/course.js";
import { samePose } from "../runtime/clearance-geometry.js";
import type { WasmActiveBodyEntry, WasmClearanceBody } from "./clearance-bridge.js";

// A body can move at most one step per slice. The yield forecast extends two
// body lengths along the course, rounded up twice (horizon and sample index).
// Follow that much arc from the furthest reachable point, keeping authored holds.
function forecastEnd(trip: WasmActiveBodyEntry["trip"], slices: number, reach: number): number {
  const { path, totalSteps } = trip;
  let p = (trip.progressSteps + slices) / totalSteps;
  if (p >= 1) return 1;
  let [x, y, z] = poseOnCourse(path, p);
  for (let i = upperBound(path, p); i < path.length; i++) {
    const [next, a, b, c] = path[i]!;
    const length = Math.hypot(a - x, b - y, c - z);
    if (length > reach) return Math.min(1, p + (next - p) * reach / length + 2 / totalSteps);
    reach -= length;
    x = a; y = b; z = c; p = next;
  }
  return 1;
}

function bounds(body: WasmClearanceBody, slices: number, entry?: WasmActiveBodyEntry) {
  let x = body.at[0], z = body.at[2], right = x, bottom = z;
  const include = (a: number, b: number) => {
    x = Math.min(x, a);
    z = Math.min(z, b);
    right = Math.max(right, a);
    bottom = Math.max(bottom, b);
  };
  if (entry) {
    const { trip } = entry, { path } = trip;
    const start = trip.progressSteps / trip.totalSteps;
    // Keep the entire course for possible backoff moves and displaced origins.
    const forward = !entry.deadlock && samePose(body.at, poseOnCourse(path, start));
    const end = forward ? forecastEnd(trip, slices, 2 * Math.max(body.size[0], body.size[1]) + 1e-5) : 1;
    const last = poseOnCourse(path, end);
    include(last[0], last[2]);
    for (let i = forward ? upperBound(path, start) : 0; i < path.length && path[i]![0] <= end; i++)
      include(path[i]![1], path[i]![3]);
  }
  // An extra half diagonal covers the swept envelope's turn padding.
  const radius = Math.hypot(body.size[0], body.size[1]) + 0.00101;
  return { left: x - radius, right: right + radius, top: z - radius, bottom: bottom + radius };
}

export function isolatedCourses(active: WasmActiveBodyEntry[], stationary: WasmClearanceBody[], slices: number) {
  const isolated: WasmActiveBodyEntry[] = [], shared: WasmActiveBodyEntry[] = [];
  // Keep the normal sweep for small sets and avoid quadratic work in large fleets.
  if (active.length < 8 || active.length + stationary.length > 256) return { isolated, shared: active };
  const boxes = active.map(entry => bounds(entry.body, slices, entry));
  for (const body of stationary) boxes.push(bounds(body, slices));
  for (const [i, entry] of active.entries()) {
    const a = boxes[i]!;
    const near = entry.deadlock || boxes.some((b, j) => i !== j && a.left <= b.right && b.left <= a.right
      && a.top <= b.bottom && b.top <= a.bottom);
    (near ? shared : isolated).push(entry);
  }
  return { isolated, shared };
}

// The isolated body cannot yield or collide. Preserve the sweep's fractional stops,
// authored holds, intermediate turns and motion samples in the same arithmetic order.
export function advanceIsolated({ body, trip }: WasmActiveBodyEntry, slices: number): void {
  const { path, totalSteps, stopAt } = trip;
  const limit = Math.min(totalSteps, stopAt ?? totalSteps);
  let before = trip.progressSteps, moved = false;
  for (let s = 0; s < slices; s++) {
    const step = Math.min(limit, before + 1);
    body.waiting = stopAt !== undefined && step <= before;
    if (!body.waiting) {
      const next = step / totalSteps;
      const to = poseOnCourse(path, next);
      if (!samePose(body.at, to) || (path[upperBound(path, before / totalSteps)]?.[0] ?? Infinity) < next) {
        body.at = to;
        moved = true;
      }
      before = step;
    }
    const progress = before / totalSteps;
    trip.motion.push(trip.hasReportMap ? trip.reportProgress(progress) : progress);
    body.trail!.push(body.at);
  }
  trip.progressSteps = before;
  if (moved) delete body.place;
  else delete body.trail;
}
