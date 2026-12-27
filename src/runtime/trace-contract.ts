import type { DynamicsActionAttempt, DynamicsStepResult } from "../dynamics/types.js";
import type { FidelityLevel, FidelityTickSpan } from "../schema/fidelity.js";
import type { NavigationChange } from "../schema/movement.js";
import type { HandoffVerification } from "./fidelity-handoff.js";
import type { SeekOptions } from "./fidelity-session.js";
import type { CohortFootCensus } from "./foot-traffic.js";
import type { ObserveResult } from "./goal-engine.js";
import type { TraceSnapshot } from "./trace-snapshot.js";
import type { QueuedWorldAct, RuntimeOptions, RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample, WorldActResult } from "./types.js";

export type SimfileTraceSessionOptions = Omit<RuntimeOptions, "worldActs" | "dynamicsActions">;

export type { SeekOptions };

export interface SimfileTraceSessionSeek {
  readonly tick: number;
  readonly stepped: number;
  readonly fidelity: FidelityLevel;
  readonly currentFidelity: FidelityLevel;
  readonly sample: RuntimeVariableSample;
  readonly samples?: RuntimeVariableSample[];
  readonly events: RuntimeTraceEvent[];
  readonly recorded: { sample: RuntimeVariableSample; samples?: RuntimeVariableSample[]; events: RuntimeTraceEvent[] };
  readonly handoff?: HandoffVerification;
}

export interface TraceStepOptions {
  fidelity?: FidelityLevel;
  recordedOnly?: boolean;
  worldActs?: readonly QueuedWorldAct[];
  dynamicsActions?: readonly DynamicsActionAttempt[];
}

export interface SimfileTraceSessionStep {
  dynamics?: DynamicsStepResult;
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
  readonly dynamicsProvenance?: RuntimeTrace["dynamicsProvenance"];
  snapshot(): TraceSnapshot;
  restore(snapshot: TraceSnapshot): void;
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
  step(options?: TraceStepOptions): SimfileTraceSessionStep;
  /** Advances deterministically to `targetTick` (default `"coarse"` with `"full"` handoff). */
  seek(targetTick: number, options?: SeekOptions): SimfileTraceSessionSeek;
  /** Current execution fidelity level (`"full"` or `"coarse"`). */
  readonly fidelity: FidelityLevel;
  /** Executed fidelity spans for manifests/recompute, or `undefined` for untouched full runs. */
  fidelitySchedule(): FidelityTickSpan[] | undefined;
  /** Post-hoc marker scan over the whole stepped run; mints `marker.seen`
   * events whose seq continues after the last tick event. Idempotent. */
  finish(): RuntimeTraceEvent[];
  /** The `trip_detail` this session records under. */
  readonly tripDetail: "crowd" | "everyone";
  /** Every stream's last seq so far, `world` first, and whether `trip_detail` withholds it. */
  streams(): { stream: string; seq: number; withheld: boolean }[];
  /** Foot traffic detail census (full vs coarse walker-ticks and spacing checks), when `foot_spacing` is active. */
  footCensus(): { full: number; coarse: number; replayed: number; spacingChecks: number; byCohort: Record<string, CohortFootCensus> } | undefined;
  readonly wasmCoreActive: boolean;
  readonly wasmCoreFallbackReason: string | undefined;
}
