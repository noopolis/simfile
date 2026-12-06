import { poseOnCourse } from "../kernel/course.js";
import type { BodyPose, ClearanceCourse, NavigationGates } from "../schema/movement.js";
import { segmentLength, type NavigationWorld } from "./navigation-world.js";

type Mapping = [pathProgress: number, tripProgress: number][];

interface Guidance {
  original: ClearanceCourse;
  end: number;
  originalSteps: number;
  pace: number;
  via: NavigationGates;
  version: number;
  detour?: boolean;
  report?: Mapping;
}

// One leg a vehicle may aim for: its own next leg first, then the legs beyond it.
export interface TripLeg {
  path: ClearanceCourse;
  via: NavigationGates;
  steps: number;
}

export interface GuidedTrip {
  path: ClearanceCourse;
  progressSteps: number;
  totalSteps: number;
  stopAt?: number;
  /** Temporary hold step for a closed timed opening (signal): mover waits without rerouting. */
  waitingStopAt?: number;
  /** Temporary hold step for cross-profile yielding at a shared node. */
  yieldStopAt?: number;
  /** Temporary pacing hold step to maintain linked group cohesion distance. */
  cohesionStopAt?: number;
  /** Profile network filter for profile-aware detours. */
  filterKey?: string;
  moverClasses?: ReadonlySet<string>;
  altitude?: readonly [number, number];
  navigation?: Guidance;
  // A service run lists its legs in order. When a closure leaves no route to the next
  // stop, the trip continues to the end of the first later leg it can still reach.
  legs?: TripLeg[];
  skipped?: number;
}

/** Effective upper step bound on `trip`, combining closure, timed-opening, yield, and cohesion holds. */
export const effectiveStopAt = (trip: GuidedTrip): number | undefined => {
  let limit = trip.stopAt;
  if (trip.waitingStopAt !== undefined && (limit === undefined || trip.waitingStopAt < limit)) limit = trip.waitingStopAt;
  if (trip.yieldStopAt !== undefined && (limit === undefined || trip.yieldStopAt < limit)) limit = trip.yieldStopAt;
  if (trip.cohesionStopAt !== undefined && (limit === undefined || trip.cohesionStopAt < limit)) limit = trip.cohesionStopAt;
  return limit;
};

export function guidance(path: ClearanceCourse, via: NavigationGates, steps: number): Guidance {
  const start = via[0][0], end = via.at(-1)![0];
  let previous = poseOnCourse(path, start);
  let length = 0;
  for (const [progress, x, y, z, heading] of path) {
    if (progress <= start || progress >= end) continue;
    const at: BodyPose = [x, y, z, heading];
    length += segmentLength(previous, at);
    previous = at;
  }
  length += segmentLength(previous, poseOnCourse(path, end));
  const pace = length / ((end - start) * steps);
  return { original: path, end, originalSteps: steps, pace, via, version: -1 };
}

// A longer detour still reports the original trip's progress from departure to arrival.
export function reported(trip: GuidedTrip, progress = trip.progressSteps / trip.totalSteps): number {
  const map = trip.navigation?.report;
  if (!map) return progress;
  if (progress <= 0) return map[0][1];
  for (let i = 1; i < map.length; i++) {
    const [end, to] = map[i];
    if (progress >= end) continue;
    const [start, from] = map[i - 1];
    return from + (to - from) * ((progress - start) / (end - start));
  }
  return 1;
}

function nextGate(via: NavigationGates, current: number, world: NavigationWorld): number {
  const epsilon = 1e-11;
  let gate = via.findIndex(([progress]) => progress >= current - epsilon);
  if (gate === 0 && via.length > 1) {
    // A stop inside a section: the body departs from within it and may clear it.
    const section = world.blocked(via[0][1], via[1][1]);
    if (!section || !world.within(via[0][1], section)) return gate;
    while (gate + 1 < via.length && world.blocked(via[gate][1], via[gate + 1][1]) === section) gate++;
    return gate;
  }
  if (gate <= 0 || current <= via[gate - 1][0] + epsilon) return gate;
  // Once inside a section, a body can clear its contiguous links before it must turn.
  const occupied = world.blocked(via[gate - 1][1], via[gate][1]);
  while (occupied && gate + 1 < via.length && world.blocked(via[gate][1], via[gate + 1][1]) === occupied) gate++;
  return gate;
}

function reroute(trip: GuidedTrip, nav: Guidance, world: NavigationWorld, nodes: number[], at: BodyPose,
  current: number, gate: number): void {
  const approach = nav.via[gate][0];
  const stations: ClearanceCourse = [[0, ...at]];
  const gates: NavigationGates = [];
  const report: Mapping = [[0, reported(trip, current)]];

  function addStation(time: number, pose: BodyPose): void {
    if (time > stations.at(-1)![0]) stations.push([time, ...pose]);
  }
  function addProgress(time: number, value: number): void {
    if (time > report.at(-1)![0]) report.push([time, value]);
  }

  // Finish the occupied approach before entering any replacement link.
  for (const [p, x, y, z, heading] of trip.path) {
    if (p > current && p < approach) addStation((p - current) * trip.totalSteps, [x, y, z, heading]);
  }
  let time = Math.max(0, (approach - current) * trip.totalSteps);
  let previous = time > 0 ? poseOnCourse(trip.path, approach) : at;
  addStation(time, previous);
  addProgress(time, reported(trip, approach));
  gates.push([time, nodes[0]]);

  const exit = poseOnCourse(nav.original, nav.end);
  for (let i = 1; i < nodes.length; i++) {
    const point = i === nodes.length - 1 ? exit : world.nodes[nodes[i]];
    time += segmentLength(previous, point) / nav.pace;
    addStation(time, point);
    gates.push([time, nodes[i]]);
    previous = point;
  }
  if (nodes.length === 1) {
    // A circular assignment can already be at its exit node.
    time++;
    addStation(time, exit);
  }
  addProgress(time, nav.end);

  // Keep the authored parking and stationary tail outside the road network.
  for (const [p, x, y, z, heading] of nav.original) {
    if (p > nav.end) addStation(time + (p - nav.end) * nav.originalSteps, [x, y, z, heading]);
  }
  const total = stations.at(-1)![0];
  addProgress(total, 1);
  for (const row of stations) row[0] /= total;
  for (const row of gates) row[0] /= total;
  for (const row of report) row[0] /= total;
  trip.path = stations;
  trip.totalSteps = total;
  trip.progressSteps = 0;
  nav.report = report;
  nav.via = gates;
  nav.detour = true;
}

export function refreshNavigation(trip: GuidedTrip, world: NavigationWorld, at: BodyPose): void {
  const nav = trip.navigation;
  if (!nav) return;
  nav.version = world.version;
  delete trip.stopAt;
  if (!world.closed.size) return;

  const current = trip.progressSteps / trip.totalSteps;
  const gate = nextGate(nav.via, current, world);
  if (gate < 0) return;
  for (let i = gate + 1; i < nav.via.length; i++) {
    if (!world.blocked(nav.via[i - 1][1], nav.via[i][1])) continue;
    const legs = trip.legs ?? [{ path: nav.original, via: [nav.via[0], nav.via.at(-1)!], steps: nav.originalSteps }];
    for (let j = 0; j < legs.length; j++) {
      const target = j === (trip.skipped ?? 0) ? nav.via.at(-1)![1] : legs[j].via.at(-1)![1];
      const nodes = world.route(nav.via[gate][1], target, trip.filterKey, trip.moverClasses, trip.altitude);
      if (!nodes) continue;
      if (j !== (trip.skipped ?? 0)) {
        nav.original = legs[j].path;
        nav.end = legs[j].via.at(-1)![0];
        nav.originalSteps = legs[j].steps;
        trip.skipped = j;
      }
      reroute(trip, nav, world, nodes, at, current, gate);
      return;
    }
    if (trip.legs && turnAround(trip, nav, world, at, current, gate, legs)) return;
    trip.stopAt = Math.max(trip.progressSteps, nav.via[gate][0] * trip.totalSteps);
    return;
  }
}

// A service vehicle cornered by a closure turns onto the nearest lane facing the other
// way, within a short reach, from which a later stop is still reachable.
function turnAround(trip: GuidedTrip, nav: Guidance, world: NavigationWorld, at: BodyPose, current: number,
  gate: number, legs: TripLeg[]): boolean {
  const from = world.nodes[nav.via[gate][1]];
  const candidates = world.nodes
    .map((pose, id) => ({ id, pose, d: Math.hypot(pose[0] - from[0], pose[2] - from[2]) }))
    .filter(({ pose, d }) => d > 1e-6 && d <= 6 && Math.abs(pose[1] - from[1]) < 0.5 && Math.cos(pose[3] - from[3]) < -0.7)
    .sort((a, b) => a.d - b.d || a.id - b.id);
  for (const { id } of candidates)
    for (let j = 0; j < legs.length; j++) {
      const nodes = world.route(id, legs[j].via.at(-1)![1], trip.filterKey, trip.moverClasses, trip.altitude);
      if (!nodes) continue;
      if (j !== (trip.skipped ?? 0)) {
        nav.original = legs[j].path;
        nav.end = legs[j].via.at(-1)![0];
        nav.originalSteps = legs[j].steps;
        trip.skipped = j;
      }
      reroute(trip, nav, world, [nav.via[gate][1], ...nodes], at, current, gate);
      return true;
    }
  return false;
}
