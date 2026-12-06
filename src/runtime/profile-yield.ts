import type { BodyPose, BodySpec, ClearanceCourse, NavigationGates } from "../schema/movement.js";
import { courseHorizon, courseSweep, overlaps, poseOnCourse, sweptEnvelope, sweptEnvelopes, type Envelope } from "./clearance-geometry.js";
import type { RoadDeadlockState } from "./clearance-deadlock.js";
import type { FootJourney } from "./foot-journey.js";
import { footSlices } from "./foot-walker.js";
import { effectiveStopAt, type GuidedTrip } from "./navigation-trip.js";
import type { NavigationWorld } from "./navigation-world.js";
import type { FlowSample, TransitState } from "./types.js";

export interface Passage { space: Envelope; heading: number }
export interface Forecast { step: number; segments: Passage[]; next?: Envelope[] }

export interface ClearanceYieldBody {
  id: string;
  size: BodySpec["size"];
  at: BodyPose;
  footprint: Envelope;
  yieldPriority: number;
  deadlock?: RoadDeadlockState;
  journey?: GuidedTrip & {
    foot?: { approaching?: boolean; docked?: boolean; drivingBudget(slice: number): number };
    forecast?: Forecast;
  };
}

export function approachingBody(body: ClearanceYieldBody): Forecast {
  const trip = body.journey!;
  if (trip.foot?.approaching || trip.foot?.docked) return { step: trip.progressSteps, segments: [] };
  if (trip.forecast?.step === trip.progressSteps) return trip.forecast;
  const segments: Passage[] = [];
  const stopLimit = effectiveStopAt(trip) ?? trip.totalSteps;
  const span = Math.max(body.size[0], body.size[1]), start = trip.progressSteps / trip.totalSteps;
  const horizon = Math.min(stopLimit / trip.totalSteps, courseHorizon(trip.path, start, body.at, 2 * span));
  const ahead = horizon > start ? Math.ceil(horizon * trip.totalSteps) - trip.progressSteps : 0;
  const count = Math.min(32, Math.ceil(ahead));
  let previous = body.at, section = 0, poses = [body.at], previousProgress = start;
  for (let i = 1; i <= count; i++) {
    const progress = Math.min(stopLimit, trip.progressSteps + Math.ceil(ahead * i / count)) / trip.totalSteps;
    const end = poseOnCourse(trip.path, progress);
    const sweep = courseSweep(trip.path, previousProgress, progress, previous, end);
    for (let j = 1; j < sweep.length; j++) poses.push(sweep[j]!);
    section += Math.hypot(end[0] - previous[0], end[1] - previous[1], end[2] - previous[2]);
    if (section >= span / 2 || i === count) {
      segments.push({ space: sweptEnvelope(body.size, poses), heading: end[3] });
      poses = [end];
      section = 0;
    }
    previous = end;
    previousProgress = progress;
  }
  const end = Math.min(stopLimit, trip.progressSteps + 1) / trip.totalSteps;
  const next = segments.length ? sweptEnvelopes(body.size, courseSweep(trip.path, start, end, body.at, poseOnCourse(trip.path, end))) : undefined;
  trip.forecast = { step: trip.progressSteps, segments, next };
  return trip.forecast;
}

const inLaneAhead = (from: ClearanceYieldBody, other: ClearanceYieldBody): boolean => {
  const dx = other.at[0] - from.at[0], dz = other.at[2] - from.at[2];
  const x = Math.cos(from.at[3]), z = Math.sin(from.at[3]);
  const yaw = other.at[3] - from.at[3];
  const across = Math.abs(Math.cos(yaw)) * other.size[1] + Math.abs(Math.sin(yaw)) * other.size[0];
  return dx * x + dz * z > 0 && Math.abs(dz * x - dx * z) < (from.size[1] + across) / 2;
};

export function yieldingBodies<T extends ClearanceYieldBody>(active: readonly T[], slice: number): { held: Set<T>; waiters: Map<string, Set<string>> } {
  const held = new Set<T>();
  const waiters = new Map<string, Set<string>>();
  const addWait = (waiter: T, blocker: T) => {
    let set = waiters.get(waiter.id);
    if (!set) { set = new Set(); waiters.set(waiter.id, set); }
    set.add(blocker.id);
  };
  if (active.length < 2) return { held, waiters };
  for (const body of active) if (body.deadlock?.role === "loser") held.add(body);
  const passages = active.map(body => body.journey!.foot?.drivingBudget(slice) === 0
    ? { step: body.journey!.progressSteps, segments: [], next: undefined } : approachingBody(body));
  for (let i = 0; i < active.length; i++) {
    const first = active[i]!, a = passages[i]!.segments;
    if (held.has(first) || !a.length) continue;
    for (let j = i + 1; j < active.length; j++) {
      const second = active[j]!, b = passages[j]!.segments;
      if (held.has(second) || !b.length) continue;
      const crossing = a.some(p => b.some(q => Math.cos(p.heading - q.heading) < .92 && overlaps(p.space, q.space)));
      if (!crossing) continue;
      if (first.deadlock?.role === "winner" && first.deadlock.partners.has(second.id)) { held.add(second); addWait(second, first); continue; }
      if (second.deadlock?.role === "winner" && second.deadlock.partners.has(first.id)) { held.add(first); addWait(first, second); break; }
      const secondInside = a.some(p => overlaps(p.space, second.footprint));
      const firstInside = b.some(q => overlaps(q.space, first.footprint));
      if (!secondInside && !firstInside && first.yieldPriority !== second.yieldPriority) {
        if (first.yieldPriority < second.yieldPriority) { held.add(first); addWait(first, second); break; }
        held.add(second); addWait(second, first); continue;
      }
      if (secondInside && firstInside) {
        const followsSecond = inLaneAhead(first, second), followsFirst = inLaneAhead(second, first);
        if (followsSecond && !followsFirst) { held.add(first); addWait(first, second); break; }
        if (followsFirst && !followsSecond) { held.add(second); addWait(second, first); continue; }
      }
      if (secondInside && !firstInside) {
        if (b.some(q => passages[i]!.next!.some(s => overlaps(q.space, s)))) { held.add(first); addWait(first, second); break; }
      } else if (a.some(p => passages[j]!.next!.some(s => overlaps(p.space, s)))) { held.add(second); addWait(second, first); }
    }
  }
  return { held, waiters };
}

export function fromStallCourse(stall: BodyPose, path: ClearanceCourse, via: NavigationGates | undefined, steps: number) {
  const share = footSlices / (steps + footSlices);
  const scale = (p: number) => share + (1 - share) * p;
  return {
    path: [[0, ...stall], ...path.map(([p, ...pose]) => [scale(p), ...pose])] as ClearanceCourse,
    via: via?.map(([p, node]) => [scale(p), node]) as NavigationGates | undefined,
    steps: steps + footSlices
  };
}

/** Minimal view of a moving clearance body needed for shared-node yielding and flow sampling. */
export interface YieldBodyView {
  readonly id: string;
  readonly profile?: string;
  readonly yieldPriority: number;
  readonly at: BodyPose;
  readonly size: BodySpec["size"];
  readonly departed: number;
  readonly riders: readonly string[];
  readonly trip: GuidedTrip;
}

interface NodeClaim {
  readonly kind: "foot" | "body";
  readonly inFootTraffic: boolean;
  readonly fromNode: number;
  readonly id: string;
  readonly profileKey: string;
  readonly priority: number;
  readonly departed: number;
  readonly atY: number;
  readonly height: number;
  readonly occupying: boolean;
  readonly gateStep: number;
  readonly trip: GuidedTrip;
  readonly holdMargin: number;
}

const verticalOverlap = (a: { atY: number; height: number }, b: { atY: number; height: number }): boolean =>
  Math.abs(a.atY - b.atY) < (a.height + b.height) / 2;

const viaSegmentIndex = (via: NavigationGates, progress: number): number => {
  let lo = 0, hi = via.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (via[mid]![0] <= progress) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(via.length - 1, Math.max(1, lo));
};

const viaCorridor = (world: NavigationWorld, via: NavigationGates | undefined, progress: number): string | undefined => {
  if (!via || via.length < 2) return undefined;
  const idx = viaSegmentIndex(via, progress);
  return world.corridorOf(via[idx - 1]![1], via[idx]![1]);
};

const collectTripClaims = (
  claims: Map<number, NodeClaim[]>,
  world: NavigationWorld,
  kind: "foot" | "body",
  inFootTraffic: boolean,
  id: string,
  profileKey: string,
  priority: number,
  departed: number,
  at: BodyPose,
  radius: number,
  height: number,
  trip: GuidedTrip
): void => {
  const via = trip.navigation?.via;
  if (!via || via.length < 2) return;
  const curP = trip.progressSteps / trip.totalSteps;
  const nextP = Math.min(1, (trip.progressSteps + footSlices) / trip.totalSteps);
  const eps = 1e-10;
  const push = (node: number, fromNode: number, occupying: boolean, gateStep: number) => {
    const list = claims.get(node);
    const holdMargin = Math.min(footSlices * 0.25, Math.max(1, trip.totalSteps * 0.02));
    const entry: NodeClaim = { kind, inFootTraffic, fromNode, id, profileKey, priority, departed, atY: at[1], height, occupying, gateStep, trip, holdMargin };
    if (list) list.push(entry);
    else claims.set(node, [entry]);
  };
  const startIdx = Math.max(0, viaSegmentIndex(via, curP) - 1);
  for (let i = startIdx; i < via.length; i += 1) {
    const [gateP, node] = via[i]!;
    const fromNode = i > 0 ? via[i - 1]![1] : -1;
    const nodePose = world.nodes[node];
    if (!nodePose) continue;
    const dist = Math.hypot(at[0] - nodePose[0], at[2] - nodePose[2]);
    if (curP > eps && curP < 1 - eps && dist <= radius + 0.5 && Math.abs(at[1] - nodePose[1]) < (height + 1) / 2) {
      push(node, fromNode, true, gateP * trip.totalSteps);
    } else if (gateP >= curP - eps && gateP <= nextP + eps && i > 0) {
      push(node, fromNode, false, gateP * trip.totalSteps);
    } else if (gateP > nextP + eps) break;
  }
};

const compareWinners = (a: NodeClaim, b: NodeClaim): number =>
  (a.occupying !== b.occupying ? (a.occupying ? -1 : 1) : 0)
  || (b.priority - a.priority)
  || (a.departed - b.departed)
  || (a.profileKey < b.profileKey ? -1 : a.profileKey > b.profileKey ? 1 : 0)
  || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface LinkMover {
  readonly id: string;
  readonly trip: GuidedTrip;
  readonly segStartP: number;
  readonly segSpanP: number;
  readonly posM: number;
  plannedNextPosM: number;
  readonly lenM: number;
  readonly atY: number;
  readonly height: number;
  readonly departed: number;
  readonly priority: number;
}

const applyProfileLinkSpacing = (
  world: NavigationWorld,
  walks: ReadonlyMap<FootJourney, readonly string[]>,
  transit: ReadonlyMap<string, TransitState>
): void => {
  const nodeCount = world.nodes.length;
  const byLink = new Map<number, { from: number; to: number; length: number; lanes: number; movers: LinkMover[] }>();
  for (const [walk, riders] of walks) {
    if (walk.done || walk.inFootTraffic || walk.isCoarse) continue;
    const via = walk.trip.navigation?.via;
    if (!via || via.length < 2) continue;
    const curP = walk.trip.progressSteps / walk.trip.totalSteps;
    const idx = viaSegmentIndex(via, curP);
    const from = via[idx - 1]![1], to = via[idx]![1];
    const info = world.linkInfo(from, to);
    if (!info) continue;
    const segStartP = via[idx - 1]![0], segEndP = via[idx]![0];
    const segSpanP = Math.max(1e-9, segEndP - segStartP);
    const posM = ((curP - segStartP) / segSpanP) * info.length;
    const limit = effectiveStopAt(walk.trip) ?? walk.trip.totalSteps;
    const nextSteps = Math.min(limit, walk.trip.progressSteps + footSlices);
    const plannedNextPosM = ((nextSteps / walk.trip.totalSteps - segStartP) / segSpanP) * info.length;
    const actor = riders[0] ?? walk.actorId;
    const profile = walk.profile;
    const key = from * nodeCount + to;
    let bucket = byLink.get(key);
    if (!bucket) {
      bucket = { from, to, length: info.length, lanes: info.lanes ?? 1, movers: [] };
      byLink.set(key, bucket);
    }
    bucket.movers.push({
      id: actor, trip: walk.trip, segStartP, segSpanP, posM, plannedNextPosM,
      lenM: profile?.size?.[0] ?? profile?.diameter ?? world.feet?.spacing ?? 0.65,
      atY: walk.pose.at?.[1] ?? 0, height: profile?.size?.[2] ?? 1.7,
      departed: transit.get(actor)?.departedAt ?? 0, priority: profile?.yieldPriority ?? 0
    });
  }
  for (const bucket of byLink.values()) {
    if (bucket.movers.length < 2) continue;
    bucket.movers.sort((a, b) =>
      b.posM - a.posM || a.departed - b.departed || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const placed: LinkMover[] = [];
    for (const mover of bucket.movers) {
      let seen = 0;
      let ahead: LinkMover | undefined;
      for (let i = placed.length - 1; i >= 0; i -= 1) {
        if (!verticalOverlap(placed[i]!, mover)) continue;
        seen += 1;
        if (seen === bucket.lanes) { ahead = placed[i]!; break; }
      }
      if (ahead) {
        const minGap = (ahead.lenM + mover.lenM) * 0.5 + 0.5;
        const maxPosM = ahead.plannedNextPosM - minGap;
        if (mover.plannedNextPosM > maxPosM) {
          const clampedPosM = Math.max(mover.posM, maxPosM);
          const stopP = mover.segStartP + (clampedPosM / bucket.length) * mover.segSpanP;
          const stopStep = Math.max(mover.trip.progressSteps, stopP * mover.trip.totalSteps);
          if (mover.trip.yieldStopAt === undefined || stopStep < mover.trip.yieldStopAt) {
            mover.trip.yieldStopAt = stopStep;
          }
          mover.plannedNextPosM = clampedPosM;
        }
      }
      placed.push(mover);
    }
  }
};

/**
 * Resolves shared-node right-of-way (cross-profile and same-profile for non-FootTraffic movers)
 * and longitudinal following-distance queuing along directed links for all non-FootTraffic profiles.
 */
export const applySharedNodeYielding = (
  world: NavigationWorld,
  walks: ReadonlyMap<FootJourney, readonly string[]>,
  bodies: readonly YieldBodyView[],
  transit: ReadonlyMap<string, TransitState>
): void => {
  for (const walk of walks.keys()) delete walk.trip.yieldStopAt;
  for (const body of bodies) delete body.trip.yieldStopAt;
  if (walks.size + bodies.length < 2) return;

  const claims = new Map<number, NodeClaim[]>();
  for (const [walk, riders] of walks) {
    if (walk.done || walk.isCoarse) continue;
    const actor = riders[0] ?? walk.actorId;
    const at = walk.pose.at;
    if (!at) continue;
    const profile = walk.profile;
    const radius = (profile?.diameter ?? world.feet?.spacing ?? 0.65) * 0.5;
    const height = profile?.size?.[2] ?? 1.7;
    const departed = transit.get(actor)?.departedAt ?? 0;
    collectTripClaims(claims, world, "foot", walk.inFootTraffic, actor, profile?.id ?? "__foot", profile?.yieldPriority ?? 0, departed, at, radius, height, walk.trip);
  }
  for (const body of bodies) {
    const radius = Math.max(body.size[0], body.size[1]) * 0.5;
    collectTripClaims(claims, world, "body", false, body.id, body.profile ?? "__body", body.yieldPriority, body.departed, body.at, radius, body.size[2], body.trip);
  }
  for (const list of claims.values()) {
    if (list.length < 2 || list.every((c) => c.inFootTraffic)) continue;
    list.sort(compareWinners);
    const winners: NodeClaim[] = [];
    const seenBands = new Set<string>();
    for (const claim of list) {
      const blocked = !claim.occupying && winners.some((w) =>
        !(w.inFootTraffic && claim.inFootTraffic)
        && !(w.profileKey === claim.profileKey && w.kind === claim.kind && w.fromNode === claim.fromNode)
        && verticalOverlap(w, claim));
      if (!blocked) {
        const band = `${claim.atY}|${claim.height}|${claim.inFootTraffic ? 1 : 0}|${claim.occupying ? 1 : 0}|${claim.profileKey}|${claim.kind}|${claim.fromNode}`;
        if (!seenBands.has(band)) { seenBands.add(band); winners.push(claim); }
        continue;
      }
      const stopStep = Math.max(claim.trip.progressSteps, claim.gateStep - claim.holdMargin);
      if (claim.trip.yieldStopAt === undefined || stopStep < claim.trip.yieldStopAt) claim.trip.yieldStopAt = stopStep;
    }
  }
  applyProfileLinkSpacing(world, walks, transit);
};

const sortedCounts = (counts: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...counts].filter(([, count]) => count > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

const bump = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

/** Computes per-profile and per-corridor flow counts across all active movers for one tick sample. */
export const computeFlowSample = (
  world: NavigationWorld | undefined,
  walkByActor: ReadonlyMap<string, FootJourney>,
  bodies: readonly YieldBodyView[],
  transit: ReadonlyMap<string, TransitState>
): FlowSample => {
  const byProfile = new Map<string, number>();
  const byCorridor = new Map<string, number>();
  for (const [actor, state] of transit) {
    const walk = walkByActor.get(actor);
    const profile = state.profile ?? walk?.profile?.id ?? state.mode ?? "walk";
    const corridor = walk?.currentCorridor() ?? state.service ?? state.route ?? `${state.from}>${state.to}`;
    bump(byProfile, profile);
    bump(byCorridor, corridor);
  }
  for (const body of bodies) {
    if (body.riders.length > 0 || !body.profile) continue;
    const corridor = world ? viaCorridor(world, body.trip.navigation?.via, body.trip.progressSteps / body.trip.totalSteps) : undefined;
    bump(byProfile, body.profile);
    if (corridor) bump(byCorridor, corridor);
  }
  return { byProfile: sortedCounts(byProfile), byCorridor: sortedCounts(byCorridor) };
};

/** Computes per-cohort, per-profile, and per-corridor crowd flow counts across all active cohort movers (coarse and full). */
export const computeCrowdFlows = (
  walkByActor: ReadonlyMap<string, FootJourney>,
  transit: ReadonlyMap<string, TransitState>,
  cohortOf: (actor: string) => string | undefined
): { byCohort: Record<string, number>; byProfile: Record<string, number>; byCorridor: Record<string, number> } => {
  const byCohort = new Map<string, number>();
  const byProfile = new Map<string, number>();
  const byCorridor = new Map<string, number>();
  for (const [actor, state] of transit) {
    const cohort = cohortOf(actor);
    if (cohort === undefined) continue;
    bump(byCohort, cohort);
    const walk = walkByActor.get(actor);
    const profile = state.profile ?? walk?.profile?.id ?? state.mode ?? "walk";
    const corridor = walk?.currentCorridor() ?? state.service ?? state.route ?? `${state.from}>${state.to}`;
    bump(byProfile, profile);
    bump(byCorridor, corridor);
  }
  return { byCohort: sortedCounts(byCohort), byProfile: sortedCounts(byProfile), byCorridor: sortedCounts(byCorridor) };
};
