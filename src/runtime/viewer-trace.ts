import type { MarkerCoverageResult } from "../ledger/markers.js";
import type { ProbeEvaluationResult } from "../report/probes.js";
import type { Simfile } from "../schema/model.js";
import type { RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";
import {
  buildViewerCorridors,
  buildViewerPresence,
  buildViewerSpatialSamples,
  createViewerSpatialIndex,
  type ViewerSpatialIndex
} from "./viewer-spatial.js";
import { buildViewerPlan, buildViewerPlanSamples, type ViewerPlan, type ViewerPlanSample } from "./viewer-plan.js";
import { parseClockSpec } from "./clock.js";

export interface ViewerTraceRoom {
  id: string;
  kind: "room" | "square";
  label: string;
  members: string[];
  place_id?: string;
  scene: [number, number, number];
  scale?: [number, number];
  scope: string;
}

export interface ViewerTraceCorridor {
  direction?: "bidirectional" | "one_way";
  from_room: string;
  id: string;
  path: Array<{ x: number; y: number }>;
  to_room: string;
  travel_ticks?: number;
  width?: number;
}

export interface ViewerTraceAgent {
  detail?: string;
  id: string;
  label?: string;
  label_hint?: string;
  scope: string;
}

export interface ViewerTraceFact {
  actor: string;
  /** The recorded `cause_event_ids`, when the event names any. */
  causes?: string[];
  detail: string;
  event_id: string;
  kind: string;
  payload: RuntimeTraceEvent["payload"];
  provenance: RuntimeTraceEvent["provenance"];
  scope?: string;
  sim_time: number;
  target: string;
  tick: number;
  type: "clock.sync" | "presence.arrived" | "presence.left" | "world.message" | "world.dm" | "rule.fired" | "marker.seen" | "probe" | "other";
}

export interface ViewerPresenceArrived {
  actor: string;
  room: string;
  tick: number;
  type: "presence.arrived";
}

export interface ViewerPresenceDeparted {
  actor: string;
  from_room: string;
  path_id: string;
  tick: number;
  to_room: string;
  type: "presence.departed";
}

export interface ViewerPresenceInTransit {
  actor: string;
  arrived_at: number;
  from_room: string;
  path_id: string;
  started_at: number;
  tick: number;
  to_room: string;
  type: "presence.in_transit";
}

export type ViewerPresence = ViewerPresenceArrived | ViewerPresenceDeparted | ViewerPresenceInTransit;

export interface ViewerSpatialTransit {
  agent: string;
  from_room: string;
  path_id: string;
  ticks_remaining: number;
  to_room: string;
}

export interface ViewerSpatialCrowd {
  at: Record<string, number>;
  travelling: number;
}

export interface ViewerSpatialSample {
  /** Object ids that cut directly to this authoritative sample. */
  discontinuities?: string[];
  occupancy: Record<string, string[]>;
  /** With cohorts: crowd counts per room id and total travelling; omitted when no cohorts exist. */
  crowd?: ViewerSpatialCrowd;
  /** Optional exact positions for place-bearing world objects at this tick. */
  objects?: ViewerSpatialObjectSample[];
  /** Walker and body poses on the street plan, present when the trace has `plan`. */
  plan?: ViewerPlanSample;
  tick: number;
  transit: ViewerSpatialTransit[];
}

export interface ViewerSpatialObjectSample {
  id: string;
  position: [number, number];
  /** World units per authoritative simulation tick. */
  velocity?: [number, number];
}

export interface ViewerInspectionField {
  label: string;
  value: string;
}

/**
 * A bounded, already-redacted inspector projection. Producers decide which
 * public facts exist; the viewer never reaches behind this projection.
 */
export interface ViewerTraceInspection {
  fields: ViewerInspectionField[];
  node_id: string;
}

/**
 * Optional public inspector snapshots for replay cursors. Producers emit only
 * redacted changes, so the viewer never reaches behind this projection.
 */
export interface ViewerTraceInspectionSample {
  inspections: ViewerTraceInspection[];
  tick: number;
}

export interface ViewerTraceSignal {
  detail: string;
  geometry?: "cube" | "sphere";
  id: string;
  kind: "variable" | "marker" | "probe";
  label: string;
  scene: [number, number, number];
  scale?: number | [number, number, number];
  scope: string;
  value: string;
}

export interface ViewerContractTrace {
  agents: ViewerTraceAgent[];
  corridors: ViewerTraceCorridor[];
  ledger_facts: ViewerTraceFact[];
  /** Public ingestion lifecycle; omitted by older and non-live producers. */
  playback_status?: "live" | "completed" | "failed";
  /** Optional bounded, already-redacted terminal diagnostic from the producer. */
  terminal_detail?: string;
  inspections?: ViewerTraceInspection[];
  inspection_samples?: ViewerTraceInspectionSample[];
  presence: ViewerPresence[];
  rooms: ViewerTraceRoom[];
  run_id: string;
  run_name: string;
  /** Run seed for viewer-only on-demand crowd placement; emitted only for traces with cohorts. */
  seed?: string;
  signals: ViewerTraceSignal[];
  spatial_samples: ViewerSpatialSample[];
  /** The street plan in metres, for worlds that declare `navigation`. */
  plan?: ViewerPlan;
  /** Authoritative simulated milliseconds represented by one tick. */
  tick_duration_ms?: number;
  version: "viewer.trace.v1";
}

const contentDetail = (event: RuntimeTraceEvent): string => {
  const payload = typeof event.payload === "object" && event.payload !== null
    ? event.payload as Record<string, unknown>
    : {};
  const content = payload.content;
  if (typeof content === "string") {
    return content;
  }
  const reason = payload.reason;
  if (typeof reason === "string") {
    return reason;
  }
  return event.kind;
};

const factType = (kind: string): ViewerTraceFact["type"] => {
  if (
    kind === "clock.sync"
    || kind === "presence.arrived"
    || kind === "presence.left"
    || kind === "world.message"
    || kind === "world.dm"
    || kind === "rule.fired"
    || kind === "marker.seen"
  ) {
    return kind;
  }
  return "other";
};

/** One ledger event as the viewer lists it, at the tick of the first sample taken at its sim time. */
export const viewerFact = (event: RuntimeTraceEvent, tick: number): ViewerTraceFact => ({
  actor: event.actor,
  ...(event.cause_event_ids && event.cause_event_ids.length > 0 ? { causes: [...event.cause_event_ids] } : {}),
  detail: contentDetail(event),
  event_id: event.event_id,
  kind: event.kind,
  payload: event.payload,
  provenance: event.provenance,
  scope: event.scope,
  sim_time: event.sim_time,
  target: event.target,
  tick,
  type: factType(event.kind)
});

/** The tick of the first sample taken at each sim time, gathered as samples come. */
export const createSampleTicks = (): { add(sample: RuntimeVariableSample): void; tickOf(event: RuntimeTraceEvent): number } => {
  const ticks = new Map<number, number>();
  return {
    add(sample) {
      if (!ticks.has(sample.sim_time)) ticks.set(sample.sim_time, sample.tick);
    },
    tickOf: (event) => ticks.get(event.sim_time) ?? 0
  };
};

export const viewerSignals = (
  simfile: Simfile,
  variables: Readonly<Record<string, number>>,
  markers: readonly MarkerCoverageResult[],
  probes: readonly ProbeEvaluationResult[],
  rooms: readonly ViewerTraceRoom[]
): ViewerTraceSignal[] => {
  const roomByScope = new Map(rooms.map((room) => [room.scope, room.scene]));
  const signalAt = (scope: string, offset: number): [number, number, number] => {
    const [x, y] = roomByScope.get(scope) ?? [0, 0, 0];
    return [x + offset, y - 0.8, 0.58];
  };
  const variableSignals = Object.entries(simfile.variables).map(([id, variable], index) => ({
    detail: "Final variable value from runtime samples.",
    id,
    kind: "variable" as const,
    label: id,
    scene: signalAt(variable.scope, index * 0.22),
    scope: variable.scope,
    value: String(variables[id] ?? 0)
  }));
  const markerSignals = markers.map((marker, index) => ({
    detail: marker.detail,
    id: marker.markerId,
    kind: "marker" as const,
    label: marker.markerId,
    scene: signalAt(simfile.markers[marker.markerId]?.scopes[0] ?? "global", index * 0.22),
    scope: simfile.markers[marker.markerId]?.scopes[0] ?? "global",
    value: marker.passed ? "pass" : "fail"
  }));
  const probeSignals = probes.map((probe, index) => ({
    detail: `${probe.count} matching event(s)`,
    id: probe.probeId,
    kind: "probe" as const,
    label: probe.probeId,
    scene: [index * 0.26, -1.8, 0.58] as [number, number, number],
    scope: `probe:${probe.probeId}`,
    value: probe.passed ? "pass" : "fail"
  }));
  return [...variableSignals, ...markerSignals, ...probeSignals];
};

/** The viewer trace's arrays that grow with the run, as whole arrays or as arrays streamed into a spool. */
export interface ViewerTraceRunParts<F, P, S> {
  ledgerFacts: F;
  presence: P;
  spatialSamples: S;
}

/** What the viewer trace holds besides its growing arrays, from the world and the whole run's index. */
export interface ViewerTraceFrame {
  simfile: Simfile;
  runId: string;
  seed: string;
  variables: Readonly<Record<string, number>>;
  markers: readonly MarkerCoverageResult[];
  probes: readonly ProbeEvaluationResult[];
  index: ViewerSpatialIndex;
  streets?: ViewerPlan["streets"];
  uses?: Readonly<Record<string, string>>;
}

/** The viewer trace object in its key order, the order every host writes it in. */
export const viewerTraceShape = <F, P, S>(frame: ViewerTraceFrame, parts: ViewerTraceRunParts<F, P, S>): Record<string, unknown> => {
  const { simfile } = frame;
  const rooms = frame.index.rooms();
  const plan = buildViewerPlan(simfile, frame.streets ?? [], frame.uses ?? {});
  return {
    agents: frame.index.agents(),
    corridors: buildViewerCorridors(simfile, rooms),
    ledger_facts: parts.ledgerFacts,
    presence: parts.presence,
    rooms,
    run_id: frame.runId,
    run_name: simfile.name,
    ...(frame.index.hasCrowd ? { seed: frame.seed } : {}),
    signals: viewerSignals(simfile, frame.variables, frame.markers, frame.probes, rooms),
    spatial_samples: parts.spatialSamples,
    ...(plan === undefined ? {} : { plan }),
    tick_duration_ms: Math.round(parseClockSpec(simfile.clock).tickSeconds * 1000),
    version: "viewer.trace.v1"
  };
};

/** One run's viewer trace from its whole trace, built from the same parts a streamed record writes. */
export const buildViewerTrace = (
  simfile: Simfile,
  trace: RuntimeTrace,
  markers: readonly MarkerCoverageResult[],
  probes: readonly ProbeEvaluationResult[],
  streets: ViewerPlan["streets"] = [],
  uses: Readonly<Record<string, string>> = {}
): ViewerContractTrace => {
  const index = createViewerSpatialIndex(simfile);
  const ticks = createSampleTicks();
  for (const sample of trace.samples) {
    index.addSample(sample);
    ticks.add(sample);
  }
  for (const event of trace.events) index.addEvent(event);
  const planSamples = buildViewerPlanSamples(simfile, trace);
  const spatialSamples = buildViewerSpatialSamples(simfile, trace).map((sample, at) =>
    planSamples?.[at] === undefined ? sample : { ...sample, plan: planSamples[at]! });
  return viewerTraceShape({ simfile, runId: trace.runId, seed: trace.seed, variables: trace.variables, markers, probes, index, streets, uses }, {
    ledgerFacts: trace.events.map((event) => viewerFact(event, ticks.tickOf(event))),
    presence: buildViewerPresence(simfile, trace),
    spatialSamples
  }) as unknown as ViewerContractTrace;
};
