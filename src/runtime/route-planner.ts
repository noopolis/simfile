import { parseDurationSeconds } from "../kernel/duration.js";
import { sha256Hex } from "../kernel/sha256.js";
import { drawUnitForKey } from "../kernel/stochastic.js";
import { stableStringify } from "../ledger/stable.js";
import { throughEntrySchema, type ThroughEntry } from "../schema/goals.js";
import type { RoutePlannerSpec } from "../schema/instruments.js";
import type { Simfile } from "../schema/model.js";
import { placeRestAllowed, profileFilterKey, resolveMovementProfile, type ResolvedMovementProfile } from "../schema/profiles.js";
import { actorWalkSpeed, standingNode } from "../schema/walking.js";
import { freezeClone } from "./goal-types.js";
import { PlannerGraphCache } from "./planner-graph.js";
import { plannerProfilePublic } from "./planner-openings.js";
import { planPlannerProfileSwitches, type ProfileRestTracker } from "./profile-rest.js";
import { earliestArrival, earliestArrivalGraph, latestDepartureBy, latestDepartureByGraph, type JourneyLeg } from "./planner-search.js";
import { Timetable } from "./planner-timetable.js";

/** Answers cached per asker per snapshot; pure cache that never changes answers. */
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

export interface PlannerLookup { answer: PlannerAnswer; query: Record<string, unknown>; snapshotEventId: string; }
export interface PolicyPlanResult { answer: PlannerAnswer; materialize: () => PlannerLookup; }
interface Snapshot {
  seq: number; tick: number; sampled: number; closed: string[]; closedKey: string; closuresChanged: boolean;
  eventId: string; view: Omit<PlannerObservation, "answer">; answers: Map<string, PlannerLookup | null>; cachedBy: Map<string, number>;
}
interface ActorProfile {
  readonly public: Record<string, unknown>; readonly speed?: number; readonly movement: ResolvedMovementProfile;
  readonly spots: ReadonlyMap<string, number>; readonly spotsKey: string;
}
interface ParsedQuery {
  readonly from: string; readonly to: string; readonly arriveBy?: number; readonly departAt?: number;
  readonly mode?: string; readonly through?: ThroughEntry[]; readonly profile: ActorProfile;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Route planner instrument publishing delayed closure snapshots with deterministic cached answers. */
export class RoutePlanner {
  readonly latencyTicks: number;
  readonly refreshTicks: number;
  private readonly errorSeconds: number;
  private readonly timetable: Timetable;
  private readonly graphs: PlannerGraphCache;
  private readonly worldModes: ReadonlySet<string>;
  private readonly defaultSpots: Map<string, number>;
  private readonly customSpotsActors: ReadonlySet<string>;
  private readonly history: { tick: number; closed: string[] }[] = [];
  private readonly snapshots: Snapshot[] = [];
  private readonly direct = new Map<string, JourneyLeg[] | null>();

  constructor(readonly id: string, spec: RoutePlannerSpec, private readonly simfile: Simfile,
    private readonly secondsPerTick: number, private readonly seed: string,
    private readonly speedOf: (actor: string) => number | undefined = (actor) => actorWalkSpeed(simfile, actor),
    private readonly profileOf: (actor: string) => ResolvedMovementProfile = (actor) => resolveMovementProfile(simfile, actor),
    private readonly restTracker?: ProfileRestTracker) {
    this.latencyTicks = Math.ceil(parseDurationSeconds(spec.latency) / secondsPerTick - 1e-9);
    this.refreshTicks = Math.max(1, Math.ceil(parseDurationSeconds(spec.refresh) / secondsPerTick - 1e-9));
    this.errorSeconds = spec.error === undefined ? 0 : parseDurationSeconds(spec.error);
    this.timetable = new Timetable(simfile.services ?? {}, simfile.bodies ?? {}, secondsPerTick);
    this.graphs = new PlannerGraphCache(simfile, secondsPerTick);
    this.worldModes = new Set(["walk", ...Object.keys(simfile.movement_profiles ?? {}),
      ...Object.values(simfile.services ?? {}).map((service) => service.mode),
      ...Object.values(simfile.routes).flatMap((route) => route.mode === undefined ? [] : [route.mode])]);
    this.defaultSpots = new Map();
    for (const place of this.graphs.places) {
      const at = simfile.places[place]!.at;
      if (at !== undefined) this.defaultSpots.set(place, at);
    }
    this.customSpotsActors = new Set([
      ...Object.keys(simfile.navigation?.foot_places ?? {}),
      ...Object.keys(simfile.navigation?.foot_starts ?? {})
    ]);
  }

  /** Whether this planner adds per-snapshot random noise to answer durations. */
  get hasError(): boolean {
    return this.errorSeconds > 0;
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
    const closed = [...view.closed];
    const closedKey = closed.join("\u0000");
    const prev = this.snapshots.at(-1);
    const closuresChanged = prev === undefined || prev.closedKey !== closedKey;
    const frozenView = freezeClone({ instrument: this.id, snapshot: view.snapshot, published_tick: view.published_tick, sampled_tick: view.sampled_tick, closed });
    this.snapshots.push({ seq: view.snapshot, tick: view.published_tick, sampled: view.sampled_tick, closed, closedKey, closuresChanged, eventId, view: frozenView, answers: new Map(), cachedBy: new Map() });
    if (this.snapshots.length > 2) this.snapshots.shift();
  }

  /** Lightweight metadata of the current snapshot for wake decisions. */
  currentMeta(): { seq: number; closuresChanged: boolean; closedKey: string } | undefined {
    const current = this.snapshots.at(-1);
    return current && { seq: current.seq, closuresChanged: current.closuresChanged, closedKey: current.closedKey };
  }

  /** Frozen snapshot view shared by internal engine reads without re-cloning. */
  currentView(): Omit<PlannerObservation, "answer"> | undefined {
    return this.snapshots.at(-1)?.view;
  }

  view(): Omit<PlannerObservation, "answer"> | undefined {
    const current = this.snapshots.at(-1);
    return current && freezeClone(current.view);
  }

  /** Parses and validates a query without hashing it. */
  private parseInput(actor: string, here: string | undefined, now: number, input: unknown): ParsedQuery | undefined {
    if (!isPlainObject(input) || Object.keys(input).some((key) => !QUERY_KEYS.has(key))) return undefined;
    const { to, arrive_by: arriveBy, depart_at: departAt, mode, through } = input;
    if (through !== undefined && (!Array.isArray(through) || through.length === 0 || through.some((entry) => !throughEntrySchema.safeParse(entry).success
      || !Object.hasOwn(this.simfile.places, typeof entry === "string" ? entry : entry.at)))) return undefined;
    const from = input.from ?? here;
    if (typeof from !== "string" || typeof to !== "string" || !Object.hasOwn(this.simfile.places, from) || !Object.hasOwn(this.simfile.places, to)) return undefined;
    if ((arriveBy !== undefined && !isTime(arriveBy)) || (departAt !== undefined && !isTime(departAt)) || (arriveBy !== undefined && departAt !== undefined)
      || (mode !== undefined && (typeof mode !== "string" || !this.worldModes.has(mode)))) return undefined;
    return {
      from, to,
      ...(arriveBy !== undefined ? { arriveBy } : { departAt: departAt ?? now * this.secondsPerTick }),
      ...(mode !== undefined && { mode }),
      ...(through !== undefined && { through }),
      profile: this.profile(actor)
    };
  }

  private canonicalQuery(parsed: ParsedQuery): { query: Record<string, unknown>; hash: string } {
    const copiedThrough = parsed.through?.map((entry) => typeof entry === "string" ? entry : { ...entry });
    const query: Record<string, unknown> = {
      from: parsed.from, to: parsed.to,
      ...(parsed.arriveBy !== undefined ? { arrive_by: parsed.arriveBy } : { depart_at: parsed.departAt }),
      ...(parsed.mode !== undefined && { mode: parsed.mode }),
      ...(copiedThrough !== undefined && { through: copiedThrough }),
      ...parsed.profile.public
    };
    return { query, hash: sha256Hex(stableStringify(query)) };
  }

  /** The canonical query `actor` asks with `input` from `here` at tick `now`, and its hash; undefined when malformed. */
  private normalize(actor: string, here: string | undefined, now: number, input: unknown) {
    const parsed = this.parseInput(actor, here, now, input);
    if (!parsed) return undefined;
    const { query, hash } = this.canonicalQuery(parsed);
    return { parsed, query, hash };
  }

  /** The answer to a canonical query against a snapshot: from the cache, else computed and, within the asker's share, cached. */
  private answerFor(snapshot: Snapshot, actor: string, asked: NonNullable<ReturnType<RoutePlanner["normalize"]>>): PlannerLookup | null {
    const restKey = this.restTracker ? `\u0000r${this.restTracker.version}` : "";
    const cacheKey = (this.graphs.actorBound.has(actor) ? `${asked.hash}\u0000${actor}` : asked.hash) + restKey;
    if (snapshot.answers.has(cacheKey)) {
      const cached = snapshot.answers.get(cacheKey)!;
      return cached && freezeClone(cached);
    }
    const lookup = this.buildLookup(snapshot, actor, asked.parsed, asked.query, asked.hash);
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

  /** Internal fast path for mechanical policies: skips hashing and cloning until departure. */
  planForPolicy(actor: string, here: string | undefined, now: number, input: PlannerQueryInput): PolicyPlanResult | null {
    const current = this.snapshots.at(-1);
    if (!current) return null;
    const parsed = this.parseInput(actor, here, now, input);
    if (!parsed) return null;
    if (this.errorSeconds > 0) {
      const { query, hash } = this.canonicalQuery(parsed);
      const lookup = this.buildLookup(current, actor, parsed, query, hash);
      return lookup && { answer: lookup.answer, materialize: () => lookup };
    }
    const computed = this.computeLegs(current, actor, parsed);
    if (!computed) return null;
    const answer = this.formatAnswer(current, computed.legs, computed.through, "");
    return {
      answer,
      materialize: () => {
        const { query, hash } = this.canonicalQuery(parsed);
        const full: PlannerAnswer = { ...answer, lookup: `${this.id}:${current.seq}:${hash.slice(0, 16)}` };
        return { answer: full, query, snapshotEventId: current.eventId };
      }
    };
  }

  /** How many answers `actor` has left cached for the current snapshot. */
  cachedFor(actor: string): number {
    return this.snapshots.at(-1)?.cachedBy.get(actor) ?? 0;
  }

  /** Recomputes and validates a lookup cited by a `go` act against its snapshot. */
  cite(actor: string, lookup: string, query: unknown): PlannerLookup | "lookup_expired" | "lookup_mismatch" {
    const match = /^(.+):([1-9][0-9]*):([0-9a-f]{16})$/u.exec(lookup);
    if (!match || match[1] !== this.id || !isPlainObject(query)) return "lookup_mismatch";
    const snapshot = this.snapshots.find((entry) => entry.seq === Number(match[2]));
    if (!snapshot) return Number(match[2]) < (this.snapshots[0]?.seq ?? 0) ? "lookup_expired" : "lookup_mismatch";
    const { walk_speed: _ws, speed: _sp, profile: _pr, spots: _spots, ...input } = query;
    const asked = this.normalize(actor, undefined, 0, input);
    if (!asked || asked.hash.slice(0, 16) !== match[3] || stableStringify(asked.query) !== stableStringify(query)) return "lookup_mismatch";
    return this.answerFor(snapshot, actor, asked) ?? "lookup_mismatch";
  }

  private profile(actor: string): ActorProfile {
    const movement = this.profileOf(actor);
    const speed = this.speedOf(actor) ?? movement.speed;
    if (!this.customSpotsActors.has(actor)) {
      return { public: plannerProfilePublic(movement, speed, {}), ...(speed !== undefined && { speed }), movement, spots: this.defaultSpots, spotsKey: "" };
    }
    const spots = new Map<string, number>(), own: Record<string, number> = {};
    for (const place of this.graphs.places) {
      const node = standingNode(this.simfile, actor, place);
      if (node === undefined) continue;
      spots.set(place, node);
      if (node !== this.simfile.places[place]!.at) own[place] = node;
    }
    return {
      public: plannerProfilePublic(movement, speed, own),
      ...(speed !== undefined && { speed }), movement, spots, spotsKey: Object.keys(own).length > 0 ? stableStringify(own) : ""
    };
  }

  private computeLegs(snapshot: Snapshot, actor: string, parsed: ParsedQuery): { legs: JourneyLeg[]; through?: string[] } | null {
    const spt = this.secondsPerTick;
    const canRestDirect = placeRestAllowed(this.simfile.places[parsed.to]?.classes, parsed.profile.movement.restClasses);
    if (parsed.through) {
      if (!canRestDirect) return null;
      const ways = this.graphs.walkThrough(snapshot.closedKey, snapshot.closed, parsed.from, parsed.to, parsed.through, parsed.profile.spots, parsed.profile.speed, parsed.profile.movement);
      const legs = parsed.arriveBy !== undefined
        ? latestDepartureBy(ways, parsed.from, parsed.to, Math.floor(parsed.arriveBy / spt + 1e-9), this.timetable)
        : earliestArrival(ways, parsed.from, parsed.to, Math.ceil(parsed.departAt! / spt - 1e-9), this.timetable);
      return legs && legs.length > 0 ? { legs, ...(ways[0]?.through && { through: ways[0].through }) } : null;
    }
    const later = parsed.arriveBy !== undefined;
    const timeTick = later ? Math.floor(parsed.arriveBy! / spt + 1e-9) : Math.ceil(parsed.departAt! / spt - 1e-9);
    let directLegs: JourneyLeg[] | undefined;
    if (canRestDirect) {
      // Only direct legs depend solely on the graph and clock. Recheck parking and
      // profile switches below for each traveller, even on a cache hit.
      const { spotsKey, speed, movement } = parsed.profile;
      const key = JSON.stringify([snapshot.closedKey, this.graphs.actorBound.has(actor) ? actor : null,
        parsed.from, parsed.to, parsed.mode, spotsKey, speed, movement.id, profileFilterKey(movement.classes, movement.altitude), timeTick, later]);
      const cached = this.direct.get(key);
      if (cached !== undefined) directLegs = cached ?? undefined;
      else {
        const graph = this.graphs.searchGraph(snapshot.closedKey, snapshot.closed, actor, parsed.mode, spotsKey, parsed.profile.spots, speed, movement);
        directLegs = later ? latestDepartureByGraph(graph, parsed.from, parsed.to, timeTick, this.timetable)
          : earliestArrivalGraph(graph, parsed.from, parsed.to, timeTick, this.timetable);
        if (this.direct.size >= 8192) this.direct.clear();
        this.direct.set(key, directLegs ?? null);
      }
    }
    const switchLegs = this.restTracker ? planPlannerProfileSwitches(this.simfile, this.restTracker, this.graphs,
      snapshot.closedKey, snapshot.closed, actor, parsed.from, parsed.to, parsed.mode, parsed.profile.spotsKey,
      parsed.profile.spots, parsed.profile.movement, parsed.profile.speed, timeTick, later) : undefined;
    let legs = directLegs && directLegs.length > 0 ? directLegs : undefined;
    // The car is parked at a lot, not at the shop. A faster-looking direct drive from the
    // shop cannot start. Walk back to that lot and drive, unless the query asked for another mode.
    const parkedMode = switchLegs?.find((leg) => leg.mode !== parsed.profile.movement.id && this.restTracker?.parkedAt(actor, leg.mode) !== undefined)?.mode;
    const reclaim = parkedMode !== undefined && (parsed.mode === undefined || parsed.mode === parkedMode);
    if (switchLegs && switchLegs.length > 0 && reclaim) legs = switchLegs;
    else if (switchLegs && switchLegs.length > 0) {
      const better = !legs || (later ? switchLegs[0]!.depart > legs[0]!.depart : switchLegs.at(-1)!.arrive < legs.at(-1)!.arrive);
      if (better) legs = switchLegs;
    }
    return legs ? { legs } : null;
  }

  private formatAnswer(snapshot: Snapshot, legs: JourneyLeg[], through: string[] | undefined, lookupId: string,
    arriveBy?: number, hash?: string): PlannerAnswer {
    const spt = this.secondsPerTick;
    let depart = legs[0]!.depart, arrive = legs.at(-1)!.arrive;
    let error: number | undefined;
    if (this.errorSeconds > 0 && hash !== undefined) {
      const unit = drawUnitForKey(`${this.seed.trim()}:${this.id}:${snapshot.seq}:${hash}:0`);
      const shift = Math.round((2 * unit - 1) * this.errorSeconds / spt);
      const duration = Math.max(1, arrive - depart + shift);
      error = (duration - (arrive - depart)) * spt;
      if (arriveBy !== undefined) depart = arrive - duration;
      else arrive = depart + duration;
    }
    const seconds = (leg: JourneyLeg): PlannerLeg => ({
      from: leg.from, to: leg.to, way: leg.way, mode: leg.mode, depart: leg.depart * spt, arrive: leg.arrive * spt,
      ...(leg.ride && { ride: { ...leg.ride, boards: leg.ride.boards * spt, wait: leg.ride.wait * spt } }),
      ...(through && { through: [...through] })
    });
    return {
      lookup: lookupId, instrument: this.id, snapshot: snapshot.seq,
      depart: depart * spt, arrive: arrive * spt, duration: (arrive - depart) * spt,
      legs: legs.map(seconds), ...(error !== undefined && { error })
    };
  }

  private buildLookup(snapshot: Snapshot, actor: string, parsed: ParsedQuery, query: Record<string, unknown>, hash: string): PlannerLookup | null {
    const computed = this.computeLegs(snapshot, actor, parsed);
    if (!computed) return null;
    const answer = this.formatAnswer(snapshot, computed.legs, computed.through, `${this.id}:${snapshot.seq}:${hash.slice(0, 16)}`, parsed.arriveBy, hash);
    return { answer, query, snapshotEventId: snapshot.eventId };
  }
}

export const createRoutePlanners = (simfile: Simfile, secondsPerTick: number, seed: string,
  speedOf?: (actor: string) => number | undefined,
  profileOf?: (actor: string) => ResolvedMovementProfile,
  restTracker?: ProfileRestTracker): Map<string, RoutePlanner> =>
  new Map(Object.keys(simfile.instruments ?? {}).sort().map((id) => [id, new RoutePlanner(id, simfile.instruments![id]!, simfile, secondsPerTick, seed, speedOf, profileOf, restTracker)]));

/** Each planner notes the closures now in force and, on a refresh tick, publishes what it knew `latency` ago through `mint`. */
export const publishSnapshots = (planners: ReadonlyMap<string, RoutePlanner> | undefined, tick: number, closed: ReadonlySet<string> | undefined,
  mint: (planner: string, snapshot: Omit<PlannerObservation, "answer">) => string): void => {
  for (const planner of planners?.values() ?? []) {
    const snapshot = planner.observe(tick, closed ?? new Set());
    if (snapshot) planner.publish(snapshot, mint(planner.id, snapshot));
  }
};
