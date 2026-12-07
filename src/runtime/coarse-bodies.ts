import { fromStation, poseOnCourse } from "../kernel/course.js";
import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";
import { courseSweep, overlaps, overlapsAny, sweptEnvelope, sweptEnvelopes, type Envelope } from "./clearance-geometry.js";
import { CoarseMovement } from "./coarse-movement.js";
import { FootJourney, footSlices } from "./foot-journey.js";
import { effectiveStopAt, refreshNavigation, reported, type GuidedTrip } from "./navigation-trip.js";
import { segmentLength, type NavigationWorld } from "./navigation-world.js";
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
  handoffDisplaced?: boolean;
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
      if (trip.waitingStopAt !== undefined && trip.progressSteps >= trip.waitingStopAt - 1e-10) travel.navigation = "waiting";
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

const courseLength = (path: ClearanceCourse): number => {
  let len = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!, b = path[i]!;
    len += segmentLength([a[1], a[2], a[3], a[4]], [b[1], b[2], b[3], b[4]]);
  }
  return len;
};

const separationDistance = (a: CoarseBodyView, b: CoarseBodyView): number =>
  (Math.max(a.size[0], a.size[1]) + Math.max(b.size[0], b.size[1])) / 2 + 0.5;

const buildOutgoingEnvelopes = (
  bodies: ReadonlyMap<string, CoarseBodyView>,
  outgoingPaths?: ReadonlyMap<string, readonly ClearanceCourse[]>
): Map<string, Envelope[]> => {
  const byBody = new Map<string, Envelope[]>();
  for (const body of bodies.values()) {
    const envs: Envelope[] = [];
    if (body.journey) {
      const frac = Math.min(1, Math.max(0, body.journey.progressSteps / Math.max(1, body.journey.totalSteps)));
      const poses = courseSweep(body.journey.path, frac, 1, poseOnCourse(body.journey.path, frac), fromStation(body.journey.path.at(-1)!));
      envs.push(...sweptEnvelopes(body.size, poses));
    } else {
      for (const path of outgoingPaths?.get(body.id) ?? []) {
        const poses = courseSweep(path, 0, 1, fromStation(path[0]!), fromStation(path.at(-1)!));
        envs.push(...sweptEnvelopes(body.size, poses));
      }
    }
    if (envs.length > 0) byBody.set(body.id, envs);
  }
  return byBody;
};

const findClearPose = (
  body: CoarseBodyView,
  origin: BodyPose,
  placed: readonly CoarseBodyView[],
  avoid: readonly Envelope[]
): { at: BodyPose; footprint: Envelope } => {
  const h = origin[3];
  const hitsPlaced = (fp: Envelope) => placed.some((other) => overlaps(fp, other.footprint));
  const hitsAvoid = (fp: Envelope) => avoid.length > 0 && overlapsAny([fp], avoid);
  let at: BodyPose = [...origin];
  let footprint = sweptEnvelope(body.size, [at]);
  let fallback: { at: BodyPose; footprint: Envelope } | undefined;
  // First back off straight along reverse heading so queued vehicles line up behind the stop bay,
  // unless backing straight lands on another body's outgoing course.
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const blocker = placed.find((other) => overlaps(footprint, other.footprint));
    if (!blocker) {
      if (!hitsAvoid(footprint)) return { at, footprint };
      fallback ??= { at, footprint };
      break;
    }
    const dist = separationDistance(body, blocker);
    at = [at[0] - Math.cos(h) * dist, at[1], at[2] - Math.sin(h) * dist, h];
    footprint = sweptEnvelope(body.size, [at]);
  }
  // Fallback: deterministic radial rings relative to heading (reverse, sides, diagonals, forward),
  // avoiding both placed footprints and every other body's outgoing course.
  const step = Math.max(body.size[0], body.size[1]) + 0.5;
  const offsets = [Math.PI, Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, (-3 * Math.PI) / 4, Math.PI / 4, -Math.PI / 4, 0];
  for (let ring = 1; ring <= 24; ring += 1) {
    const r = ring * step;
    for (const delta of offsets) {
      const a = h + delta;
      const cand: BodyPose = [origin[0] + Math.cos(a) * r, origin[1], origin[2] + Math.sin(a) * r, h];
      const fp = sweptEnvelope(body.size, [cand]);
      if (hitsPlaced(fp)) continue;
      if (!hitsAvoid(fp)) return { at: cand, footprint: fp };
      fallback ??= { at: cand, footprint: fp };
    }
  }
  return fallback ?? { at, footprint };
};

/**
 * Materializes stationary and moving bodies deterministically for `coarse -> full` handoff,
 * resolving co-located dwelling bodies and trailing overlaps with zero overlapping footprints
 * and without blocking any other body's outgoing course.
 */
export const materializeCoarseBodies = (
  bodies: ReadonlyMap<string, CoarseBodyView>,
  transit: Map<string, TransitState>,
  runSince?: ReadonlyMap<string, number>,
  outgoingPaths?: ReadonlyMap<string, readonly ClearanceCourse[]>
): number => {
  const placed: CoarseBodyView[] = [];
  const stationary: CoarseBodyView[] = [];
  const moving: CoarseBodyView[] = [];
  let outgoingByBody: Map<string, Envelope[]> | undefined;
  const avoidFor = (id: string): Envelope[] => {
    outgoingByBody ??= buildOutgoingEnvelopes(bodies, outgoingPaths);
    const out: Envelope[] = [];
    for (const [otherId, envs] of outgoingByBody) {
      if (otherId !== id) out.push(...envs);
    }
    return out;
  };

  for (const body of bodies.values()) {
    if (!body.journey) stationary.push(body);
    else moving.push(body);
  }

  // Earlier-arrived stationary bodies hold the stop bay; later co-located bodies back off cleanly.
  stationary.sort((a, b) => (runSince?.get(a.id) ?? -1) - (runSince?.get(b.id) ?? -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let displacedStationary = 0;
  for (const body of stationary) {
    const baseFp = sweptEnvelope(body.size, [body.at]);
    if (!placed.some((other) => overlaps(baseFp, other.footprint))) {
      body.footprint = baseFp;
      delete body.handoffDisplaced;
    } else {
      const resolved = findClearPose(body, body.at, placed, avoidFor(body.id));
      body.at = resolved.at;
      body.footprint = resolved.footprint;
      body.handoffDisplaced = true;
      displacedStationary += 1;
    }
    placed.push(body);
  }

  // Sort moving bodies by (departed, id) so trailing bodies back off behind lead bodies without swapping.
  moving.sort((a, b) => a.journey!.departed - b.journey!.departed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const body of moving) {
    const trip = body.journey!;
    let steps = Math.min(trip.totalSteps, Math.max(0, Math.round(trip.progressSteps)));
    const len = Math.max(1e-3, courseLength(trip.path));
    let at = poseOnCourse(trip.path, steps / Math.max(1, trip.totalSteps));
    let footprint = sweptEnvelope(body.size, [at]);

    for (let attempt = 0; attempt < 32; attempt += 1) {
      const blocker = placed.find((other) => overlaps(footprint, other.footprint));
      if (!blocker) break;
      const backoffMeters = separationDistance(body, blocker);
      const backoffSteps = Math.max(1, Math.ceil((backoffMeters / len) * trip.totalSteps));
      const nextSteps = Math.max(0, steps - backoffSteps);
      if (nextSteps === steps) {
        const resolved = findClearPose(body, at, placed, avoidFor(body.id));
        at = resolved.at;
        footprint = resolved.footprint;
        break;
      }
      steps = nextSteps;
      at = poseOnCourse(trip.path, steps / Math.max(1, trip.totalSteps));
      footprint = sweptEnvelope(body.size, [at]);
    }

    trip.progressSteps = steps;
    body.at = at;
    body.footprint = footprint;
    delete body.handoffDisplaced;
    for (const rider of trip.riders) {
      const tr = transit.get(rider);
      if (tr) {
        tr.progress = steps / Math.max(1, trip.totalSteps);
        delete tr.corridor;
      }
    }
    placed.push(body);
  }
  return moving.length + displacedStationary;
};
