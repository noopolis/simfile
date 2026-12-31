import type { DynamicsSessionSnapshot } from "../dynamics/types.js";
import { sha256Hex } from "../kernel/sha256.js";
import { stableStringify } from "../ledger/stable.js";
import type { Simfile } from "../schema/model.js";
import type { NavigationChange } from "../schema/movement.js";
import type { ComposedDynamics } from "./composed-dynamics.js";
import type { SeekOptions, SimfileTraceSession, SimfileTraceSessionOptions, TraceStepOptions } from "./trace-contract.js";
import type { QueuedWorldAct, RuntimeTraceEvent, TransitState, WorldActResult } from "./types.js";

type Input = { tick: number } & (
  | { acts: readonly QueuedWorldAct[] }
  | { changes: readonly NavigationChange[] }
  | { observe: Parameters<SimfileTraceSession["observe"]> }
  | { target: number; seek: Omit<SeekOptions, "onSample"> }
  | { step: TraceStepOptions }
);

interface TraceState {
  nextTick: number;
  seq: number;
  eventCount: number;
  lastClockSyncId?: string;
  variables: Record<string, number>;
  presence: Record<string, string>;
  transit: [string, TransitState][];
  rules: { id: string; previousMatch: boolean; hasFired: boolean; holds: [string, number][] }[];
  generators: [string, number][][];
  markerSources: RuntimeTraceEvent[];
  markerEvents?: RuntimeTraceEvent[];
  actResults: WorldActResult[];
}

export interface TraceSnapshot extends TraceState {
  version: "simfile.trace-snapshot.v1";
  world: string;
  checksum: string;
  // Draws are counter based. The seed and next tick fully specify the RNG cursor.
  seed: string;
  inputs: Input[];
  dynamics?: DynamicsSessionSnapshot;
}

export interface TraceEngine extends Omit<SimfileTraceSession, "snapshot" | "restore"> {
  capture(): TraceState;
  resume(state: TraceState, inputs: Input[]): void;
  readonly needsReplay: boolean;
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// Stateful navigation, planners and crowd policies maintain private caches and shared
// object identities. Rebuild them from the seed and sparse external inputs on restore.
function replay(engine: TraceEngine, snapshot: TraceSnapshot): void {
  const advance = (tick: number) => {
    if (!Number.isSafeInteger(tick) || tick < engine.nextTick || tick > snapshot.nextTick)
      throw new Error("invalid trace snapshot input tick");
    while (engine.nextTick < tick) engine.step();
  };
  for (const input of snapshot.inputs) {
    advance(input.tick);
    if ("changes" in input) engine.scheduleNavigation(input.changes);
    else if ("observe" in input) engine.observe(...input.observe);
    else if ("acts" in input) engine.ingestWorldActs(input.acts);
    else if ("step" in input) engine.step(input.step);
    else engine.seek(input.target, input.seek);
  }
  advance(snapshot.nextTick);
  if (snapshot.markerEvents) engine.finish();
}

export function checkpointSession(
  simfile: Simfile, options: SimfileTraceSessionOptions, dynamics: ComposedDynamics | undefined,
  createEngine: () => TraceEngine
): SimfileTraceSession {
  let engine = createEngine();
  let inputs: Input[] = [];
  const initial = dynamics?.snapshot();
  let identity: string | undefined;
  const world = () => identity ??= sha256Hex(stableStringify({
    simfile, runId: options.runId, precision: options.precision, fidelity: options.fidelitySchedule,
    tripDetail: engine.tripDetail, provider: initial?.provenance
  }));
  let faulted = false;
  const guard = <T>(run: () => T): T => {
    if (faulted) throw new Error("trace session faulted; restore a checkpoint before continuing");
    try { return run(); }
    catch (error) { faulted = true; throw error; }
  };
  const ingest = (acts: readonly QueuedWorldAct[]) => {
    const results = engine.ingestWorldActs(acts);
    if (acts.length) inputs.push({ tick: engine.nextTick, acts: copy(acts) });
    return results;
  };
  return {
    get ticks() { return engine.ticks; },
    get nextTick() { return engine.nextTick; },
    get variables() { return engine.variables; },
    get actResults() { return engine.actResults; },
    get fidelity() { return engine.fidelity; },
    get tripDetail() { return engine.tripDetail; },
    get wasmCoreActive() { return engine.wasmCoreActive; },
    get wasmCoreFallbackReason() { return engine.wasmCoreFallbackReason; },
    dynamicsProvenance: dynamics?.provenance,
    fidelitySchedule: () => engine.fidelitySchedule(),
    streams: () => engine.streams(),
    footCensus: () => engine.footCensus(),
    finish: () => engine.finish(),
    ingestWorldActs: ingest,
    scheduleNavigation(changes) {
      const result = engine.scheduleNavigation(changes);
      if (changes.length) inputs.push({ tick: engine.nextTick, changes: copy(changes) });
      return result;
    },
    observe(...args) {
      const result = engine.observe(...args);
      if (engine.needsReplay) inputs.push({ tick: engine.nextTick, observe: copy(args) });
      return result;
    },
    step(step) {
      const tick = engine.nextTick;
      if (step?.dynamicsActions?.length && !dynamics) throw new Error("dynamicsActions require a dynamics provider");
      if (tick >= engine.ticks) throw new Error(`run closed: all ${engine.ticks} ticks have been stepped`);
      if (step?.worldActs?.length) ingest(step.worldActs);
      const result = guard(() => engine.step(step));
      if (step && (step.fidelity || step.dynamicsActions?.length)) {
        const { worldActs: _submitted, ...settings } = step;
        inputs.push({ tick, step: copy(settings) });
      }
      return result;
    },
    seek(target, seek = {}) {
      const tick = engine.nextTick;
      const result = engine.seek(target, seek);
      const { onSample: _callback, ...settings } = seek;
      inputs.push({ tick, target, seek: copy(settings) });
      return result;
    },
    snapshot() {
      if (faulted) throw new Error("cannot snapshot a faulted session");
      const state = copy({
        version: "simfile.trace-snapshot.v1" as const, world: world(), seed: options.seed,
        ...engine.capture(), inputs,
        ...(dynamics && { dynamics: JSON.parse(stableStringify(dynamics.snapshot())) as DynamicsSessionSnapshot })
      });
      return { ...state, checksum: sha256Hex(stableStringify(state)) };
    },
    restore(value) {
      const snapshot = copy(value);
      const { checksum, ...state } = snapshot;
      if (checksum !== sha256Hex(stableStringify(state)) || snapshot.version !== "simfile.trace-snapshot.v1" || snapshot.world !== world() || snapshot.seed !== options.seed
        || !Number.isSafeInteger(snapshot.nextTick) || snapshot.nextTick < 0 || snapshot.nextTick > options.ticks
        || Boolean(snapshot.dynamics) !== Boolean(dynamics) || (snapshot.dynamics && snapshot.dynamics.next_tick !== snapshot.nextTick))
        throw new Error("trace snapshot does not match session");
      const previous = dynamics?.snapshot();
      const next = createEngine();
      try {
        if (next.needsReplay || snapshot.inputs.some(input => "target" in input || ("step" in input && input.step.fidelity))) {
          if (initial) dynamics?.restore(initial);
          replay(next, snapshot);
        } else next.resume(snapshot, snapshot.inputs);
        if (stableStringify(next.capture()) !== stableStringify(engineState(snapshot)))
          throw new Error("trace snapshot state mismatch");
        if (snapshot.dynamics) dynamics?.restore(snapshot.dynamics);
      } catch (error) {
        if (previous) dynamics?.restore(previous);
        throw error;
      }
      inputs = snapshot.inputs;
      engine = next;
      faulted = false;
    }
  };
}

const engineState = ({ version, world, seed, inputs, dynamics, checksum, ...state }: TraceSnapshot): TraceState => state;
