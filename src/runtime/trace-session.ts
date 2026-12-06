import { scanMarkers } from "../ledger/markers.js";
import type { NavigationChange } from "../schema/movement.js";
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
  const runtime = compileRuntime(simfile);
  const presence = { ...runtime.initialPresence };
  const transit = new Map<string, TransitState>();
  const state: Record<string, number> = {};
  for (const [id, value] of Object.entries(runtime.initialState)) {
    const range = runtime.ranges.get(id);
    if (!range) {
      throw new Error(`variable ${id} missing range`);
    }
    state[id] = clampAndRound(value, range, precision);
  }

  const planners = createRoutePlanners(simfile, clock.simPerTickSeconds, options.seed);
  const engine = new GoalEngine(simfile, runtime.travelOptions, options.seed, clock.simPerTickSeconds, planners, runtime.derived);
  const goals = engine.size > 0 ? engine : undefined;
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
      ...(planners.size > 0 && { planners })
    });
    seq = result.nextSeq;
    nextTick = tick + 1;
    for (const event of result.events) {
      if (hasMarkers) {
        markerSources.push(event);
      }
      countEvent();
    }
    return { sample: result.sample, events: result.events };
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
    finish
  };
};
