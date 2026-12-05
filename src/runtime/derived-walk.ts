import { progressAlong } from "../schema/map-courses.js";
import { distance, type Position } from "../schema/map-graph.js";
import { shortestWay } from "../schema/map-shortest.js";
import type { Simfile } from "../schema/model.js";
import type { NavigationGates, NavigationSpec, WalkingCourse } from "../schema/movement.js";
import { actorWalkSpeed, standingNode } from "../schema/walking.js";

/** The network as the map's shortest-way search reads it: positions and directed lengths. */
export interface WalkGraph {
  readonly positions: Position[];
  readonly outgoing: ReadonlyMap<number, number>[];
}

export const navigationWalkGraph = (navigation: Pick<NavigationSpec, "nodes" | "links">): WalkGraph => {
  const positions = navigation.nodes.map(([x, y, z]) => [x, y, z] as const);
  const outgoing = positions.map(() => new Map<number, number>());
  for (const [from, to] of navigation.links) outgoing[from]!.set(to, distance(positions[from]!, positions[to]!));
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

export interface DerivedWalk {
  ticks: number;
  walk: WalkingCourse;
}

/**
 * Walks derived from the network for moves no declared route serves. Each rider walks the
 * shortest way from where it stands at the origin to where it stands at the destination;
 * the party takes as long as its slowest member. Pure in the source, so results are cached.
 */
export const createDerivedWalking = (simfile: Simfile, secondsPerTick: number) => {
  const navigation = simfile.navigation;
  if (!navigation) return undefined;
  const graph = navigationWalkGraph(navigation);
  const cache = new Map<string, DerivedWalk | undefined>();
  const derive = (riders: readonly string[], from: string, to: string): DerivedWalk | undefined => {
    const legs = [];
    for (const rider of riders) {
      const speed = actorWalkSpeed(simfile, rider);
      const start = standingNode(simfile, rider, from), end = standingNode(simfile, rider, to);
      if (speed === undefined || start === undefined || end === undefined) return undefined;
      const leg = walkBetweenNodes(graph, start, end);
      if (!leg) return undefined;
      legs.push({ rider, via: leg.via, ticks: walkTicks(leg.length, speed, secondsPerTick) });
    }
    const [lead, ...others] = legs;
    if (!lead) return undefined;
    const walk: WalkingCourse = { via: lead.via,
      ...(others.length > 0 && { by_agent: Object.fromEntries(others.map((leg) => [leg.rider, { via: leg.via }])) }) };
    return { ticks: Math.max(...legs.map((leg) => leg.ticks)), walk };
  };
  return (riders: readonly string[], from: string, to: string): DerivedWalk | undefined => {
    if (from === to) return undefined;
    const key = JSON.stringify([riders, from, to]);
    if (!cache.has(key)) cache.set(key, derive(riders, from, to));
    return cache.get(key);
  };
};
