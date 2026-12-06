import { parseDurationSeconds } from "../kernel/duration.js";
import { progressAlong } from "../schema/map-courses.js";
import { distance, type Position } from "../schema/map-graph.js";
import { shortestWay } from "../schema/map-shortest.js";
import type { ThroughEntry } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import type { NavigationGates, NavigationSpec, WalkingCourse } from "../schema/movement.js";
import { linkAllowedForProfile, placeRestAllowed, profileFilterKey, resolveMovementProfile, type ResolvedMovementProfile } from "../schema/profiles.js";
import { actorWalkSpeed, standingNode } from "../schema/walking.js";

/** Whether anyone in the world has a walking speed or movement profile, so trips can be derived from the map. */
export const walksWithoutRoutes = (simfile: Simfile): boolean => simfile.movement?.walk_speed !== undefined
  || (simfile.movement_profiles !== undefined && Object.keys(simfile.movement_profiles).length > 0)
  || Object.values(simfile.actors ?? {}).some((actor) => actor.walk_speed !== undefined || actor.speed !== undefined)
  || Object.values(simfile.cohorts ?? {}).some((cohort) => cohort.params.walk_speed !== undefined || cohort.params.speed !== undefined);

/** The network as the map's shortest-way search reads it: positions and directed lengths. */
export interface WalkGraph {
  readonly positions: Position[];
  readonly outgoing: ReadonlyMap<number, number>[];
}

export const navigationWalkGraph = (
  navigation: Pick<NavigationSpec, "nodes" | "links">,
  classes?: ReadonlySet<string>,
  altitude?: readonly [number, number]
): WalkGraph => {
  const positions = navigation.nodes.map(([x, y, z]) => [x, y, z] as const);
  const outgoing = positions.map(() => new Map<number, number>());
  for (const [from, to, third, fourth] of navigation.links) {
    const options = typeof third === "object" ? third : fourth;
    if (!linkAllowedForProfile(options?.classes, positions[from]![1], positions[to]![1], classes, altitude)) continue;
    outgoing[from]!.set(to, distance(positions[from]!, positions[to]!));
  }
  return { positions, outgoing };
};

/** The shortest way between two nodes as gate markers, with progress by distance, and its length in metres. */
export const walkBetweenNodes = (graph: WalkGraph, from: number, to: number): { via: NavigationGates; length: number } | undefined => {
  if (from === to) return undefined;
  const way = shortestWay(graph, from, to);
  if (!way) return undefined;
  const progress = progressAlong(graph, way);
  const length = way.slice(1).reduce((sum, node, i) => sum + distance(graph.positions[way[i]!]!, graph.positions[node]!), 0);
  return { via: way.map((node, i) => [progress[i]!, node] as [number, number]), length };
};

/** Whole ticks a walk of `length` metres takes at `speed` m/s, rounded up, at least one. */
export const walkTicks = (length: number, speed: number, secondsPerTick: number): number =>
  Math.max(1, Math.ceil(length / speed / secondsPerTick - 1e-9));

/** A waypoint a walk passes and the progress at which it passes it. */
export interface WalkMark {
  place: string;
  progress: number;
}

export interface DerivedWalk {
  ticks: number;
  walk: WalkingCourse;
  /** The waypoints it passes, in order, for a walk with `through`. */
  through?: WalkMark[];
  /** Companions in a multi-rider party that lack a valid route or rest permission and must split out. */
  excluded?: readonly string[];
}

/**
 * One walk through `stops` in order: the shortest way between each two, joined, with progress
 * by distance and the progress at which it passes each stop. With an `origin` (a walker already
 * on its way) the walk starts there and steps to the first stop.
 */
export const joinWalk = (graph: WalkGraph, stops: readonly number[], origin?: Position): { via: NavigationGates; length: number; marks: number[] } | undefined => {
  const nodes = [stops[0]!], at = [0];
  const lead = origin ? distance(origin, graph.positions[stops[0]!]!) : 0;
  let length = lead;
  for (const stop of stops.slice(1)) {
    const last = nodes.at(-1)!;
    if (stop !== last) {
      const way = shortestWay(graph, last, stop);
      if (!way) return undefined;
      for (const node of way.slice(1)) {
        length += distance(graph.positions[nodes.at(-1)!]!, graph.positions[node]!);
        nodes.push(node);
      }
    }
    at.push(nodes.length - 1);
  }
  // A walker already standing where it is going takes one still step there.
  if (length <= 0) return origin && nodes.length === 1 ? { via: [[0, nodes[0]!], [1, nodes[0]!]], length: 0, marks: at.map(() => 1) } : undefined;
  let travelled = lead;
  const progress = nodes.map((node, i) => (travelled += i ? distance(graph.positions[nodes[i - 1]!]!, graph.positions[node]!) : 0) / length);
  if (!origin) progress.splice(0, progress.length, ...progressAlong(graph, nodes));
  return { via: nodes.map((node, i) => [progress[i]!, node] as [number, number]), length, marks: at.map((index) => progress[index]!) };
};

/**
 * Which waypoints a walk keeps: every required one, and each soft `{at, detour}` whose extra
 * walking, measured by `lengthVia` against the walk without it, costs at most `detour`.
 * Soft waypoints are settled in order, each against those kept before it and every required one.
 */
export const resolveThrough = (entries: readonly ThroughEntry[], speed: number,
  lengthVia: (places: readonly string[]) => number | undefined): string[] => {
  const kept: string[] = [];
  entries.forEach((entry, i) => {
    if (typeof entry === "string") return void kept.push(entry);
    const rest = entries.slice(i + 1).filter((later): later is string => typeof later === "string");
    const without = lengthVia([...kept, ...rest]), via = lengthVia([...kept, entry.at, ...rest]);
    if (via !== undefined && (without === undefined || (via - without) / speed <= parseDurationSeconds(entry.detour) + 1e-9)) kept.push(entry.at);
  });
  return kept;
};

/**
 * Walks derived from the network for moves no declared route serves. Each rider walks the
 * shortest way from where it stands at the origin to where it stands at the destination;
 * the party takes as long as its slowest member. Pure in the source, so results are cached.
 */
export const createDerivedWalking = (simfile: Simfile, secondsPerTick: number,
  speedOf: (rider: string) => number | undefined = (rider) => actorWalkSpeed(simfile, rider),
  profileOf: (rider: string) => ResolvedMovementProfile = (rider) => resolveMovementProfile(simfile, rider)) => {
  const navigation = simfile.navigation;
  if (!navigation) return undefined;
  const graphs = new Map<string, WalkGraph>();
  const graphFor = (classes?: ReadonlySet<string>, altitude?: readonly [number, number]): { key: string; graph: WalkGraph } => {
    const key = profileFilterKey(classes, altitude);
    let graph = graphs.get(key);
    if (!graph) {
      graph = navigationWalkGraph(navigation, classes, altitude);
      graphs.set(key, graph);
    }
    return { key, graph };
  };
  const cache = new Map<string, DerivedWalk | undefined>();
  // Ways between nodes are shared by everyone with the same profile filter who stands there, whatever their speed.
  const ways = new Map<string, ReturnType<typeof joinWalk>>();
  const join = (filterKey: string, graph: WalkGraph, stops: readonly number[], origin?: Position) => {
    if (origin) return joinWalk(graph, stops, origin);
    const key = filterKey === "" ? stops.join(">") : `${filterKey}\u0000${stops.join(">")}`;
    if (!ways.has(key)) ways.set(key, joinWalk(graph, stops));
    return ways.get(key);
  };
  const nodeAt = (rider: string, place: string) => standingNode(simfile, rider, place);
  /** The walk of one rider from `start` (or a pose on the way) through its waypoints to `to`. */
  const route = (rider: string, filterKey: string, graph: WalkGraph, start: number, to: string, through: readonly string[], origin?: Position) => {
    const end = nodeAt(rider, to), stops = through.map((place) => nodeAt(rider, place));
    if (end === undefined || stops.some((node) => node === undefined)) return undefined;
    return join(filterKey, graph, [start, ...stops as number[], end], origin);
  };
  /** The waypoints a rider keeps, soft ones measured on the map as declared. */
  const keep = (rider: string, filterKey: string, graph: WalkGraph, start: number, to: string, through: readonly ThroughEntry[], speed: number) =>
    resolveThrough(through, speed, (places) => route(rider, filterKey, graph, start, to, places)?.length);
  const derive = (riders: readonly string[], from: string, to: string, through: readonly ThroughEntry[]): DerivedWalk | undefined => {
    const toPlace = simfile.places[to];
    const legs = [];
    const excluded: string[] = [];
    let kept: string[] = [];
    for (const [i, rider] of riders.entries()) {
      const profile = profileOf(rider);
      const speed = speedOf(rider) ?? profile.speed;
      const start = nodeAt(rider, from);
      const restOk = placeRestAllowed(toPlace?.classes, profile.restClasses);
      const { key: filterKey, graph } = graphFor(profile.classes, profile.altitude);
      if (i === 0) {
        if (speed === undefined || start === undefined || !restOk) return undefined;
        kept = keep(rider, filterKey, graph, start, to, through, speed);
      } else if (speed === undefined || start === undefined || !restOk) {
        excluded.push(rider);
        continue;
      }
      const leg = route(rider, filterKey, graph, start, to, kept);
      if (!leg || (kept.length === 0 && leg.via.length < 2)) {
        if (i === 0) return undefined;
        excluded.push(rider);
        continue;
      }
      legs.push({ rider, via: leg.via, marks: leg.marks, ticks: walkTicks(leg.length, speed, secondsPerTick) });
    }
    const [lead, ...others] = legs;
    if (!lead) return undefined;
    const walk: WalkingCourse = { via: lead.via,
      ...(others.length > 0 && { by_agent: Object.fromEntries(others.map((leg) => [leg.rider, { via: leg.via }])) }) };
    return { ticks: Math.max(...legs.map((leg) => leg.ticks)), walk,
      ...(through.length > 0 && { through: kept.map((place, i) => ({ place, progress: lead.marks[i + 1]! })) }),
      ...(excluded.length > 0 && { excluded }) };
  };
  const derived = (riders: readonly string[], from: string, to: string, through: readonly ThroughEntry[] = []): DerivedWalk | undefined => {
    if (from === to && through.length === 0) return undefined;
    const key = JSON.stringify([riders, from, to, through]);
    if (!cache.has(key)) cache.set(key, derive(riders, from, to, through));
    return cache.get(key);
  };
  /** A walk for one rider already on its way, from where it stands (`origin`, nearest `start`) through its waypoints to `to`. */
  derived.fromHere = (rider: string, origin: Position, start: number, to: string, through: readonly ThroughEntry[] = []): DerivedWalk | undefined => {
    const profile = profileOf(rider);
    const speed = speedOf(rider) ?? profile.speed;
    if (speed === undefined) return undefined;
    if (!placeRestAllowed(simfile.places[to]?.classes, profile.restClasses)) return undefined;
    const { key: filterKey, graph } = graphFor(profile.classes, profile.altitude);
    const kept = keep(rider, filterKey, graph, start, to, through, speed);
    const leg = route(rider, filterKey, graph, start, to, kept, origin);
    return leg && { ticks: walkTicks(leg.length, speed, secondsPerTick), walk: { via: leg.via },
      ...(through.length > 0 && { through: kept.map((place, i) => ({ place, progress: leg.marks[i + 1]! })) }) };
  };
  /** A walk for one rider using an explicit movement profile and speed (used for mid-trip profile switches). */
  derived.forProfile = (rider: string, profile: ResolvedMovementProfile, speed: number, from: string, to: string,
    through: readonly ThroughEntry[] = []): DerivedWalk | undefined => {
    if (from === to && through.length === 0) return undefined;
    const start = nodeAt(rider, from);
    if (start === undefined || !placeRestAllowed(simfile.places[to]?.classes, profile.restClasses)) return undefined;
    const { key: filterKey, graph } = graphFor(profile.classes, profile.altitude);
    const kept = keep(rider, filterKey, graph, start, to, through, speed);
    const leg = route(rider, filterKey, graph, start, to, kept);
    if (!leg || (kept.length === 0 && leg.via.length < 2)) return undefined;
    return { ticks: walkTicks(leg.length, speed, secondsPerTick), walk: { via: leg.via },
      ...(through.length > 0 && { through: kept.map((place, i) => ({ place, progress: leg.marks[i + 1]! })) }) };
  };
  return derived;
};

export type DerivedWalking = NonNullable<ReturnType<typeof createDerivedWalking>>;
