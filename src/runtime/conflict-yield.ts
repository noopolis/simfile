// Holds movers short of a declared conflict disc until it is clear.
// The mover already inside finishes. Among those waiting, higher yield_priority goes first.
import { poseOnCourse } from "../kernel/course.js";
import type { BodyPose } from "../schema/movement.js";
import type { GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

interface ConflictMover {
  at: BodyPose;
  priority: number;
  trip: GuidedTrip;
  inside: boolean;
}

const xz = (at: BodyPose, node: BodyPose): number => Math.hypot(at[0] - node[0], at[2] - node[2]);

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
  applyConflictYield(world, feet, bodies.map((body) => ({ at: body.at, priority: body.yieldPriority, trip: body.trip })));
  coarse.deferYielded(tick, transit);
}

export function applyConflictYield(
  world: NavigationWorld,
  feet: readonly { at?: BodyPose; priority: number; trip: GuidedTrip; skip: boolean }[],
  bodies: readonly { at: BodyPose; priority: number; trip: GuidedTrip }[],
): void {
  if (!world.conflicts.length) return;
  const movers: ConflictMover[] = [];
  for (const foot of feet) {
    if (foot.skip || !foot.at) continue;
    movers.push({ at: foot.at, priority: foot.priority, trip: foot.trip, inside: false });
  }
  for (const body of bodies) movers.push({ at: body.at, priority: body.priority, trip: body.trip, inside: false });
  if (movers.length < 2) return;
  for (const zone of world.conflicts) {
    const node = world.nodes[zone.node];
    if (!node) continue;
    const near: ConflictMover[] = [];
    for (const mover of movers) {
      const distance = xz(mover.at, node);
      if (distance > zone.approach) continue;
      mover.inside = distance <= zone.radius;
      near.push(mover);
    }
    if (near.length < 2) continue;
    const occupied = near.some((mover) => mover.inside);
    if (occupied) {
      // The vehicle already in the disc keeps it. Anyone else, including a walker who has
      // stepped in, is held and pushed back to the rim so the two never share it.
      const keeper = near.filter((mover) => mover.inside).sort((a, b) => b.priority - a.priority)[0];
      for (const mover of near) {
        if (mover === keeper) continue;
        if (mover.inside) rewindToRim(mover.trip, node, zone.radius);
        else hold(mover.trip);
      }
      continue;
    }
    near.sort((a, b) => b.priority - a.priority || xz(a.at, node) - xz(b.at, node));
    for (const mover of near.slice(1)) hold(mover.trip);
  }
}
