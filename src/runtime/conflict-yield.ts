// Holds movers short of a declared conflict disc until it is clear.
// The mover already inside finishes. Among those waiting, higher yield_priority goes first.
// A mover whose course no longer runs into the disc has nothing to wait for and holds nobody, and movers of one
// priority never hold each other at ordinary discs.
// An alternating disc is a narrow passage: one way passes while the other waits, and the
// turn passes to the waiting way after `alternate` ticks and once the passage has emptied,
// or after another `alternate` ticks of emptying, so neither way starves.
import { fromStation, poseOnCourse, upperBound } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse } from "../schema/movement.js";
import type { FootJourney } from "./foot-journey.js";
import type { GuidedTrip } from "./navigation-trip.js";
import type { ConflictZone, NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

interface ConflictMover {
  at: BodyPose;
  priority: number;
  trip: GuidedTrip;
  inside: boolean;
}

// Which way the passage runs for now, since when, and whether it is emptying for the other way.
export interface ConflictTurn {
  way: [number, number];
  since: number;
  draining: boolean;
}

const xz = (at: BodyPose, node: BodyPose): number => Math.hypot(at[0] - node[0], at[2] - node[2]);

const toSegment = (a: BodyPose, b: BodyPose, p: BodyPose): number => {
  const dx = b[0] - a[0], dz = b[2] - a[2], length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[2] - a[2]) * dz) / length)) : 0;
  return Math.hypot(a[0] + dx * t - p[0], a[2] + dz * t - p[2]);
};

// Whether the rest of the course enters the disc before it leaves the approach ring.
const headsInto = (trip: GuidedTrip, node: BodyPose, radius: number, approach: number): boolean => {
  const path = trip.path, progress = trip.progressSteps / Math.max(1, trip.totalSteps);
  let from = poseOnCourse(path, progress);
  for (let i = upperBound(path, progress); i < path.length; i++) {
    const to = fromStation(path[i]);
    if (toSegment(from, to, node) <= radius) return true;
    if (xz(to, node) > approach) return false;
    from = to;
  }
  return false;
};

const hold = (trip: GuidedTrip): void => {
  const step = trip.progressSteps;
  if (trip.yieldStopAt === undefined || step < trip.yieldStopAt) trip.yieldStopAt = step;
};

// Puts a walker who is already in an occupied disc back on the rim of it.
const rewindToRim = (trip: GuidedTrip, node: BodyPose, radius: number): void => {
  const total = Math.max(1, trip.totalSteps);
  let lo = 0, hi = trip.progressSteps / total;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const at = poseOnCourse(trip.path, mid);
    if (Math.hypot(at[0] - node[0], at[2] - node[2]) <= radius + 0.45) hi = mid;
    else lo = mid;
  }
  trip.progressSteps = lo * total;
  trip.yieldStopAt = trip.progressSteps;
};

export function yieldCoarseCrowd(
  world: NavigationWorld,
  coarse: { yieldFeet(): { at: BodyPose; priority: number; trip: GuidedTrip; skip: boolean }[]; deferYielded(tick: number, transit: Map<string, TransitState>): void },
  bodies: readonly { at: BodyPose; yieldPriority: number; trip: GuidedTrip }[],
  tick: number,
  transit: Map<string, TransitState>,
): void {
  const feet = coarse.yieldFeet();
  for (const foot of feet) delete foot.trip.yieldStopAt;
  applyConflictYield(world, feet, bodies.map((body) => ({ at: body.at, priority: body.yieldPriority, trip: body.trip })), tick);
  coarse.deferYielded(tick, transit);
}

// Where the mover's course goes through the disc: the chord from where it stands to where its
// course next leaves the approach ring, or nothing when its course ahead never enters the disc.
function passage(trip: GuidedTrip, at: BodyPose, node: BodyPose, zone: ConflictZone): [number, number] | undefined {
  const path: ClearanceCourse = trip.path;
  const from = trip.progressSteps / Math.max(1, trip.totalSteps);
  let entered = xz(at, node) <= zone.radius, last = at;
  for (let i = upperBound(path, from); i < path.length; i++) {
    const [, x, y, z, heading] = path[i]!;
    last = [x, y, z, heading];
    const distance = xz(last, node);
    if (distance <= zone.radius) entered = true;
    else if (entered && distance > zone.approach) break;
  }
  if (!entered) return;
  const dx = last[0] - at[0], dz = last[2] - at[2], length = Math.hypot(dx, dz);
  return length > 1e-9 ? [dx / length, dz / length] : undefined;
}

function alternate(zone: ConflictZone, turns: Map<ConflictZone, ConflictTurn>, near: ConflictMover[], node: BodyPose, tick: number): void {
  const flows: { mover: ConflictMover; way: [number, number] }[] = [];
  for (const mover of near) {
    const way = passage(mover.trip, mover.at, node, zone);
    if (way) flows.push({ mover, way });
  }
  if (!flows.length) {
    turns.delete(zone);
    return;
  }
  flows.sort((a, b) => xz(a.mover.at, node) - xz(b.mover.at, node) || b.mover.priority - a.mover.priority);
  const start = (way: [number, number]): ConflictTurn => ({ way, since: tick, draining: false });
  let turn = turns.get(zone) ?? start(flows[0]!.way);
  const along = (way: [number, number]) => way[0] * turn.way[0] + way[1] * turn.way[1] > 0;
  const waiting = flows.find((f) => !along(f.way));
  const passing = flows.some((f) => along(f.way) && f.mover.inside);
  const coming = flows.some((f) => along(f.way) && !f.mover.inside);
  if (!turn.draining && waiting && (tick - turn.since >= zone.alternate! || !coming)) turn = { ...turn, since: tick, draining: true };
  // The passage empties for at most another `alternate` ticks, so a way that keeps feeding it cannot starve the other.
  if (turn.draining && waiting && (!passing || tick - turn.since >= zone.alternate!)) turn = start(waiting.way);
  turns.set(zone, turn);
  // Whoever is inside finishes. Outside, the other way waits, and while the passage empties so does everyone.
  for (const f of flows) if (!f.mover.inside && (turn.draining || !along(f.way))) hold(f.mover.trip);
}

// Every walk the discs see: a coarse one only counts for a passage that turns.
export const conflictFeet = (walks: readonly FootJourney[]) => walks.map((walk) => ({ at: walk.pose.at, priority: walk.profile?.yieldPriority ?? 0,
  trip: walk.trip, skip: walk.done || walk.isCoarse, coarse: !walk.done && walk.isCoarse }));

export function applyConflictYield(
  world: NavigationWorld,
  feet: readonly { at?: BodyPose; priority: number; trip: GuidedTrip; skip: boolean; coarse?: boolean }[],
  bodies: readonly { at: BodyPose; priority: number; trip: GuidedTrip }[],
  tick = 0
): void {
  if (!world.conflicts.length) return;
  const movers: ConflictMover[] = [], walkers: ConflictMover[] = [];
  for (const foot of feet) {
    if (!foot.at || (foot.skip && !foot.coarse)) continue;
    const mover = { at: foot.at, priority: foot.priority, trip: foot.trip, inside: false };
    walkers.push(mover);
    if (!foot.skip) movers.push(mover);
  }
  // A passage that turns is for walkers: vehicles on a road it crosses never take turns in it.
  for (const body of bodies) movers.push({ at: body.at, priority: body.priority, trip: body.trip, inside: false });
  // Movers sit in cells as wide as the widest approach, so a disc only looks at the cells around it.
  const cell = Math.max(...world.conflicts.map((zone) => zone.approach), 1e-6);
  const index = (i: number, j: number) => i * 1048576 + j, key = (x: number, z: number) => index(Math.floor(x / cell), Math.floor(z / cell));
  const cells = (list: ConflictMover[]) => {
    const grid = new Map<number, ConflictMover[]>();
    for (const mover of list) {
      const k = key(mover.at[0], mover.at[2]);
      grid.get(k)?.push(mover) ?? grid.set(k, [mover]);
    }
    return grid;
  };
  const grids = { all: cells(walkers), detailed: cells(movers) };
  for (const zone of world.conflicts) {
    const node = world.nodes[zone.node];
    if (!node) continue;
    // A passage turns for every walker, coarse or not: one that would only join the crowd
    // once it met someone still takes up the passage when it does.
    const grid = zone.alternate ? grids.all : grids.detailed, near: ConflictMover[] = [];
    const cx = Math.floor(node[0] / cell), cz = Math.floor(node[2] / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const mover of grid.get(index(cx + dx, cz + dz)) ?? []) {
      const distance = xz(mover.at, node);
      if (distance > zone.approach) continue;
      mover.inside = distance <= zone.radius;
      if (!mover.inside && !headsInto(mover.trip, node, zone.radius, zone.approach)) continue;
      near.push(mover);
    }
    if (zone.alternate) {
      alternate(zone, world.conflictTurns, near, node, tick);
      continue;
    }
    if (near.length < 2) continue;
    // Movers of one yield_priority pass a disc together, as they share a way through it; the disc orders only
    // movers of different priorities.
    const inside = near.filter((mover) => mover.inside);
    if (inside.length) {
      // The vehicle already in the disc keeps it. Anyone else, including a walker who has
      // stepped in, is held and pushed back to the rim so the two never share it.
      const keeper = [...inside].sort((a, b) => b.priority - a.priority)[0]!;
      for (const mover of near) {
        if (mover.inside) {
          if (mover.priority !== keeper.priority) rewindToRim(mover.trip, node, zone.radius);
        } else if (inside.some((other) => other.priority !== mover.priority)) hold(mover.trip);
      }
      continue;
    }
    near.sort((a, b) => b.priority - a.priority || xz(a.at, node) - xz(b.at, node));
    for (const mover of near.slice(1)) if (mover.priority !== near[0]!.priority) hold(mover.trip);
  }
}
