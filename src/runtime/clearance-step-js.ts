import { fromStation } from "../kernel/course.js";
import type { BodyPose, BodySpec } from "../schema/movement.js";
import { resolveRoadDeadlocks, stepRoadBackOff, type RoadBodyNode, type RoadDeadlockState } from "./clearance-deadlock.js";
import { courseSweep, overlapsAny, poseOnCourse, samePose, sweptEnvelope, sweptEnvelopes, type Envelope } from "./clearance-geometry.js";
import { BoxGrid, GRID_MIN_ITEMS, unionBox } from "./clearance-grid.js";
import { effectiveStopAt, reported, type GuidedTrip } from "./navigation-trip.js";
import type { PrivateFootParty } from "./private-foot.js";
import { approachingBody, yieldingBodies, type Forecast } from "./profile-yield.js";

export interface JsClearanceJourney extends GuidedTrip {
  foot?: PrivateFootParty;
  departed: number;
  motion: number[];
  forecast?: Forecast;
}

export interface JsClearanceBody {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  place?: string;
  journey?: JsClearanceJourney;
  yieldPriority: number;
  trail?: BodyPose[];
  waiting: boolean;
  footprint: Envelope;
  stalledTicks?: number;
  deadlock?: RoadDeadlockState;
}

/** Pure JS 48-slice body sweep and deadlock resolution matching `ClearanceWorld.advanceBodies`. */
export const advanceBodiesJs = <B extends JsClearanceBody>(
  bodies: ReadonlyMap<string, B>,
  active: B[],
  tick: number,
  slicesPerTick: number
): void => {
  active.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));
  const deadlockNodes: RoadBodyNode[] = active.map((b) => {
    const trip = b.journey!, stop = effectiveStopAt(trip);
    const canDrive = !trip.foot?.approaching && !trip.foot?.docked && (stop === undefined || trip.progressSteps < stop);
    return {
      id: b.id,
      footprint: b.footprint,
      stalledTicks: b.stalledTicks,
      deadlock: b.deadlock,
      canDrive,
      nextSwept: canDrive ? approachingBody(b).next : undefined
    };
  });
  resolveRoadDeadlocks(deadlockNodes, yieldingBodies(active, 0).waiters, tick);
  for (let i = 0; i < active.length; i += 1) active[i]!.deadlock = deadlockNodes[i]!.deadlock;
  const rank = (b: B) => b.deadlock?.role === "winner" ? 0 : b.deadlock?.role === "loser" ? 2 : 1;
  active.sort((a, b) => rank(a) - rank(b) || a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : 1));

  const occupied = new Map<string, readonly Envelope[]>();
  for (let slice = 0; slice < slicesPerTick; slice += 1) {
    for (const body of bodies.values()) occupied.set(body.id, [body.footprint]);
    // The grid hands each mover the occupants whose bounds may meet its sweep; the rest cannot block it.
    const grid = occupied.size >= GRID_MIN_ITEMS ? new BoxGrid<string>([...bodies.values()].map((b) => b.footprint)) : undefined;
    if (grid) for (const body of bodies.values()) grid.insert(body.id, body.footprint);
    const { held: yieldToTraffic } = yieldingBodies(active, slice);
    for (const body of active) {
      const trip = body.journey!;
      const budget = trip.foot?.drivingBudget(slice) ?? 1;
      if (budget <= 0) {
        trip.motion.push(trip.foot!.progress(trip, (slice + 1) / slicesPerTick));
        body.trail!.push(body.at);
        continue;
      }
      const before = trip.progressSteps;
      if (body.deadlock?.role === "loser") {
        body.waiting = true;
        const backed = stepRoadBackOff(body.id, body.size, body.at, trip.path, before, trip.totalSteps, budget, occupied);
        if (backed) {
          grid?.insert(body.id, unionBox(occupied.get(body.id)!)!);
          body.at = backed.at;
          body.footprint = backed.footprint;
          trip.progressSteps = backed.progressSteps;
          delete trip.forecast;
        }
        trip.motion.push(trip.foot?.progress(trip, (slice + 1) / slicesPerTick) ?? reported(trip));
        body.trail!.push(body.at);
        continue;
      }
      const progress = before / trip.totalSteps;
      const limit = trip.foot?.drivingLimit(trip) ?? trip.totalSteps;
      const stop = effectiveStopAt(trip);
      const boundary = Math.min(stop ?? trip.totalSteps, limit);
      const step = trip.foot && before + budget >= boundary - 1e-10 ? boundary : Math.min(boundary, before + budget);
      const next = step / trip.totalSteps;
      // The exact dock pose survives fractional timestamps and becomes the next departure.
      const docking = !!trip.foot && step === limit;
      const to = docking ? fromStation(trip.path.at(-1)!) : poseOnCourse(trip.path, next);
      const poses = courseSweep(trip.path, progress, next, body.at, to);
      body.waiting = yieldToTraffic.has(body) || (stop !== undefined && step <= trip.progressSteps);
      const exactDock = docking && to.some((value, axis) => value !== body.at[axis]);
      if (!body.waiting && (poses.length > 2 || exactDock || !samePose(body.at, to))) {
        const swept = sweptEnvelopes(body.size, poses);
        const squeezePartners = body.deadlock?.role === "winner" && body.deadlock.squeeze ? body.deadlock.partners : undefined;
        for (const other of grid?.near(unionBox(swept)!) ?? occupied.keys()) {
          const space = occupied.get(other)!;
          if (other === body.id || squeezePartners?.has(other) || !overlapsAny(swept, space)) continue;
          const otherBody = bodies.get(other);
          if (
            otherBody
            && overlapsAny([body.footprint], space)
            && Math.hypot(to[0] - otherBody.at[0], to[2] - otherBody.at[2]) > Math.hypot(body.at[0] - otherBody.at[0], body.at[2] - otherBody.at[2]) + 1e-6
          ) {
            continue;
          }
          body.waiting = true;
          break;
        }
        if (!body.waiting) {
          delete body.place;
          body.at = to;
          body.footprint = sweptEnvelope(body.size, [to]);
          occupied.set(body.id, swept);
          grid?.insert(body.id, unionBox(swept)!);
        }
      }
      if (!body.waiting) {
        trip.progressSteps = step;
        trip.foot?.dock(trip, slice, step - before);
      }
      trip.motion.push(trip.foot?.progress(trip, (slice + 1) / slicesPerTick) ?? reported(trip));
      body.trail!.push(body.at);
    }
  }
};
