import { parseDurationSeconds } from "../kernel/duration.js";
import { sha256Hex } from "../kernel/sha256.js";
import { drawUnitForKey } from "../kernel/stochastic.js";
import { stableStringify } from "../ledger/stable.js";
import { shortestWay } from "../schema/map-shortest.js";
import { distance, type Position } from "../schema/map-graph.js";
import { throughEntrySchema, type ThroughEntry } from "../schema/goals.js";
import type { RoutePlannerSpec } from "../schema/instruments.js";
import type { Simfile } from "../schema/model.js";
import { actorWalkSpeed, standingNode } from "../schema/walking.js";
import { joinWalk, resolveThrough, walksWithoutRoutes, walkTicks } from "./derived-walk.js";
import { DERIVED_WALK, freezeClone } from "./goal-types.js";
import { earliestArrival, latestDepartureBy, type JourneyLeg, type PlannerWay } from "./planner-search.js";
import { actorBoundSet, declaredRouteClosed, linkSections, type LinkSections } from "./planner-closures.js";
import { Timetable } from "./planner-timetable.js";

/**
 * Answers one asker may leave cached per snapshot. The cache only saves work: every answer is a
 * pure function of its snapshot and query, so what is cached never changes what anyone is told.
 */
export const CACHED_PER_ASKER = 256;
const QUERY_KEYS: ReadonlySet<string> = new Set(["from", "to", "arrive_by", "depart_at", "mode", "through"]);

/** A journey query: from a place (default: where the asker is) to a place, arriving by or leaving at a time (simulated seconds). */
export interface PlannerQueryInput {
  from?: string;
  to: string;
  arrive_by?: number;
  depart_at?: number;
  /** Only ways of this mode, and walks. */
  mode?: string;
  /** Waypoints: the journey is then one walk through them. */
  through?: ThroughEntry[];
}

export interface PlannerLeg {
  from: string;
  to: string;
  way: string;
  mode: string;
  depart: number;
  arrive: number;
  ride?: { line: string; board: string; alight: string; boards: number; wait: number };
  /** The waypoints a walk passes, soft ones kept only when worth their detour. */
  through?: string[];
}

/** A planner's answer, in simulated seconds: a pure function of one snapshot and one query. */
export interface PlannerAnswer {
  lookup: string;
  instrument: string;
  snapshot: number;
  depart: number;
  arrive: number;
  duration: number;
  legs: PlannerLeg[];
  /** The seeded noise added to the journey's duration, with `error` declared. */
  error?: number;
}

/** What `sense:instrument/<id>` reads: the planner's latest snapshot. */
export interface PlannerObservation {
  instrument: string;
  snapshot: number;
  published_tick: number;
  /** The tick whose closures it knows: `latency` before it was published (before 0: the map as declared). */
  sampled_tick: number;
  closed: string[];
  /** With a query input: its answer, or null when no journey gets there. */
  answer?: PlannerAnswer | null;
  /** With a query input: the canonical query answered, which a go citing the answer carries. */
  query?: Record<string, unknown>;
}

/** An answer with the query it answered: what `instrument.answered` records. */
export interface PlannerLookup {
  answer: PlannerAnswer;
  query: Record<string, unknown>;
  /** The `instrument.published` event of its snapshot. */
  snapshotEventId: string;
}

interface Snapshot {
  seq: number;
  tick: number;
  sampled: number;
  closed: string[];
  eventId: string;
  answers: Map<string, PlannerLookup | null>;
  /** How many answers each asker has left in `answers`. */
  cachedBy: Map<string, number>;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * A route planner instrument. Every `refresh` it publishes a snapshot of the closures it knows,
 * sampled `latency` ago. It knows the map, walking speeds, stops, timetables and hours, never
 * crowds, live vehicles or the future. Answers are cached per snapshot and query hash; noise
 * draws from `run_seed:<instrument>:<snapshot>:<query hash>:<draw>`, so who asked before, and
 * how often, never changes an answer.
 */
export class RoutePlanner {
  readonly latencyTicks: number;
  readonly refreshTicks: number;
  private readonly errorSeconds: number;
  private readonly timetable: Timetable;
  private readonly places: string[];
  private readonly history: { tick: number; closed: string[] }[] = [];
  private readonly snapshots: Snapshot[] = [];
  private readonly ways = new Map<string, PlannerWay[]>();
  private readonly lengths = new Map<string, { from: string; to: string; length: number }[]>();
  private readonly links: { from: number; to: number; section?: string }[];
  private readonly sections: LinkSections;
  private readonly actorBound: ReadonlySet<string>;
  private readonly positions: Position[];

  constructor(readonly id: string, spec: RoutePlannerSpec, private readonly simfile: Simfile,
    private readonly secondsPerTick: number, private readonly seed: string,
    private readonly speedOf: (actor: string) => number | undefined = (actor) => actorWalkSpeed(simfile, actor)) {
    this.latencyTicks = Math.ceil(parseDurationSeconds(spec.latency) / secondsPerTick - 1e-9);
    this.refreshTicks = Math.max(1, Math.ceil(parseDurationSeconds(spec.refresh) / secondsPerTick - 1e-9));
    this.errorSeconds = spec.error === undefined ? 0 : parseDurationSeconds(spec.error);
    this.timetable = new Timetable(simfile.services ?? {}, simfile.bodies ?? {}, secondsPerTick);
    this.places = Object.keys(simfile.places).sort();
    this.positions = (simfile.navigation?.nodes ?? []).map(([x, y, z]) => [x, y, z] as const);
    this.links = (simfile.navigation?.links ?? []).map(([from, to, third]) => ({ from, to, ...(typeof third === "string" && { section: third }) }));
    this.sections = linkSections(simfile);
    this.actorBound = actorBoundSet(simfile);
  }

  /** Notes the closures in force at `tick`; returns the snapshot to publish when the tick is a refresh. */
  observe(tick: number, closed: ReadonlySet<string>): Omit<PlannerObservation, "answer"> | undefined {
    const now = [...closed].sort();
    const last = this.history.at(-1);
    if (!last || last.closed.join("\u0000") !== now.join("\u0000")) this.history.push({ tick, closed: now });
    if (tick % this.refreshTicks !== 0) return undefined;
    const sampled = tick - this.latencyTicks;
    let known: string[] = [];
    for (const entry of this.history) if (entry.tick <= sampled) known = entry.closed;
    // Closures older than the sample stay known through the last entry at or before it.
    while (this.history.length > 1 && this.history[1]!.tick <= sampled) this.history.shift();
    return { instrument: this.id, snapshot: (this.snapshots.at(-1)?.seq ?? 0) + 1, published_tick: tick, sampled_tick: sampled, closed: known };
  }

  /** Makes a snapshot current once its `instrument.published` event is minted. Two are kept. */
  publish(view: Omit<PlannerObservation, "answer">, eventId: string): void {
    this.snapshots.push({ seq: view.snapshot, tick: view.published_tick, sampled: view.sampled_tick, closed: [...view.closed], eventId, answers: new Map(), cachedBy: new Map() });
    if (this.snapshots.length > 2) this.snapshots.shift();
  }

  view(): Omit<PlannerObservation, "answer"> | undefined {
    const current = this.snapshots.at(-1);
    return current && freezeClone({ instrument: this.id, snapshot: current.seq, published_tick: current.tick, sampled_tick: current.sampled, closed: current.closed });
  }

  /** The modes ways in this world can have: `walk`, and every service's and route's. */
  private get modes(): ReadonlySet<string> {
    return new Set(["walk", ...Object.values(this.simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(this.simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])]);
  }

  /** The canonical query `actor` asks with `input` from `here` at tick `now`, and its hash; undefined when the input is malformed. */
  private normalize(actor: string, here: string | undefined, now: number, input: unknown) {
    if (!isPlainObject(input) || Object.keys(input).some((key) => !QUERY_KEYS.has(key))) return undefined;
    const { to, arrive_by: arriveBy, depart_at: departAt, mode, through } = input;
    if (through !== undefined && (!Array.isArray(through) || through.length === 0 || through.some((entry) => !throughEntrySchema.safeParse(entry).success
      || !Object.hasOwn(this.simfile.places, typeof entry === "string" ? entry : entry.at)))) return undefined;
    const from = input.from ?? here;
    if (typeof from !== "string" || typeof to !== "string" || !Object.hasOwn(this.simfile.places, from) || !Object.hasOwn(this.simfile.places, to)) return undefined;
    if ((arriveBy !== undefined && !isTime(arriveBy)) || (departAt !== undefined && !isTime(departAt)) || (arriveBy !== undefined && departAt !== undefined)
      || (mode !== undefined && (typeof mode !== "string" || !this.modes.has(mode)))) return undefined;
    const profile = this.profile(actor);
    const copiedThrough = through?.map((entry) => typeof entry === "string" ? entry : { ...entry });
    const query: Record<string, unknown> = { from, to, ...(arriveBy !== undefined ? { arrive_by: arriveBy } : { depart_at: departAt ?? now * this.secondsPerTick }),
      ...(mode !== undefined && { mode }), ...(copiedThrough !== undefined && { through: copiedThrough }), ...profile.public };
    return { query, hash: sha256Hex(stableStringify(query)), profile };
  }

  /** The answer to a canonical query against a snapshot: from the cache, else computed and, within the asker's share, cached. */
  private answerFor(snapshot: Snapshot, actor: string, asked: NonNullable<ReturnType<RoutePlanner["normalize"]>>): PlannerLookup | null {
    const cacheKey = this.actorBound.has(actor) ? `${asked.hash}\u0000${actor}` : asked.hash;
    if (snapshot.answers.has(cacheKey)) {
      const cached = snapshot.answers.get(cacheKey)!;
      return cached && freezeClone(cached);
    }
    const lookup = this.answer(snapshot, actor, asked.query, asked.hash, asked.profile);
    const cached = snapshot.cachedBy.get(actor) ?? 0;
    if (cached < CACHED_PER_ASKER) {
      snapshot.answers.set(cacheKey, lookup);
      snapshot.cachedBy.set(actor, cached + 1);
    }
    return lookup && freezeClone(lookup);
  }

  /** Answers `input` for `actor` standing at `here` at tick `now`; undefined when the input is malformed. */
  ask(actor: string, here: string | undefined, now: number, input: unknown): { lookup: PlannerLookup | null } | undefined {
    const current = this.snapshots.at(-1);
    const asked = current && this.normalize(actor, here, now, input);
    return asked && { lookup: this.answerFor(current!, actor, asked) };
  }

  /** How many answers `actor` has left cached for the current snapshot. */
  cachedFor(actor: string): number {
    return this.snapshots.at(-1)?.cachedBy.get(actor) ?? 0;
  }

  /**
   * A lookup a `go` cites, with the canonical `query` it answered. The answer is recomputed from
   * the query and the lookup's snapshot, never read from what others asked: it holds while that
   * snapshot or the next is current, and only for the actor whose query it is.
   */
  cite(actor: string, lookup: string, query: unknown): PlannerLookup | "lookup_expired" | "lookup_mismatch" {
    const match = /^(.+):([1-9][0-9]*):([0-9a-f]{16})$/u.exec(lookup);
    if (!match || match[1] !== this.id || !isPlainObject(query)) return "lookup_mismatch";
    const snapshot = this.snapshots.find((entry) => entry.seq === Number(match[2]));
    if (!snapshot) return Number(match[2]) < (this.snapshots[0]?.seq ?? 0) ? "lookup_expired" : "lookup_mismatch";
    const { walk_speed: _speed, spots: _spots, ...input } = query;
    const asked = this.normalize(actor, undefined, 0, input);
    if (!asked || asked.hash.slice(0, 16) !== match[3] || stableStringify(asked.query) !== stableStringify(query)) return "lookup_mismatch";
    return this.answerFor(snapshot, actor, asked) ?? "lookup_mismatch";
  }

  /** The asker's own walking speed and where it stands at places, where that differs from the map: part of every query. */
  private profile(actor: string): { public: Record<string, unknown>; speed?: number; spots: Map<string, number> } {
    const speed = this.speedOf(actor);
    const spots = new Map<string, number>(), own: Record<string, number> = {};
    for (const place of this.places) {
      const node = standingNode(this.simfile, actor, place);
      if (node === undefined) continue;
      spots.set(place, node);
      if (node !== this.simfile.places[place]!.at) own[place] = node;
    }
    return { public: { ...(speed !== undefined && { walk_speed: speed }), ...(Object.keys(own).length > 0 && { spots: own }) }, ...(speed !== undefined && { speed }), spots };
  }

  private answer(snapshot: Snapshot, actor: string, query: Record<string, unknown>, hash: string, profile: ReturnType<RoutePlanner["profile"]>): PlannerLookup | null {
    const mode = query.mode as string | undefined;
    const ways = query.through ? this.walkThrough(snapshot.closed, profile, query) : this.waysFor(snapshot.closed, actor, profile)
      .filter((way) => mode === undefined || way.mode === "walk" || way.mode === mode);
    const spt = this.secondsPerTick, from = query.from as string, to = query.to as string;
    const legs = query.arrive_by !== undefined
      ? latestDepartureBy(ways, from, to, Math.floor((query.arrive_by as number) / spt + 1e-9), this.timetable)
      : earliestArrival(ways, from, to, Math.ceil((query.depart_at as number) / spt - 1e-9), this.timetable);
    if (!legs || legs.length === 0) return null;
    let depart = legs[0]!.depart, arrive = legs.at(-1)!.arrive;
    let error: number | undefined;
    if (this.errorSeconds > 0) {
      const unit = drawUnitForKey(`${this.seed.trim()}:${this.id}:${snapshot.seq}:${hash}:0`);
      const shift = Math.round((2 * unit - 1) * this.errorSeconds / spt);
      const duration = Math.max(1, arrive - depart + shift);
      error = (duration - (arrive - depart)) * spt;
      if (query.arrive_by !== undefined) depart = arrive - duration;
      else arrive = depart + duration;
    }
    const seconds = (leg: JourneyLeg): PlannerLeg => ({ from: leg.from, to: leg.to, way: leg.way, mode: leg.mode, depart: leg.depart * spt, arrive: leg.arrive * spt,
      ...(leg.ride && { ride: { ...leg.ride, boards: leg.ride.boards * spt, wait: leg.ride.wait * spt } }),
      ...(ways[0]?.through && { through: [...ways[0].through] }) });
    const answer: PlannerAnswer = { lookup: `${this.id}:${snapshot.seq}:${hash.slice(0, 16)}`, instrument: this.id, snapshot: snapshot.seq,
      depart: depart * spt, arrive: arrive * spt, duration: (arrive - depart) * spt, legs: legs.map(seconds), ...(error !== undefined && { error }) };
    return { answer, query, snapshotEventId: snapshot.eventId };
  }

  /** Every way the planner knows for one asker under one set of closures: declared routes, then walks derived from the map. */
  private waysFor(closed: readonly string[], actor: string, profile: ReturnType<RoutePlanner["profile"]>): PlannerWay[] {
    const boundActor = this.actorBound.has(actor) ? actor : "";
    const key = stableStringify([closed, boundActor, profile.public]);
    const cached = this.ways.get(key);
    if (cached) return cached;
    const closedSet = new Set(closed);
    let graph: ReturnType<RoutePlanner["openGraph"]> | undefined;
    const openGraph = () => graph ??= this.openGraph(closedSet);
    const ways: PlannerWay[] = [];
    for (const id of Object.keys(this.simfile.routes).sort()) {
      const route = this.simfile.routes[id]!;
      const add = (from: string, to: string, reverse: boolean): void => {
        if (declaredRouteClosed(this.sections, this.simfile, route, actor, reverse, closedSet, openGraph)) return;
        const ride = route.ride && !("blocked" in route.ride) ? route.ride : undefined;
        const mode = route.mode ?? (ride ? this.simfile.services?.[ride.line]?.mode : undefined) ?? (route.walk ? "walk" : "route");
        ways.push({ from, to, way: id, mode, ticks: route.travel_ticks, ...(ride && { ride: reverse
          ? { line: ride.line, board: ride.alight, alight: ride.board, access: ride.exit_ticks, exit: ride.access_ticks }
          : { line: ride.line, board: ride.board, alight: ride.alight, access: ride.access_ticks, exit: ride.exit_ticks } }) });
      };
      add(route.from, route.to, false);
      if (route.direction === "bidirectional") add(route.to, route.from, true);
    }
    if (profile.speed !== undefined && this.derives())
      for (const { from, to, length } of this.lengthsFor(closed, profile.spots))
        ways.push({ from, to, way: DERIVED_WALK, mode: "walk", ticks: walkTicks(length, profile.speed, this.secondsPerTick) });
    if (this.ways.size >= 256) this.ways.clear();
    this.ways.set(key, ways);
    return ways;
  }

  /** Walk lengths between every two places, shared by every asker who stands at the same spots, whatever its speed. */
  private lengthsFor(closed: readonly string[], spots: ReadonlyMap<string, number>): { from: string; to: string; length: number }[] {
    const key = stableStringify([closed, [...spots]]);
    const cached = this.lengths.get(key);
    if (cached) return cached;
    const graph = this.openGraph(new Set(closed));
    const lengths: { from: string; to: string; length: number }[] = [];
    for (const from of this.places) for (const to of this.places) {
      const start = spots.get(from), end = spots.get(to);
      if (from === to || start === undefined || end === undefined || start === end) continue;
      const way = shortestWay(graph, start, end);
      if (!way) continue;
      lengths.push({ from, to, length: way.slice(1).reduce((sum, node, i) => sum + distance(this.positions[way[i]!]!, this.positions[node]!), 0) });
    }
    if (this.lengths.size >= 256) this.lengths.clear();
    this.lengths.set(key, lengths);
    return lengths;
  }

  /** With waypoints, the one walk through them that the snapshot leaves open; soft ones kept when worth their detour. */
  private walkThrough(closed: readonly string[], profile: ReturnType<RoutePlanner["profile"]>, query: Record<string, unknown>): PlannerWay[] {
    const from = query.from as string, to = query.to as string, entries = query.through as ThroughEntry[];
    const start = profile.spots.get(from), end = profile.spots.get(to);
    if (profile.speed === undefined || !this.derives() || start === undefined || end === undefined) return [];
    const graph = this.openGraph(new Set(closed));
    const lengthVia = (places: readonly string[]) => {
      const stops = places.map((place) => profile.spots.get(place));
      return stops.some((node) => node === undefined) ? undefined : joinWalk(graph, [start, ...stops as number[], end])?.length;
    };
    const kept = resolveThrough(entries, profile.speed, lengthVia);
    const length = lengthVia(kept);
    return length === undefined ? [] : [{ from, to, way: DERIVED_WALK, mode: "walk", ticks: walkTicks(length, profile.speed, this.secondsPerTick), through: kept }];
  }

  private derives(): boolean {
    return walksWithoutRoutes(this.simfile);
  }

  /** The map's links less every closed section. */
  private openGraph(closed: ReadonlySet<string>) {
    const outgoing = this.positions.map(() => new Map<number, number>());
    for (const link of this.links)
      if (link.section === undefined || !closed.has(link.section)) outgoing[link.from]!.set(link.to, distance(this.positions[link.from]!, this.positions[link.to]!));
    return { positions: this.positions, outgoing };
  }
}

export const createRoutePlanners = (simfile: Simfile, secondsPerTick: number, seed: string,
  speedOf?: (actor: string) => number | undefined): Map<string, RoutePlanner> =>
  new Map(Object.keys(simfile.instruments ?? {}).sort().map((id) => [id, new RoutePlanner(id, simfile.instruments![id]!, simfile, secondsPerTick, seed, speedOf)]));

/** Each planner notes the closures now in force and, on a refresh tick, publishes what it knew `latency` ago through `mint`. */
export const publishSnapshots = (planners: ReadonlyMap<string, RoutePlanner> | undefined, tick: number, closed: ReadonlySet<string> | undefined,
  mint: (planner: string, snapshot: Omit<PlannerObservation, "answer">) => string): void => {
  for (const planner of planners?.values() ?? []) {
    const snapshot = planner.observe(tick, closed ?? new Set());
    if (snapshot) planner.publish(snapshot, mint(planner.id, snapshot));
  }
};
