import { fromStation, poseOnCourse } from "../kernel/course.js";
import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import { sweptEnvelope, type Envelope } from "./clearance-geometry.js";
import { CoarseMovement } from "./coarse-movement.js";
import { FootJourney, footSlices } from "./foot-journey.js";
import { effectiveStopAt, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { PrivateFootParty } from "./private-foot.js";
import type { ScheduledServices } from "./scheduled-services.js";
import type { TransitState } from "./types.js";

export interface CoarseJourneyView extends GuidedTrip {
  foot?: PrivateFootParty;
  goals?: string[];
  riders: readonly string[];
  departed: number;
  destination: string;
  motion: number[];
}

export interface CoarseBodyView {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  place?: string;
  journey?: CoarseJourneyView;
  profile?: string;
  classes?: ReadonlySet<string>;
  trail?: BodyPose[];
  motion?: number[];
  waiting: boolean;
  footprint: Envelope;
  heldAtStop?: boolean;
  skipped?: number;
  stall?: BodyPose;
  stalledTicks?: number;
  deadlock?: unknown;
}

/**
 * Advances all active bodies one tick in `coarse` fidelity without 48-slice swept-envelope
 * collision checks, road deadlock resolution, or per-slice trail/motion allocation.
 */
export const advanceCoarseBodies = (
  bodies: ReadonlyMap<string, CoarseBodyView>,
  exiting: Set<CoarseJourneyView>,
  navigation: NavigationWorld | undefined,
  tick: number,
  transit: Map<string, TransitState>
): void => {
  for (const trip of exiting) {
    const foot = trip.foot!;
    foot.beginTickCoarse();
    for (const id of trip.riders) {
      const state = transit.get(id);
      if (!state) continue;
      state.progress = foot.progress(trip, 1);
      foot.observeCoarse(state, tick);
    }
    if (foot.finished) exiting.delete(trip);
  }

  for (const body of bodies.values()) {
    delete body.trail;
    delete body.motion;
    body.waiting = false;
    const trip = body.journey;
    if (!trip) continue;
    trip.foot?.beginTickCoarse(trip);
    const nav = trip.navigation;
    if (!trip.foot?.approaching && nav && navigation && nav.version !== navigation.version) {
      refreshNavigation(trip, navigation, poseOnCourse(trip.path, trip.progressSteps / Math.max(1, trip.totalSteps)));
    }
    if (nav && navigation?.hasOpenings) {
      trip.waitingStopAt = navigation.openingStopStep(nav.via, trip.progressSteps, trip.totalSteps, tick, body.classes);
    } else {
      delete trip.waitingStopAt;
    }

    if (!trip.foot?.approaching && !trip.foot?.docked) {
      const before = trip.progressSteps;
      const limit = trip.foot?.drivingLimit(trip) ?? trip.totalSteps;
      const stop = effectiveStopAt(trip);
      const boundary = Math.min(stop ?? trip.totalSteps, limit);
      const nextSteps = Math.min(boundary, before + footSlices);
      body.waiting = nextSteps <= before;
      if (!body.waiting) {
        delete body.place;
        trip.progressSteps = nextSteps;
        trip.foot?.dockCoarse(trip);
      }
    }

    const remaining = trip.totalSteps - trip.progressSteps;
    for (const id of trip.riders) {
      const travel = transit.get(id);
      if (!travel) continue;
      delete travel.motion;
      delete travel.trail;
      delete travel.trailTimes;
      delete travel.at;
      travel.progress = trip.foot ? trip.foot.progress(trip, 1) : reported(trip);
      travel.arrivalTick = tick + Math.ceil(remaining / footSlices);
      trip.foot?.observeCoarse(travel, tick);
    }

    if (remaining <= 0) {
      body.place = trip.goals?.[trip.skipped ?? 0] ?? trip.destination;
      if (trip.skipped) body.skipped = trip.skipped;
      body.at = fromStation(trip.path.at(-1)!);
      body.footprint = sweptEnvelope(body.size, [body.at]);
      delete body.journey;
      delete body.stalledTicks;
      delete body.deadlock;
      if (trip.foot?.docked && !trip.foot.finished) exiting.add(trip);
    }
  }
};

/** Syncs `body.at` and `body.footprint` for active coarse bodies before sampling or handoff. */
export const syncCoarseBodyPoses = (bodies: ReadonlyMap<string, CoarseBodyView>): void => {
  for (const body of bodies.values()) {
    const trip = body.journey;
    if (!trip) continue;
    const frac = Math.min(1, Math.max(0, trip.progressSteps / Math.max(1, trip.totalSteps)));
    body.at = poseOnCourse(trip.path as ClearanceCourse, frac);
    body.footprint = sweptEnvelope(body.size, [body.at]);
  }
};

/** Transitions a ClearanceWorld's active walks, private feet, and service bookings into coarse mode. */
export const enterCoarseClearance = (
  navigation: NavigationWorld | undefined,
  existingCoarse: CoarseMovement | undefined,
  walks: ReadonlyMap<FootJourney, readonly string[]>,
  bodies: ReadonlyMap<string, CoarseBodyView>,
  exiting: ReadonlySet<CoarseJourneyView>,
  services: ScheduledServices | undefined,
  tick: number,
  transit: Map<string, TransitState>,
  unregisterWalk: (walk: FootJourney) => void
): CoarseMovement | undefined => {
  let coarse = existingCoarse;
  if (navigation) {
    navigation.coarseMode = true;
    coarse ??= new CoarseMovement(navigation);
    for (const [walk, riders] of [...walks]) {
      walk.release();
      coarse.trackWalk(walk, riders, tick, transit, unregisterWalk);
    }
  }
  for (const body of bodies.values()) body.journey?.foot?.release();
  for (const trip of exiting) trip.foot?.release();
  services?.enterCoarse(tick, transit);
  return coarse;
};
