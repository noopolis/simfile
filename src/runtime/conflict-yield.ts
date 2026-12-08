// Holds movers short of a declared conflict disc until it is clear.
// The mover already inside finishes. Among those waiting, higher yield_priority goes first.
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
      for (const mover of near) if (!mover.inside) hold(mover.trip);
      continue;
    }
    near.sort((a, b) => b.priority - a.priority || xz(a.at, node) - xz(b.at, node));
    for (const mover of near.slice(1)) hold(mover.trip);
  }
}
