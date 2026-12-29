import type { DynamicsSession } from "../dynamics/session.js";
import type { DynamicsActionAttempt, DynamicsActionResult, DynamicsCommitmentOutcome, DynamicsProvider, DynamicsProvenance } from "../dynamics/types.js";
import type { ThroughEntry } from "../schema/goals.js";
import type { FidelityLevel, FidelityTickSpan } from "../schema/fidelity.js";
import type { LedgerEventEnvelope } from "../ledger/stable.js";
import type { BodyPose } from "../schema/movement.js";

/**
 * A world.act queued for deterministic ingestion at a given tick. This is the
 * Driver stand-in for a live agent tool call: `run_id`, `actor`,
 * `principal_id`, and `cause_event_ids` are trusted-injection fields (never
 * model-supplied); `act_id`, `action`, `variable`, `value` are the only
 * model-authored fields per the `world_act` tool surface.
 */
export interface QueuedVariableSetAct {
  at_tick: number;
  act_id: string;
  action: "variable:set";
  variable: string;
  value: number;
  actor: string;
  principal_id: string;
  cause_event_ids?: string[];
}

/** An agent actor's `go`: the same act a mechanical policy returns, landing at `at_tick`. */
export interface QueuedGoAct {
  at_tick: number;
  act_id: string;
  action: "affordance:go";
  input: { to: string; route?: string; mode?: string; lookup?: string; query?: Record<string, unknown>; through?: ThroughEntry[]; with?: readonly string[]; replan?: true; group?: "together" | "split" | "rejoin" };
  actor: string;
  principal_id: string;
  cause_event_ids?: string[];
}

/** An agent actor boards `line` at a stop serving the place it stands at, and rides until it leaves. */
export interface QueuedBoardAct {
  at_tick: number;
  act_id: string;
  action: "affordance:board";
  input: { line: string; stop?: string };
  actor: string;
  principal_id: string;
  cause_event_ids?: string[];
}

/** An agent actor riding a line gets off at the stop its body stands at, toward `to` when several places share it. */
export interface QueuedLeaveAct {
  at_tick: number;
  act_id: string;
  action: "affordance:leave";
  input: { to?: string };
  actor: string;
  principal_id: string;
  cause_event_ids?: string[];
}

/** The acts the goal engine serves for an agent actor's body. */
export type QueuedBodyAct = QueuedGoAct | QueuedBoardAct | QueuedLeaveAct;
export type QueuedWorldAct = QueuedVariableSetAct | QueuedBodyAct;

/** Rejection codes for a queued world.act, in ingestion check order. */
export type WorldActRejectionCode =
  | "unknown_variable"
  | "unknown_place"
  | "unknown_line"
  | "unknown_stop"
  | "full"
  | "not_aboard"
  | "not_stopped"
  | "unknown_route"
  | "invalid_input"
  | "already_travelling"
  | "already_there"
  | "unknown_mode"
  | "no_way"
  | "lookup_mismatch"
  | "not_authorized"
  | "out_of_range"
  | "not_finite"
  | "duplicate"
  | "run_closed";

/** Tool-facing outcome of ingesting a single queued world.act. */
export interface WorldActResult {
  accepted: boolean;
  act_id: string;
  event_id?: string;
  apply_tick?: number;
  code?: WorldActRejectionCode;
  /** An applied go whose cited lookup's snapshot the world no longer holds: it moved without that cause. */
  warning?: "lookup_expired";
}

export interface BrowserDynamicsProvenance {
  kind: "browser-bundle";
  sha256: string;
  label?: string;
}

export interface DynamicsOptions {
  dynamicsActions?: readonly DynamicsActionAttempt[];
  dynamicsProvider?: DynamicsProvider;
  dynamicsProvenance?: BrowserDynamicsProvenance;
  /** A verified local load. Browser callers can only inject a provider. */
  dynamicsSession?: DynamicsSession;
}

export interface RuntimeOptions extends DynamicsOptions {
  runId: string;
  seed: string;
  ticks: number;
  precision?: number;
  worldActs?: readonly QueuedWorldAct[];
  /** How much of the crowd's travel is recorded: overrides `navigation.trip_detail` (default `crowd`). */
  tripDetail?: "crowd" | "everyone";
  /** Optional runtime fidelity schedule overrides (`from_tick..to_tick=full|coarse`). */
  fidelitySchedule?: readonly FidelityTickSpan[];
  /** Diagnostics that must never change a run: `wakeEveryMember` reads every cohort member every tick. */
  diagnostics?: { wakeEveryMember?: boolean };
  /** Opt-in WebAssembly spatial core for clearance body sweeps (default `false`; falls back to JS if unavailable). */
  wasmCore?: boolean;
}

/** What a run with cohorts records under its `trip_detail`: the streams it writes and those it withholds. */
export interface RecordedRun {
  tripDetail: "crowd" | "everyone";
  events: RuntimeTraceEvent[];
  samples: RuntimeVariableSample[];
  /** Every stream's last seq, `world` first. */
  streams: { stream: string; seq: number; withheld: boolean }[];
}

export type RuntimeTraceEventPayload = Record<string, unknown> | Array<unknown> | string | number | boolean | null;

/**
 * A single runtime-emitted trace event. This is a `LedgerEventEnvelope`: every
 * event produced by `runSimfileTrace` carries the full causal envelope
 * (version, run_id, emitter, principal_id, recorded_at, cause_event_ids) —
 * those fields are typed optional here only so hand-written fixtures in other
 * modules' tests (which predate the causal envelope) keep type-checking.
 */
export type RuntimeTraceEvent = LedgerEventEnvelope<RuntimeTraceEventPayload>;

export interface LinkLoadSample {
  /** Directed navigation link key `"from>to"` (node indices). */
  link: string;
  /** Navigation corridor / section id, or `"from>to"` when unnamed. */
  corridor: string;
  /** Source node index in `navigation.nodes`. */
  from: number;
  /** Target node index in `navigation.nodes`. */
  to: number;
  /** Active mover units currently occupying this link. */
  load: number;
  /** Mesoscopic link capacity derived from length, lanes/width, and spacing. */
  capacity: number;
  /** Active mover units on this link split by movement profile (or mode fallback). */
  byProfile: Record<string, number>;
  /** Flow-group riders who entered this link on this tick, by profile (worlds with riding profiles). */
  entered?: Record<string, number>;
}

export interface FlowSample {
  byProfile: Record<string, number>;
  byCorridor: Record<string, number>;
  /** Active navigation links with load, capacity, and per-profile counts, sorted by link key. */
  byLink?: Record<string, LinkLoadSample>;
  /** Flow-group members who finished a trip this tick, by main mode (worlds with riding profiles). */
  trips?: Record<string, number>;
}

/** A run's crowd as counts: cohort members at rest by place, and how many are travelling. */
export interface CrowdSample {
  at: Record<string, number>;
  travelling: number;
  byCohort?: Record<string, number>;
  byProfile?: Record<string, number>;
  byCorridor?: Record<string, number>;
  /** Vehicles flow groups left parked, by place and profile. */
  parked?: Record<string, Record<string, number>>;
}

export interface RuntimeVariableSample {
  /** Fidelity level of this tick when fidelity scheduling or coarse jumps are active. */
  fidelity?: FidelityLevel;
  occupancy: Record<string, string[]>;
  /** With cohorts: the crowd as counts. Members at rest are never listed in `occupancy`. */
  crowd?: CrowdSample;
  /** With movement_profiles: active movers counted per profile and per corridor. */
  flows?: FlowSample;
  transit: TransitSample[];
  bodies?: BodySample[];
  closedSections?: string[];
  phase: string | undefined;
  sim_time: number;
  tick: number;
  variables: Record<string, number>;
}

export interface BodySample {
  navigation?: "blocked" | "detour" | "waiting";
  id: string;
  at: BodyPose;
  place?: string;
  profile?: string;
  waiting?: boolean;
  trail?: BodyPose[];
  service?: string;
  mode?: string;
  stop?: string;
  layoverUntil?: number;
  nextStop?: string;
  // Outside the service's declared hours.
  outOfService?: boolean;
  // Stops this leg passes without serving because a closure cut them off.
  skipping?: string[];
  progress?: number;
  lap?: number;
  passengers?: string[];
}

export interface FootPose {
  at?: BodyPose;
  awaitingEntry?: true;
  trail?: BodyPose[];
  trailTimes?: number[];
  navigation?: "blocked" | "detour" | "crowded" | "waiting" | "full";
}
export interface FootSegment extends FootPose {
  stage: "access" | "egress";
  from: number;
  to: number;
  startProgress: number;
  endProgress: number;
}

/** Canonical per-sample view of an agent that currently occupies no place. */
export interface TransitSample extends Partial<FootPose> {
  awaitingPlace?: true;
  exitBody?: string;
  footStage?: FootSegment["stage"];
  footProgress?: number;
  footSegments?: FootSegment[];
  agent: string;
  from: string;
  to: string;
  route?: string;
  corridor?: string;
  mode?: string;
  body?: string;
  driver?: string;
  progress?: number;
  departedAt?: number;
  motion?: number[];
  service?: string;
  board?: string;
  alight?: string;
  stage?: "access" | "waiting" | "riding" | "egress";
  stageProgress?: number;
  /** A rider at its stop whose vehicle came full. */
  full?: true;
  /** The waypoints a walk passes, with the progress at which it passes each. */
  through?: { place: string; progress: number }[];
  /** Movement profile id, when the mover uses a declared movement profile. */
  profile?: string;
  /** Linked group id, when moving as part of a linked party. */
  group?: string;
  ticksRemaining: number;
}

/** Mutable runtime form; arrivalTick makes replay timing explicit. */
export interface TransitState extends Omit<TransitSample, "ticksRemaining"> {
  arrivalTick: number;
}

export interface RuntimeTrace {
  dynamicsProvenance?: DynamicsProvenance | BrowserDynamicsProvenance;
  dynamicsResults?: DynamicsActionResult[];
  commitmentOutcomes?: DynamicsCommitmentOutcome[];
  runId: string;
  seed: string;
  ticks: number;
  variables: Record<string, number>;
  events: RuntimeTraceEvent[];
  samples: RuntimeVariableSample[];
  diagnostics: string[];
  actResults: WorldActResult[];
  /** Executed fidelity schedule when fidelity configuration, overrides, or coarse seeks ran. */
  fidelitySchedule?: FidelityTickSpan[];
  /** With cohorts: what the run records. `events` and `samples` stay the whole run, which rules and probes saw. */
  recorded?: RecordedRun;
}
