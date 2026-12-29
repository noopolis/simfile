import { fromStation, poseOnCourse, upperBound } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import type { GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";

export interface FootGate {
  section: string;
  exclusive?: boolean;
  approach?: boolean;
  entrance?: number;
  passage?: string;
  direction: number;
  start: number;
  end: number;
}
export interface FootLane {
  path: ClearanceCourse;
  gates: FootGate[];
  size(progress: number): number;
  sweepSize(from: number, to: number, startDiameter: number, endDiameter: number): [number, number];
  sideSpan(progress: number): number;
  halfWidth(progress: number): number;
  side(lane: number): ClearanceCourse;
}
const length = (a: BodyPose, b: BodyPose) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

// Walking lanes stay centered at the actual source, destination and narrow passages.
// Long open links have a right-hand lane each way; bends have one shared, continuous knot.
export function footLane(trip: GuidedTrip, world: NavigationWorld, footprintDiameter?: number, social = false): FootLane {
  const via = trip.navigation!.via,
    source = trip.path;
  const points = source.map(fromStation),
    arc = [0],
    widths: number[] = [];
  const sizes = via.map(([, node]) => footprintDiameter !== undefined ? Math.max(world.feet!.nodeSize(node), footprintDiameter) : world.feet!.nodeSize(node));
  // On ordinary links reserve the larger body throughout its stride. At an
  // abrupt scale transition that would reach back into the smaller room,
  // so preserve the two end diameters of its swept body instead.
  const tapered = via.slice(1).flatMap(([end, node], i) => {
    const [start, previous] = via[i];
    return Math.abs(sizes[i + 1] - sizes[i]) > length(world.nodes[previous], world.nodes[node]) ? [[start, end]] : [];
  });
  function sweepSize(from: number, to: number, startDiameter: number, endDiameter: number): [number, number] {
    const middle = (from + to) / 2;
    if (startDiameter !== endDiameter && tapered.some(([start, end]) => start <= middle && middle <= end))
      return [startDiameter, endDiameter];
    const diameter = Math.max(startDiameter, endDiameter);
    return [diameter, diameter];
  }
  const constantSize = sizes.every((value) => value === sizes[0]);
  function size(progress: number): number {
    if (constantSize) return sizes[0];
    let lo = 0,
      hi = via.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (via[mid][0] <= progress) lo = mid + 1;
      else hi = mid;
    }
    if (!lo || lo === via.length) return sizes[lo ? lo - 1 : 0];
    const fraction = (progress - via[lo - 1][0]) / (via[lo][0] - via[lo - 1][0]);
    return sizes[lo - 1] + (sizes[lo] - sizes[lo - 1]) * fraction;
  }
  const normal: number[][] = [],
    sections: (string | undefined)[] = [];
  let g = 0;
  for (let i = 0; i + 1 < source.length; i++) {
    const begin = source[i][0],
      a = points[i],
      b = points[i + 1],
      span = length(a, b);
    while (g + 1 < via.length && via[g + 1][0] <= begin + 1e-11) g++;
    const inLink = g + 1 < via.length && begin >= via[g][0] - 1e-11;
    const fromNode = inLink ? via[g][1] : undefined;
    const toNode = inLink ? via[g + 1][1] : undefined;
    let section = inLink ? world.singleFile(fromNode!, toNode!) : undefined;
    const profile = inLink ? world.walkwayProfile(fromNode!, toNode!) : undefined;
    const dx = b[0] - a[0],
      dz = b[2] - a[2],
      flat = Math.hypot(dx, dz);
    arc.push(arc[i] + span);
    const diameter = Math.min(size(begin), size(source[i + 1][0]));
    const slim =
      (profile?.lanes !== undefined && profile.lanes <= 1) ||
      (profile?.width !== undefined && profile.width <= diameter * 1.05);
    if (!section && slim && inLink) {
      section = "narrow:" + Math.min(fromNode!, toNode!) + "-" + Math.max(fromNode!, toNode!);
    }
    let offset = 0;
    if (!section && flat) {
      // The legacy 1.15 cap cannot fit four abreast even on a plaza.
      const cap = social && (profile?.width ?? 0) >= 4.6 * diameter ? 1.35 : 1.15;
      const byLanes =
        profile?.lanes !== undefined
          ? profile.lanes === 2
            ? diameter * 0.65
            : diameter * Math.min(cap, 0.55 * (profile.lanes - 1))
          : undefined;
      const byWidth =
        profile?.width !== undefined ? Math.min(profile.width * 0.5, diameter * cap) : undefined;
      const raw =
        byLanes !== undefined && byWidth !== undefined
          ? Math.min(byLanes, byWidth)
          : (byLanes ?? byWidth ?? diameter * 0.57);
      offset = Math.min(raw, flat * 0.48);
    }
    widths.push(offset);
    normal.push(flat ? [-dz / flat, dx / flat] : [0, 0]);
    sections.push(section);
  }
  const gates: FootGate[] = [];
  const progressAt = (distance: number): number => {
    const j = arc.findIndex((v) => v >= distance);
    if (j < 0) return 1;
    if (!j || arc[j] === arc[j - 1]) return source[j][0];
    return source[j - 1][0] + ((source[j][0] - source[j - 1][0]) * (distance - arc[j - 1])) / (arc[j] - arc[j - 1]);
  };
  for (let index = 0; index < via.length; index++) {
    const [p, node] = via[index];
    const i = source.findIndex((s) => Math.abs(s[0] - p) < 1e-11);
    if (i < 0) continue;
    const narrow = !!(
      sections[i] ||
      sections[i - 1] ||
      (i > 0 && widths[i - 1] === 0) ||
      (i < widths.length && widths[i] === 0)
    );
    if (!narrow) continue;
    const turn = i > 0 && i < normal.length && normal[i - 1][0] * normal[i][0] + normal[i - 1][1] * normal[i][1] < 0.82;
    if (!turn && !world.isJunction(node)) continue;
    const from = via[index - 1]?.[1] ?? node,
      to = via[index + 1]?.[1] ?? node;
    gates.push({
      section: "node:" + node,
      exclusive: true,
      direction: from * world.nodes.length + to,
      start: progressAt(Math.max(0, arc[i] - size(p) * 1.9)),
      end: progressAt(Math.min(arc.at(-1)!, arc[i] + size(p) * 1.9))
    });
  }
  for (let i = 0; i < sections.length; ) {
    const section = sections[i];
    if (!section) {
      i++;
      continue;
    }
    const first = i++;
    while (i < sections.length && sections[i] === section) i++;
    const a = points[first],
      b = points[i];
    // Direction is a property of the physical flight, shared by its reverse course.
    const direction = Math.sign(b[1] - a[1] || b[0] - a[0] || b[2] - a[2]) || 1;
    const diameter = size(source[first][0]);
    const stacked = Math.abs(a[1] - b[1]) > 1.6 * diameter;
    const span = arc[i] - arc[first];
    const straight = span > 4 * diameter && span < length(a, b) * 1.015;
    // Keep space before the entrance available to an exiting walker. Several
    // floors can converge on one switchback, so admission starts up its feeder hall.
    gates.push({
      section: "approach:" + section,
      direction,
      exclusive: true,
      approach: true,
      entrance: source[first][0],
      passage: "section:" + section,
      start: progressAt(Math.max(0, arc[first] - (stacked ? 24 : 6) * diameter)),
      end: progressAt(Math.min(arc.at(-1)!, straight ? arc[first] + 1.7 * diameter : arc[i] + 2.2 * size(source[i][0])))
    });
    // Keep the opposing queue short of the far mouth, so the last person can exit.
    gates.push({
      section: "section:" + section,
      direction,
      start: progressAt(Math.max(0, arc[first] - (straight ? 4 : 1.6) * size(source[first][0]))),
      end: progressAt(Math.min(arc.at(-1)!, arc[i] + 1.6 * size(source[i][0])))
    });
  }
  const path: ClearanceCourse = [],
    center: ClearanceCourse = [];
  function add(p: number, at: BodyPose, dx: number, dz: number): void {
    center.push([p, ...at]);
    path.push([p, at[0] + dx, at[1], at[2] + dz, at[3]]);
  }
  for (let i = 0; i < points.length; i++) {
    const w = i && i < widths.length ? Math.min(widths[i - 1], widths[i]) : 0;
    let dx = 0,
      dz = 0;
    if (w) {
      // Miter open bends (clamped for sharp hairpins) so opposing right-hand streams
      // and the lateral steering ribbon stay wide around corners instead of pinching inward.
      const sx = normal[i - 1][0] + normal[i][0],
        sz = normal[i - 1][1] + normal[i][1],
        len = Math.hypot(sx, sz);
      if (len > 1e-6) {
        const scale = Math.min(1.5 / len, 2 / (len * len));
        dx = sx * scale;
        dz = sz * scale;
      }
    }
    add(source[i][0], points[i], dx * w, dz * w);
    if (!widths[i]) continue;
    const span = arc[i + 1] - arc[i],
      edge = source[i + 1][0] - source[i][0];
    const ramp = Math.min(0.48, (size(source[i][0]) * 1.3) / span);
    for (const f of [ramp, 1 - ramp]) {
      const p = source[i][0] + edge * f;
      add(p, poseOnCourse(source, p), normal[i][0] * widths[i], normal[i][1] * widths[i]);
    }
  }
  const lanes = new Map<number, ClearanceCourse>([
    [1, path],
    [0, center]
  ]);
  function side(factor: number): ClearanceCourse {
    if (!lanes.has(factor))
      lanes.set(
        factor,
        path.map(([p, x, y, z, h], i) => [p, center[i][1] + (x - center[i][1]) * factor, y, center[i][3] + (z - center[i][3]) * factor, h])
      );
    return lanes.get(factor)!;
  }
  function sideSpan(p: number): number {
    const a = poseOnCourse(center, p), b = poseOnCourse(path, p);
    return Math.hypot(b[0] - a[0], b[2] - a[2]);
  }
  return { path, gates, size, side, sweepSize, sideSpan, halfWidth: p => sideSpan(p) * 1.85 };
}

export function footPosition(course: ClearanceCourse, progress: number): BodyPose {
  const at = poseOnCourse(course, progress),
    i = upperBound(course, progress);
  for (let j = i; j < course.length; j++) {
    const dx = course[j][1] - at[0],
      dz = course[j][3] - at[2];
    if (Math.abs(dx) + Math.abs(dz) > 1e-10) {
      at[3] = Math.round(Math.atan2(dz, dx) * 1e10) / 1e10;
      return at;
    }
  }
  for (let j = i - 1; j >= 0; j--) {
    const dx = at[0] - course[j][1],
      dz = at[2] - course[j][3];
    if (Math.abs(dx) + Math.abs(dz) > 1e-10) {
      at[3] = Math.round(Math.atan2(dz, dx) * 1e10) / 1e10;
      break;
    }
  }
  return at;
}

export function footSweep(path: ClearanceCourse, from: number, to: number, total: number): { step: number; at: BodyPose }[] {
  const marks = [];
  for (let i = upperBound(path, from / total); i < path.length && path[i][0] * total < to - 1e-10; i++) {
    const step = path[i][0] * total;
    marks.push({ step, at: footPosition(path, step / total) });
  }
  marks.push({ step: to, at: footPosition(path, to / total) });
  return marks;
}
