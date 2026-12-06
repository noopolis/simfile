import { scanMarkers } from "../ledger/markers.js";
import type { NavigationChange } from "../schema/movement.js";
import { isEngineActor } from "../schema/access.js";
import type { Simfile } from "../schema/model.js";
import { parseClockSpec } from "./clock.js";
import { assertLegacyRuntimeCanExecute } from "./dynamics-guard.js";
import { clampAndRound } from "./numeric.js";
import { GoalEngine, type ObserveResult } from "./goal-engine.js";
import { createRoutePlanners } from "./route-planner.js";
import { DERIVED_WALK } from "./goal-types.js";
import { createTraceEvent, stepSimfileTick } from "./step-tick.js";
import { compileRuntime } from "./trace-compile.js";
import type { QueuedWorldAct, RuntimeOptions, RuntimeTraceEvent, RuntimeVariableSample, TransitState, WorldActResult } from "./types.js";
import { createWorldActIngestor } from "./world-act.js";
import { actorWalkSpeed } from "../schema/walking.js";
import { resolveMovementProfile, resolveProfileById, type ResolvedMovementProfile } from "../schema/profiles.js";
import { reactiveEventAtoms } from "../schema/event-atoms.js";
import { DEFAULT_EMITTER_STREAM_ID } from "../ledger/stable.js";
import { CohortMembers } from "./cohort-members.js";
import { CrowdDetail } from "./crowd-detail.js";
import type { CohortFootCensus } from "./foot-traffic.js";
import { LinkedGroups } from "./linked-groups.js";
import { hasRestOrSwitchRules, ProfileRestTracker } from "./profile-rest.js";
import { TripStreams } from "./trip-streams.js";

const DEFAULT_PRECISION = 6;
const EVENT_FUSE_LIMIT = 5_000;

const validateNonNegativeInteger = (value: number, name: string): void => {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
};

export type SimfileTraceSessionOptions = Omit<RuntimeOptions, "worldActs">;

export interface SimfileTraceSessionStep {
  /** The tick's variable, presence, and transit sample after every mechanic ran. */
  sample: RuntimeVariableSample;
  /** Every event minted during this tick, in seq order. */
  events: RuntimeTraceEvent[];
  /**
   * What the run's `trip_detail` records of this tick: under `crowd`, the events of withheld
   * streams and the transit of members on withheld trips are left out; the crowd stays as counts.
   * The same objects as `sample` and `events` in a world without cohorts.
   */
  recorded: { sample: RuntimeVariableSample; events: RuntimeTraceEvent[] };
}

/**
 * One bounded run's mutable world: clock position, variable state, presence,
 * transit, rule latches, act ledger, and event seq. `runSimfileTrace` and the
 * `simfile/browser` entry both drive this same object, so a tick stepped
 * interactively is the tick the batch run would have produced.
 */
export interface SimfileTraceSession {
  /** Total ticks the run is bounded to. */
  readonly ticks: number;
  /** The next tick `step` will advance; equals `ticks` once the run is closed. */
  readonly nextTick: number;
  /** Every act result so far, in ingress order (shared, mutated on apply). */
  readonly actResults: WorldActResult[];
  /** Live view of the current variable state. */
  readonly variables: Record<string, number>;
  /** Validates and queues acts through the native world.act rules. */
  ingestWorldActs(acts: readonly QueuedWorldAct[]): WorldActResult[];
  /**
   * One granted sense of an actor with goals, as its policy or its agent reads it; an agent's
   * agenda carries its notices after `since`, and a planner sense given a query `input` its answer.
   */
  observe(actor: string, sense: string, since?: number, input?: unknown): ObserveResult;
  /** Upserts future changes and projects the closed set at the next boundary without stepping. */
  scheduleNavigation(changes: readonly NavigationChange[]): string[];
  /** Advances exactly one tick. Throws once every tick has been stepped. */
  step(): SimfileTraceSessionStep;
  /** Post-hoc marker scan over the whole stepped run; mints `marker.seen`
   * events whose seq continues after the last tick event. Idempotent. */
  finish(): RuntimeTraceEvent[];
  /** The `trip_detail` this session records under. */
  readonly tripDetail: "crowd" | "everyone";
  /** Every stream's last seq so far, `world` first, and whether `trip_detail` withholds it. */
  streams(): { stream: string; seq: number; withheld: boolean }[];
  /** Foot traffic detail census (full vs coarse walker-ticks and spacing checks), when `foot_spacing` is active. */
  footCensus(): { full: number; coarse: number; replayed: number; spacingChecks: number; byCohort: Record<string, CohortFootCensus> } | undefined;
}

/** Compiles a parsed Simfile into a fresh, fully reset stepping session. */
export const createSimfileTraceSession = (
  simfile: Simfile,
  options: SimfileTraceSessionOptions,
  runtimeName = "createSimfileTraceSession"
): SimfileTraceSession => {
  assertLegacyRuntimeCanExecute(simfile, runtimeName);
  const precision = Math.max(0, Math.floor(options.precision ?? DEFAULT_PRECISION));
  validateNonNegativeInteger(precision, "precision");
  validateNonNegativeInteger(options.ticks, "ticks");

  const clock = parseClockSpec(simfile.clock);
  const members = simfile.cohorts && Object.keys(simfile.cohorts).length > 0 ? new CohortMembers(simfile, options.seed) : undefined;
  const cohortProfiles = new Map<string, ResolvedMovementProfile>();
  const actorProfiles = new Map<string, ResolvedMovementProfile>();
  const switchedProfiles = new Map<string, ResolvedMovementProfile>();
  const cohortProfile = (cohort: string, sampleMemberId: string): ResolvedMovementProfile => {
    let cached = cohortProfiles.get(cohort);
    if (!cached) {
      cached = resolveMovementProfile(simfile, sampleMemberId);
      cohortProfiles.set(cohort, cached);
    }
    return cached;
  };
  const baseProfileOf = (id: string): ResolvedMovementProfile => {
    const cohort = members?.cohortOf(id);
    if (cohort !== undefined) return cohortProfile(cohort, id);
    let cached = actorProfiles.get(id);
    if (!cached) {
      cached = resolveMovementProfile(simfile, id);
      actorProfiles.set(id, cached);
    }
    return cached;
  };
  const restTracker = hasRestOrSwitchRules(simfile)
    ? new ProfileRestTracker(
      simfile,
      simfile.presence,
      (id) => baseProfileOf(id).id,
      [...(members?.ids() ?? [])].map((id) => [id, members!.setup(id)!.start] as const)
    )
    : undefined;
  const profileOf = (id: string): ResolvedMovementProfile => {
    const base = baseProfileOf(id);
    const activeId = restTracker?.hasOverrides ? restTracker.activeProfileId(id, base.id) : undefined;
    if (activeId === undefined || activeId === base.id) return base;
    const key = `${members?.cohortOf(id) ?? id}\u0000${activeId}`;
    let cached = switchedProfiles.get(key);
    if (!cached) {
      cached = resolveProfileById(simfile, activeId, id);
      switchedProfiles.set(key, cached);
    }
    return cached;
  };
  // A member's speed is its own drawn parameter, else its profile's, else the world's walk_speed.
  const speedOf = (id: string): number | undefined => {
    const cohort = members?.cohortOf(id);
    if (cohort !== undefined) {
      const base = cohortProfile(cohort, id);
      if (restTracker?.hasOverrides) {
        const activeId = restTracker.activeProfileId(id, base.id);
        if (activeId !== undefined && activeId !== base.id) return profileOf(id).speed;
      }
      const setup = members!.setup(id);
      return setup?.speed ?? (base.id !== undefined ? base.speed : undefined) ?? setup?.walkSpeed ?? base.speed ?? actorWalkSpeed(simfile, id);
    }
    return profileOf(id).speed ?? actorWalkSpeed(simfile, id);
  };
  const runtime = compileRuntime(simfile, speedOf, profileOf, restTracker);
  const presence = { ...runtime.initialPresence };
  const transit = new Map<string, TransitState>();
  const tripDetail = options.tripDetail ?? simfile.navigation?.trip_detail ?? "crowd";
  const crowdDetail = members && simfile.navigation?.foot_spacing && simfile.navigation.foot_detail !== "full"
    ? new CrowdDetail(simfile, members)
    : undefined;
  if (crowdDetail && runtime.clearance?.navigation) {
    runtime.clearance.navigation.crowdDetail = crowdDetail;
    const feet = runtime.clearance.navigation.feet!;
    crowdDetail.updateTick(presence, transit, (actor) => feet.poseOf(actor), (id) => runtime.clearance!.bodyPose(id));
  }
  // Under full detail, every walking crowd member can meet named bodies. Under adaptive detail,
  // only walks touching an observer zone can.
  const contact = !crowdDetail && !!simfile.navigation?.foot_spacing && (Object.keys(simfile.actors ?? {}).some((id) => isEngineActor(simfile, id))
    || Object.values(simfile.rules).some((rule) => rule.do.some((action) => action.action === "move")));
  const streams = members && new TripStreams(members, reactiveEventAtoms(simfile), Object.keys(simfile.presence), presence, transit, contact,
    crowdDetail ? (member, trip) => crowdDetail.isObservedTrip(member, trip.ends, trip.passed) : undefined);
  if (members && runtime.clearance?.navigation) runtime.clearance.navigation.indoors = (id) => members.cohortOf(id) !== undefined;
  const state: Record<string, number> = {};
  for (const [id, value] of Object.entries(runtime.initialState)) {
    const range = runtime.ranges.get(id);
    if (!range) {
      throw new Error(`variable ${id} missing range`);
    }
    state[id] = clampAndRound(value, range, precision);
  }

  const planners = createRoutePlanners(simfile, clock.simPerTickSeconds, options.seed, speedOf, profileOf, restTracker);
  const groups = (simfile.groups && Object.keys(simfile.groups).length > 0) || (members && members.cohortGroups.length > 0)
    ? new LinkedGroups(simfile, members?.cohortGroups)
    : undefined;
  if (groups && runtime.clearance) {
    runtime.clearance.groups = groups;
    if (runtime.clearance.services) runtime.clearance.services.groups = groups;
  }
  const engine = new GoalEngine(simfile, runtime.travelOptions, options.seed, clock.simPerTickSeconds, planners, runtime.derived, members, streams, groups, restTracker, profileOf, speedOf);
  const goals = engine.size > 0 ? engine : undefined;
  engine.wakeEveryMember = options.diagnostics?.wakeEveryMember === true;
  const places = new Set(Object.keys(simfile.places));
  const worldActs = createWorldActIngestor({
    ticks: options.ticks,
    ranges: runtime.ranges,
    variableFedBy: runtime.variableFedBy,
    go: {
      mayGo: (actor) => engine.mayGo(actor),
      places,
      mayCite: (actor, lookup) => engine.mayCite(actor, lookup),
      routeReaches: (id, to) => {
        const route = simfile.routes[id];
        return id === DERIVED_WALK || (!!route && (route.to === to || (route.direction === "bidirectional" && route.from === to)));
      }
    }
  });

  const markerSources: RuntimeTraceEvent[] = [];
  const hasMarkers = Object.keys(simfile.markers).length > 0;
  let markerEvents: RuntimeTraceEvent[] | undefined;
  let eventCount = 0;
  let seq = 1;
  let nextTick = 0;

  const countEvent = (): void => {
    eventCount += 1;
    if (eventCount > options.ticks * EVENT_FUSE_LIMIT) {
      throw new Error(`event fuse tripped at ${eventCount} events`);
    }
  };

  const step = (): SimfileTraceSessionStep => {
    if (nextTick >= options.ticks) {
      throw new Error(`run closed: all ${options.ticks} ticks have been stepped`);
    }
    const tick = nextTick;
    const result = stepSimfileTick(tick, {
      runId: options.runId,
      seed: options.seed,
      precision,
      clock,
      runtime,
      presence,
      transit,
      state,
      seq,
      worldActsForTick: worldActs.queueByTick.get(tick),
      worldActResultsByActId: worldActs.resultsByActId,
      ...(goals && { goals }),
      ...(planners.size > 0 && { planners }),
      ...(streams && { streams }),
      ...(groups && { groups }),
      ...(restTracker && { restTracker })
    });
    seq = result.nextSeq;
    nextTick = tick + 1;
    for (const event of result.events) {
      if (hasMarkers) {
        markerSources.push(event);
      }
      countEvent();
    }
    if (!streams) return { sample: result.sample, events: result.events, recorded: result };
    const crowd = {
      ...engine.crowdCounts(),
      ...(runtime.clearance?.hasProfiles && runtime.clearance.crowdFlows(transit, (id) => members!.cohortOf(id)))
    };
    const sample = { ...result.sample, crowd };
    if (tripDetail === "everyone") return { sample, events: result.events, recorded: { sample, events: result.events } };
    const recordedTrip = (agent: string) => members!.cohortOf(agent) === undefined || streams.tripStream(agent) === DEFAULT_EMITTER_STREAM_ID;
    return { sample, events: result.events, recorded: {
      sample: { ...sample, transit: sample.transit.filter((entry) => recordedTrip(entry.agent)),
        ...(sample.bodies && { bodies: sample.bodies.map((body) => body.passengers ? { ...body, passengers: body.passengers.filter(recordedTrip) } : body) }) },
      events: result.events.filter((event) => event.emitter?.stream_id === DEFAULT_EMITTER_STREAM_ID)
    } };
  };

  const finish = (): RuntimeTraceEvent[] => {
    if (markerEvents) {
      return [...markerEvents];
    }
    if (nextTick < options.ticks) {
      throw new Error(`run still open: ${options.ticks - nextTick} ticks have not been stepped`);
    }
    const minted: RuntimeTraceEvent[] = [];
    for (const [markerId, hits] of Object.entries(scanMarkers(markerSources, simfile.markers))) {
      for (const hit of hits) {
        minted.push(createTraceEvent(options.runId, seq, "marker.seen", hit.simTime, markerId, hit.scope, hit.scope, {
          alias: hit.alias,
          marker: markerId,
          source_event_id: hit.eventId,
          source_event_kind: hit.eventKind
        }, [hit.eventId]));
        countEvent();
        seq += 1;
      }
    }
    markerEvents = minted;
    return [...minted];
  };

  return {
    ticks: options.ticks,
    get nextTick() {
      return nextTick;
    },
    actResults: worldActs.results,
    variables: state,
    scheduleNavigation(changes) {
      const navigation = runtime.clearance?.navigation;
      if (navigation) return navigation.schedule(changes, nextTick, options.ticks);
      if (Array.isArray(changes) && changes.length === 0) return [];
      throw new Error("this Simfile declares no navigation network");
    },
    ingestWorldActs: (acts) => worldActs.ingest(acts, nextTick),
    observe: (actor, sense, since, input) => engine.observe(actor, sense, presence, transit, nextTick, since, input),
    step,
    finish,
    tripDetail,
    streams: () => [{ stream: DEFAULT_EMITTER_STREAM_ID, seq: seq - 1, withheld: false },
      ...(streams?.finals() ?? []).map((entry) => ({ ...entry, withheld: tripDetail === "crowd" }))],
    footCensus: () => {
      const feet = runtime.clearance?.navigation?.feet;
      if (!feet) return undefined;
      return {
        ...feet.census,
        spacingChecks: feet.spacingChecks,
        byCohort: Object.fromEntries([...feet.cohortCensus].map(([cohort, counts]) => [cohort, { ...counts }]))
      };
    }
  };
};
