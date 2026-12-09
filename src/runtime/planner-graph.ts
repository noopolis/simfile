import { distance, type Position } from "../schema/map-graph.js";
import type { ThroughEntry } from "../schema/goals.js";
import type { Simfile } from "../schema/model.js";
import { linkAllowedForProfile, placeRestAllowed, profileFilterKey, type ResolvedMovementProfile } from "../schema/profiles.js";
import { joinWalk, resolveThrough, walksWithoutRoutes, walkTicks, type WalkGraph } from "./derived-walk.js";
import { DERIVED_WALK } from "./goal-types.js";
import { actorBoundSet, declaredRouteClosed, linkSections, type LinkSections } from "./planner-closures.js";
import { OpeningDelayIndex } from "./planner-openings.js";
import type { PlannerWay } from "./planner-search.js";
import { computeBaseWalkLengths, computeWalkLengths, patchWalkLengths, type BaseWalkLengths, type WalkLengths } from "./planner-walk-lengths.js";

export { computeWalkLengths, type WalkLengths } from "./planner-walk-lengths.js";

const MAX_CLOSURE_STATES = 64;
const MAX_ACTOR_GRAPHS = 64;
const MAX_SPOT_MATRICES = 64;
/** Cap on the base's place-to-extra-node distances (P x X); larger worlds recompute each actor's matrix. */
const MAX_EXTRA_DISTANCES = 4_000_000;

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

/** Search inputs for indexed graph queries: places, mode-filtered declared adjacency, and optional walk distances. */
export interface PlannerSearchGraph {
  readonly places: readonly string[];
  readonly placeIndex: ReadonlyMap<string, number>;
  readonly adj: ModeAdjacency;
  readonly walks?: WalkLengths;
  readonly speed?: number;
  readonly derivedMode?: string;
  readonly secondsPerTick: number;
}

interface DeclaredIndex {
  readonly all: readonly PlannerWay[];
  readonly byMode: Map<string, ModeAdjacency>;
}

interface ClosureState {
  readonly closedSet: ReadonlySet<string>;
  openGraph?: WalkGraph;
  readonly openGraphsByProfile: Map<string, WalkGraph>;
  adjGraph?: readonly (readonly [number, number][])[];
  readonly adjGraphsByProfile: Map<string, readonly (readonly [number, number, number][])[]>;
  readonly declaredByActor: Map<string, DeclaredIndex>;
  readonly walksBySpots: Map<string, WalkLengths>;
  readonly baseWalks: Map<string, BaseWalkLengths>;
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
  private readonly links: { from: number; to: number; length: number; section?: string; classes?: readonly string[] }[];
  private readonly openings: OpeningDelayIndex;
  private readonly sections: LinkSections;
  private readonly states = new Map<string, ClosureState>();
  private readonly defaultSpots: ReadonlyMap<string, number>;
  /** Standing nodes actors declare for themselves (`foot_starts`, `foot_places`), sorted. */
  private readonly extraNodes: readonly number[];

  constructor(private readonly simfile: Simfile, private readonly secondsPerTick: number) {
    this.places = Object.keys(simfile.places).sort();
    this.placeIndex = new Map(this.places.map((place, i) => [place, i]));
    this.derivesWalks = walksWithoutRoutes(simfile);
    this.routeIds = Object.keys(simfile.routes).sort();
    this.positions = (simfile.navigation?.nodes ?? []).map(([x, y, z]) => [x, y, z] as const);
    this.links = (simfile.navigation?.links ?? []).map(([from, to, third, fourth]) => {
      const options = typeof third === "object" ? third : fourth;
      return {
        from, to, length: distance(this.positions[from]!, this.positions[to]!),
        ...(typeof third === "string" && { section: third }),
        ...(options?.classes && { classes: options.classes })
      };
    });
    this.openings = new OpeningDelayIndex(simfile.navigation?.openings);
    this.sections = linkSections(simfile);
    this.actorBound = actorBoundSet(simfile);
    this.defaultSpots = new Map(this.places.flatMap((place) => {
      const at = simfile.places[place]!.at;
      return at === undefined ? [] : [[place, at] as const];
    }));
    const navigation = simfile.navigation;
    const extras = [...new Set([...Object.values(navigation?.foot_starts ?? {}),
      ...Object.values(navigation?.foot_places ?? {}).flatMap((byPlace) => Object.values(byPlace))])].sort((a, b) => a - b);
    this.extraNodes = extras.length * this.places.length <= MAX_EXTRA_DISTANCES ? extras : [];
  }

  /** Search graph for one actor, mode and closure state, reusing speed-independent indices. */
  searchGraph(closedKey: string, closed: readonly string[], actor: string, mode: string | undefined,
    spotsKey: string, spots: ReadonlyMap<string, number>, speed: number | undefined,
    profile?: ResolvedMovementProfile): PlannerSearchGraph {
    const state = this.stateOf(closedKey, closed);
    const declared = this.declaredFor(state, actor);
    const modeKey = mode ?? "";
    let adj = declared.byMode.get(modeKey);
    if (!adj) {
      adj = buildModeAdjacency(declared.all, this.placeIndex, mode);
      declared.byMode.set(modeKey, adj);
    }
    const derivedMode = profile?.id ?? "walk";
    const filterKey = profile ? profileFilterKey(profile.classes, profile.altitude) : "";
    const walks = speed !== undefined && this.derivesWalks
      ? this.walksFor(state, spotsKey, spots, filterKey, profile?.classes, profile?.altitude, speed)
      : undefined;
    return { places: this.places, placeIndex: this.placeIndex, adj, walks, speed, derivedMode, secondsPerTick: this.secondsPerTick };
  }

  /** With waypoints, the one walk through them that the snapshot leaves open; soft ones kept when worth their detour. */
  walkThrough(closedKey: string, closed: readonly string[], from: string, to: string, entries: readonly ThroughEntry[],
    spots: ReadonlyMap<string, number>, speed: number | undefined, profile?: ResolvedMovementProfile): PlannerWay[] {
    const start = spots.get(from), end = spots.get(to);
    if (speed === undefined || !this.derivesWalks || start === undefined || end === undefined) return [];
    if (!placeRestAllowed(this.simfile.places[to]?.classes, profile?.restClasses)) return [];
    const state = this.stateOf(closedKey, closed);
    const filterKey = profile ? profileFilterKey(profile.classes, profile.altitude) : "";
    const graph = this.openGraphOf(state, filterKey, profile?.classes, profile?.altitude);
    const lengthVia = (places: readonly string[]) => {
      const stops = places.map((place) => spots.get(place));
      return stops.some((node) => node === undefined) ? undefined : joinWalk(graph, [start, ...stops as number[], end])?.length;
    };
    const kept = resolveThrough(entries, speed, lengthVia);
    const length = lengthVia(kept);
    const mode = profile?.id ?? "walk";
    return length === undefined ? [] : [{ from, to, way: DERIVED_WALK, mode, ticks: walkTicks(length, speed, this.secondsPerTick), through: kept }];
  }

  private stateOf(closedKey: string, closed: readonly string[]): ClosureState {
    const cached = lruGet(this.states, closedKey);
    if (cached) return cached;
    const state: ClosureState = {
      closedSet: new Set(closed), openGraphsByProfile: new Map(), adjGraphsByProfile: new Map(),
      declaredByActor: new Map(), walksBySpots: new Map(), baseWalks: new Map()
    };
    lruSet(this.states, closedKey, state, MAX_CLOSURE_STATES);
    return state;
  }

  private openGraphOf(state: ClosureState, filterKey = "", classes?: ReadonlySet<string>, altitude?: readonly [number, number]): WalkGraph {
    if (filterKey === "" && state.openGraph) return state.openGraph;
    if (filterKey !== "") {
      const cached = state.openGraphsByProfile.get(filterKey);
      if (cached) return cached;
    }
    const outgoing = this.positions.map(() => new Map<number, number>());
    for (const link of this.links) {
      if (link.section !== undefined && state.closedSet.has(link.section)) continue;
      if (!linkAllowedForProfile(link.classes, this.positions[link.from]![1], this.positions[link.to]![1], classes, altitude)) continue;
      outgoing[link.from]!.set(link.to, link.length);
    }
    const graph = { positions: this.positions, outgoing };
    if (filterKey === "") state.openGraph = graph;
    else state.openGraphsByProfile.set(filterKey, graph);
    return graph;
  }

  private adjGraphOf(state: ClosureState, filterKey = "", classes?: ReadonlySet<string>, altitude?: readonly [number, number]): readonly (readonly [number, number, number?][])[] {
    if (!this.openings.hasOpenings && filterKey === "") {
      if (state.adjGraph) return state.adjGraph;
      return state.adjGraph = this.openGraphOf(state).outgoing.map((edges) => [...edges.entries()]);
    }
    const cached = state.adjGraphsByProfile.get(filterKey);
    if (cached) return cached;
    const adj: [number, number, number][][] = this.positions.map(() => []);
    for (const link of this.links) {
      if (link.section !== undefined && state.closedSet.has(link.section)) continue;
      if (!linkAllowedForProfile(link.classes, this.positions[link.from]![1], this.positions[link.to]![1], classes, altitude)) continue;
      const wait = this.openings.linkWaitTicks(link.from, link.section, classes);
      adj[link.from]!.push([link.to, link.length, wait]);
    }
    state.adjGraphsByProfile.set(filterKey, adj);
    return adj;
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

  private walksFor(state: ClosureState, spotsKey: string, spots: ReadonlyMap<string, number>,
    filterKey = "", classes?: ReadonlySet<string>, altitude?: readonly [number, number], refSpeed = 1): WalkLengths {
    const prefix = !this.openings.hasOpenings
      ? (filterKey === "" ? "" : `${filterKey}\u0000`)
      : `${filterKey}\u0000${refSpeed}\u0000`;
    const key = prefix + spotsKey;
    const cached = lruGet(state.walksBySpots, key);
    if (cached) return cached;
    const adj = this.adjGraphOf(state, filterKey, classes, altitude);
    const nodeCount = this.positions.length, hasOpenings = this.openings.hasOpenings;
    const waitMetresPerTick = hasOpenings ? refSpeed * this.secondsPerTick : 0;
    // Actors standing on their own nodes share one base: only the places they moved are searched again.
    let base: BaseWalkLengths | undefined;
    if (this.extraNodes.length > 0) {
      base = lruGet(state.baseWalks, prefix);
      if (!base) {
        base = computeBaseWalkLengths(nodeCount, adj, this.places, this.defaultSpots, this.extraNodes, hasOpenings, waitMetresPerTick);
        lruSet(state.baseWalks, prefix, base, MAX_SPOT_MATRICES);
      }
    }
    const lengths = (base && patchWalkLengths(base, nodeCount, adj, this.places, spots, waitMetresPerTick))
      ?? computeWalkLengths(nodeCount, adj, this.places, spots, hasOpenings, waitMetresPerTick);
    lruSet(state.walksBySpots, key, lengths, MAX_SPOT_MATRICES);
    return lengths;
  }
}
