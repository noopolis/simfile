import { distance, type Position } from "../schema/map-graph.js";
import type { ThroughEntry } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import { joinWalk, resolveThrough, walksWithoutRoutes, walkTicks, type WalkGraph } from "./derived-walk.js";
import { DERIVED_WALK } from "./goal-types.js";
import { actorBoundSet, declaredRouteClosed, linkSections, type LinkSections } from "./planner-closures.js";
import type { PlannerWay } from "./planner-search.js";

const MAX_CLOSURE_STATES = 64;
const MAX_ACTOR_GRAPHS = 64;
const MAX_SPOT_MATRICES = 64;

/** Pre-indexed declared way with place indices for adjacency lookups. */
export interface IndexedWay {
  readonly way: PlannerWay;
  readonly fromIdx: number;
  readonly toIdx: number;
}

/** Mode-filtered adjacency lists and hub indices over declared routes. */
export interface ModeAdjacency {
  readonly forward: readonly (readonly IndexedWay[])[];
  readonly backward: readonly (readonly IndexedWay[])[];
  readonly forwardHubs: readonly number[];
  readonly backwardHubs: readonly number[];
}

/** All-pairs shortest open-graph walk distances between places, shared across walking speeds. */
export interface WalkLengths {
  readonly placeCount: number;
  /** Flat P x P matrix of distances in metres; -1 when unreachable or sharing a standing node. */
  readonly dist: Float64Array;
  /** True when two distinct places stand on the same map node (omitting their direct derived walk). */
  readonly hasSharedSpots: boolean;
}

/** Search inputs for indexed graph queries: places, mode-filtered declared adjacency, and optional walk distances. */
export interface PlannerSearchGraph {
  readonly places: readonly string[];
  readonly placeIndex: ReadonlyMap<string, number>;
  readonly adj: ModeAdjacency;
  readonly walks?: WalkLengths;
  readonly speed?: number;
  readonly secondsPerTick: number;
}

interface DeclaredIndex {
  readonly all: readonly PlannerWay[];
  readonly byMode: Map<string, ModeAdjacency>;
}

interface ClosureState {
  readonly closedSet: ReadonlySet<string>;
  openGraph?: WalkGraph;
  adjGraph?: readonly (readonly [number, number][])[];
  readonly declaredByActor: Map<string, DeclaredIndex>;
  readonly walksBySpots: Map<string, WalkLengths>;
}

const lruGet = <K, V>(map: Map<K, V>, key: K): V | undefined => {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
};

const lruSet = <K, V>(map: Map<K, V>, key: K, value: V, limit: number): void => {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key, value);
};

/** Builds mode-filtered forward and backward adjacency lists for declared routes. */
export const buildModeAdjacency = (ways: readonly PlannerWay[], placeIndex: ReadonlyMap<string, number>,
  mode: string | undefined): ModeAdjacency => {
  const count = placeIndex.size;
  const forward: IndexedWay[][] = Array.from({ length: count }, () => []);
  const backward: IndexedWay[][] = Array.from({ length: count }, () => []);
  for (const way of ways) {
    if (mode !== undefined && way.mode !== "walk" && way.mode !== mode) continue;
    const fromIdx = placeIndex.get(way.from), toIdx = placeIndex.get(way.to);
    if (fromIdx === undefined || toIdx === undefined) continue;
    const entry: IndexedWay = { way, fromIdx, toIdx };
    forward[fromIdx]!.push(entry);
    backward[toIdx]!.push(entry);
  }
  const forwardHubs: number[] = [], backwardHubs: number[] = [];
  for (let i = 0; i < count; i += 1) {
    if (forward[i]!.length > 0) forwardHubs.push(i);
    if (backward[i]!.length > 0) backwardHubs.push(i);
  }
  return { forward, backward, forwardHubs, backwardHubs };
};

/** Single-source Dijkstra distances on a directed node adjacency list with parallel array binary heap. */
const singleSourceDistances = (outgoing: readonly (readonly [number, number][])[],
  start: number, dist: Float64Array): void => {
  dist.fill(Number.POSITIVE_INFINITY);
  dist[start] = 0;
  const heapDist: number[] = [0], heapNode: number[] = [start];
  while (heapNode.length > 0) {
    const d = heapDist[0]!, u = heapNode[0]!;
    const lastD = heapDist.pop()!, lastU = heapNode.pop()!;
    if (heapNode.length > 0) {
      let i = 0;
      const n = heapNode.length;
      for (;;) {
        let child = (i << 1) + 1;
        if (child >= n) break;
        if (child + 1 < n && heapDist[child + 1]! < heapDist[child]!) child += 1;
        if (lastD <= heapDist[child]!) break;
        heapDist[i] = heapDist[child]!;
        heapNode[i] = heapNode[child]!;
        i = child;
      }
      heapDist[i] = lastD;
      heapNode[i] = lastU;
    }
    if (d !== dist[u]) continue;
    for (const [v, len] of outgoing[u]!) {
      const next = d + len;
      if (next >= dist[v]!) continue;
      dist[v] = next;
      let i = heapNode.length;
      heapDist.push(next);
      heapNode.push(v);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (next >= heapDist[parent]!) break;
        heapDist[i] = heapDist[parent]!;
        heapNode[i] = heapNode[parent]!;
        i = parent;
      }
      heapDist[i] = next;
      heapNode[i] = v;
    }
  }
};

/**
 * Computes all-pairs shortest walk distances between places in O(P) single-source Dijkstra passes
 * instead of O(P^2) pairwise searches. Matches `shortestWay` path lengths bit for bit.
 */
export const computeWalkLengths = (nodeCount: number, outgoing: readonly (readonly [number, number][])[],
  places: readonly string[], spots: ReadonlyMap<string, number>): WalkLengths => {
  const placeCount = places.length;
  const placeNodes = new Int32Array(placeCount);
  const byNode = new Map<number, number[]>();
  let hasSharedSpots = false;
  for (let i = 0; i < placeCount; i += 1) {
    const node = spots.get(places[i]!);
    if (node === undefined) {
      placeNodes[i] = -1;
      continue;
    }
    placeNodes[i] = node;
    const list = byNode.get(node);
    if (list) {
      hasSharedSpots = true;
      list.push(i);
    } else byNode.set(node, [i]);
  }
  const matrix = new Float64Array(placeCount * placeCount).fill(-1);
  const scratch = new Float64Array(nodeCount);
  for (const [startNode, fromIndices] of byNode) {
    singleSourceDistances(outgoing, startNode, scratch);
    for (let toIdx = 0; toIdx < placeCount; toIdx += 1) {
      const endNode = placeNodes[toIdx]!;
      if (endNode < 0 || endNode === startNode) continue;
      const d = scratch[endNode]!;
      if (!Number.isFinite(d)) continue;
      for (const fromIdx of fromIndices) if (fromIdx !== toIdx) matrix[fromIdx * placeCount + toIdx] = d;
    }
  }
  return { placeCount, dist: matrix, hasSharedSpots };
};

/**
 * Bounded LRU cache of speed-independent planner graphs, keyed by closure set, actor binding,
 * mode and standing spots. Walk speeds scale cached lengths at search time so continuous member
 * speeds never thrash the cache.
 */
export class PlannerGraphCache {
  readonly places: readonly string[];
  readonly placeIndex: ReadonlyMap<string, number>;
  readonly actorBound: ReadonlySet<string>;
  private readonly derivesWalks: boolean;
  private readonly routeIds: readonly string[];
  private readonly positions: Position[];
  private readonly links: { from: number; to: number; length: number; section?: string }[];
  private readonly sections: LinkSections;
  private readonly states = new Map<string, ClosureState>();

  constructor(private readonly simfile: Simfile, private readonly secondsPerTick: number) {
    this.places = Object.keys(simfile.places).sort();
    this.placeIndex = new Map(this.places.map((place, i) => [place, i]));
    this.derivesWalks = walksWithoutRoutes(simfile);
    this.routeIds = Object.keys(simfile.routes).sort();
    this.positions = (simfile.navigation?.nodes ?? []).map(([x, y, z]) => [x, y, z] as const);
    this.links = (simfile.navigation?.links ?? []).map(([from, to, third]) => ({
      from, to, length: distance(this.positions[from]!, this.positions[to]!), ...(typeof third === "string" && { section: third })
    }));
    this.sections = linkSections(simfile);
    this.actorBound = actorBoundSet(simfile);
  }

  /** Search graph for one actor, mode and closure state, reusing speed-independent indices. */
  searchGraph(closedKey: string, closed: readonly string[], actor: string, mode: string | undefined,
    spotsKey: string, spots: ReadonlyMap<string, number>, speed: number | undefined): PlannerSearchGraph {
    const state = this.stateOf(closedKey, closed);
    const declared = this.declaredFor(state, actor);
    const modeKey = mode ?? "";
    let adj = declared.byMode.get(modeKey);
    if (!adj) {
      adj = buildModeAdjacency(declared.all, this.placeIndex, mode);
      declared.byMode.set(modeKey, adj);
    }
    const walks = speed !== undefined && this.derivesWalks ? this.walksFor(state, spotsKey, spots) : undefined;
    return { places: this.places, placeIndex: this.placeIndex, adj, walks, speed, secondsPerTick: this.secondsPerTick };
  }

  /** With waypoints, the one walk through them that the snapshot leaves open; soft ones kept when worth their detour. */
  walkThrough(closedKey: string, closed: readonly string[], from: string, to: string, entries: readonly ThroughEntry[],
    spots: ReadonlyMap<string, number>, speed: number | undefined): PlannerWay[] {
    const start = spots.get(from), end = spots.get(to);
    if (speed === undefined || !this.derivesWalks || start === undefined || end === undefined) return [];
    const graph = this.openGraphOf(this.stateOf(closedKey, closed));
    const lengthVia = (places: readonly string[]) => {
      const stops = places.map((place) => spots.get(place));
      return stops.some((node) => node === undefined) ? undefined : joinWalk(graph, [start, ...stops as number[], end])?.length;
    };
    const kept = resolveThrough(entries, speed, lengthVia);
    const length = lengthVia(kept);
    return length === undefined ? [] : [{ from, to, way: DERIVED_WALK, mode: "walk", ticks: walkTicks(length, speed, this.secondsPerTick), through: kept }];
  }

  private stateOf(closedKey: string, closed: readonly string[]): ClosureState {
    const cached = lruGet(this.states, closedKey);
    if (cached) return cached;
    const state: ClosureState = { closedSet: new Set(closed), declaredByActor: new Map(), walksBySpots: new Map() };
    lruSet(this.states, closedKey, state, MAX_CLOSURE_STATES);
    return state;
  }

  private openGraphOf(state: ClosureState): WalkGraph {
    if (state.openGraph) return state.openGraph;
    const outgoing = this.positions.map(() => new Map<number, number>());
    for (const link of this.links)
      if (link.section === undefined || !state.closedSet.has(link.section)) outgoing[link.from]!.set(link.to, link.length);
    return state.openGraph = { positions: this.positions, outgoing };
  }

  private adjGraphOf(state: ClosureState): readonly (readonly [number, number][])[] {
    if (state.adjGraph) return state.adjGraph;
    return state.adjGraph = this.openGraphOf(state).outgoing.map((edges) => [...edges.entries()]);
  }

  private declaredFor(state: ClosureState, actor: string): DeclaredIndex {
    const boundActor = this.actorBound.has(actor) ? actor : "";
    const cached = lruGet(state.declaredByActor, boundActor);
    if (cached) return cached;
    const openGraph = () => this.openGraphOf(state);
    const all: PlannerWay[] = [];
    for (const id of this.routeIds) {
      const route = this.simfile.routes[id]!;
      const add = (from: string, to: string, reverse: boolean): void => {
        if (declaredRouteClosed(this.sections, this.simfile, route, actor, reverse, state.closedSet, openGraph)) return;
        const ride = route.ride && !("blocked" in route.ride) ? route.ride : undefined;
        const mode = route.mode ?? (ride ? this.simfile.services?.[ride.line]?.mode : undefined) ?? (route.walk ? "walk" : "route");
        all.push({ from, to, way: id, mode, ticks: route.travel_ticks, ...(ride && { ride: reverse
          ? { line: ride.line, board: ride.alight, alight: ride.board, access: ride.exit_ticks, exit: ride.access_ticks }
          : { line: ride.line, board: ride.board, alight: ride.alight, access: ride.access_ticks, exit: ride.exit_ticks } }) });
      };
      add(route.from, route.to, false);
      if (route.direction === "bidirectional") add(route.to, route.from, true);
    }
    const index: DeclaredIndex = { all, byMode: new Map() };
    lruSet(state.declaredByActor, boundActor, index, MAX_ACTOR_GRAPHS);
    return index;
  }

  private walksFor(state: ClosureState, spotsKey: string, spots: ReadonlyMap<string, number>): WalkLengths {
    const cached = lruGet(state.walksBySpots, spotsKey);
    if (cached) return cached;
    const lengths = computeWalkLengths(this.positions.length, this.adjGraphOf(state), this.places, spots);
    lruSet(state.walksBySpots, spotsKey, lengths, MAX_SPOT_MATRICES);
    return lengths;
  }
}
