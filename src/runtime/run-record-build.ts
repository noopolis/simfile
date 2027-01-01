import YAML from "yaml";

import { sha256Hex } from "../kernel/sha256.js";
import {
  evaluateContainmentMarker,
  evaluatePropagationMarker,
  type MarkerCoverageResult,
  type MarkerHit
} from "../ledger/markers.js";
import { stableStringify } from "../ledger/stable.js";
import { createCanonicalLedgerEventValidator } from "../ledger/validation.js";
import { evaluateProbe, type ProbeDefinition, type ProbeEvaluationResult, type ProbeSample } from "../report/probes.js";
import { evaluateTranscriptAcceptance, type TranscriptAcceptanceResult } from "../report/transcripts.js";
import type { FidelityTickSpan } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { declareStreams, type EngineIdentity } from "./stream-declaration.js";
import type { QueuedWorldAct, RecordedRun, RuntimeTraceEvent, RuntimeVariableSample, WorldActResult } from "./types.js";

/** What a run record is built from, wherever it is written. */
export interface RunRecordInput {
  moltnetArtifact?: MoltnetArtifactKind;
  precision?: number;
  runId: string;
  seed: string;
  simfile: Simfile;
  sourcePath: string;
  /** Referenced files, such as a map file; each is recorded by digest beside the source. */
  sourceFiles?: Readonly<Record<string, string>>;
  sourceText: string;
  ticks: number;
  /** Overrides `navigation.trip_detail` for this run: `crowd` withholds cohort streams, `everyone` writes them. */
  tripDetail?: "crowd" | "everyone";
  /** Runtime `--fidelity` span overrides (`from_tick..to_tick=full|coarse`). */
  fidelitySchedule?: readonly FidelityTickSpan[];
  /** Opt-in WebAssembly clearance body sweep core (default `false`). */
  wasmCore?: boolean;
  worldActs?: readonly QueuedWorldAct[];
  viewerExtensionsBytes?: Uint8Array;
  /** The engine identity a crowd run's recompute recipe pins; read only when the run withholds a stream. */
  engine?: () => EngineIdentity;
}

export interface RunReport {
  markers: MarkerCoverageResult[];
  moltnet?: {
    transcript?: TranscriptAcceptanceResult;
  };
  probes: ProbeEvaluationResult[];
  run_id: string;
  seed: string;
  ticks: number;
  world_acts: WorldActResult[];
}

export interface TelemetryArtifact {
  run_id: string;
  samples: RuntimeVariableSample[];
  snapshot_every?: number;
  version: "simfile.telemetry.v1";
}

export type MoltnetArtifactKind = "delivery" | "transcript";

export interface MoltnetArtifactEntry {
  event_id: string;
  kind: "world.dm" | "world.message";
  marker_ids: string[];
  rule_id?: string;
  scope: string;
  sim_time: number;
  target: string;
  text?: string;
}

export interface MoltnetTranscriptArtifact {
  source: "harness-derived";
  entries: MoltnetArtifactEntry[];
  run_id: string;
  version: "simfile.moltnet.transcript.v1";
}

export interface MoltnetDeliveryArtifact {
  source: "harness-derived";
  deliveries: MoltnetArtifactEntry[];
  run_id: string;
  version: "simfile.moltnet.delivery.v1";
}

const sha256 = sha256Hex;

export const evaluateMarkers = (simfile: Simfile, hits: Readonly<Record<string, MarkerHit[]>>): MarkerCoverageResult[] =>
  Object.entries(simfile.markers).map(([markerId, marker]) => {
    const markerHits = hits[markerId] ?? [];
    return marker.mode === "containment"
      ? evaluateContainmentMarker(markerId, marker, markerHits)
      : evaluatePropagationMarker(markerId, marker, markerHits);
  });

export const evaluateProbes = (
  simfile: Simfile,
  events: readonly RuntimeTraceEvent[],
  samples: readonly ProbeSample[]
): ProbeEvaluationResult[] =>
  Object.entries(simfile.probes).map(([probeId, probe]) => evaluateProbe(probeId, { events, samples }, probe as ProbeDefinition));

/** What probes read of a sample: the whole run's samples cut to this, so a probe world keeps no positions. */
export const probeSample = ({ tick, sim_time, phase, variables, fidelity }: RuntimeVariableSample): ProbeSample =>
  ({ tick, sim_time, phase, variables, ...(fidelity !== undefined && { fidelity }) });

/** How a run ended, as its manifest declares it. */
export interface RunRecordEnding {
  fidelitySchedule?: readonly FidelityTickSpan[];
  /** Present when the world has cohorts: its trip detail and every stream's last seq. */
  recorded?: Pick<RecordedRun, "tripDetail" | "streams">;
  /** `streamDigest` of a stream over every event of the run. */
  digest: (stream: string) => string;
}

export const manifestFor = (options: RunRecordInput, ending: RunRecordEnding): Record<string, unknown> => {
  const artifacts: Record<string, string> = {
    ledger: "ledger.jsonl",
    report: "report.json",
    telemetry: "telemetry.json",
    viewer_extensions: "viewer-extensions.json",
    viewer_trace: "viewer-trace.json"
  };

  if (options.moltnetArtifact) {
    artifacts.moltnet = `moltnet-${options.moltnetArtifact}.json`;
  }

  return {
    simfile_version: options.simfile.simfile_version,
    run_id: options.runId,
    run_name: options.simfile.name,
    seed: options.seed,
    ticks: options.ticks,
    source: {
      path: options.sourcePath,
      sha256: sha256(options.sourceText),
      ...(Object.keys(options.sourceFiles ?? {}).length > 0 && {
        files: Object.fromEntries(Object.entries(options.sourceFiles!).sort(([a], [b]) => a < b ? -1 : 1)
          .map(([reference, text]) => [reference, sha256(text)]))
      })
    },
    artifacts,
    ...(ending.fidelitySchedule && { fidelity_schedule: ending.fidelitySchedule }),
    // A world with cohorts declares every stream it writes and each it withholds, so an omission is never a gap.
    ...(ending.recorded && { streams: declareStreams({ ...options, ...(ending.fidelitySchedule && { fidelitySchedule: ending.fidelitySchedule }), digest: ending.digest, recorded: ending.recorded }) })
  };
};

/** The telemetry artifact in its key order; `samples` is the array or its stream. */
export const telemetryShape = (simfile: Simfile, runId: string, samples: unknown): Record<string, unknown> => ({
  run_id: runId,
  samples,
  snapshot_every: simfile.telemetry?.snapshot_every,
  version: "simfile.telemetry.v1"
});

const MOLTNET_EVENT_KINDS = new Set(["world.dm", "world.message"]);

/** Whether an event belongs in the Moltnet artifact. */
export const isMoltnetEvent = (event: RuntimeTraceEvent): boolean => MOLTNET_EVENT_KINDS.has(event.kind);

const markerIdsByEvent = (hits: Readonly<Record<string, MarkerHit[]>>): Map<string, string[]> => {
  const markersByEvent = new Map<string, string[]>();

  for (const [markerId, markerHits] of Object.entries(hits)) {
    for (const hit of markerHits) {
      const existing = markersByEvent.get(hit.eventId) ?? [];
      existing.push(markerId);
      markersByEvent.set(hit.eventId, existing);
    }
  }

  for (const markerIds of markersByEvent.values()) {
    markerIds.sort();
  }

  return markersByEvent;
};

const toMoltnetEntry = (
  event: RuntimeTraceEvent,
  markersByEvent: ReadonlyMap<string, string[]>
): MoltnetArtifactEntry => {
  const payload = event.payload && typeof event.payload === "object"
    ? event.payload as Record<string, unknown>
    : undefined;

  return {
    event_id: event.event_id,
    kind: event.kind as MoltnetArtifactEntry["kind"],
    marker_ids: markersByEvent.get(event.event_id) ?? [],
    rule_id: typeof payload?.rule === "string" ? payload.rule : undefined,
    scope: event.scope,
    sim_time: event.sim_time,
    target: event.target,
    text: typeof payload?.content === "string"
      ? payload.content
      : typeof payload?.reason === "string"
        ? payload.reason
        : undefined
  };
};

/** The Moltnet artifact from the run's `world.dm` and `world.message` events, in run order. */
export const buildMoltnetArtifact = (
  kind: MoltnetArtifactKind,
  runId: string,
  events: readonly RuntimeTraceEvent[],
  hits: Readonly<Record<string, MarkerHit[]>>
): MoltnetDeliveryArtifact | MoltnetTranscriptArtifact => {
  const markersByEvent = markerIdsByEvent(hits);
  const entries = events.filter(isMoltnetEvent).map((event) => toMoltnetEntry(event, markersByEvent));

  return kind === "delivery"
    ? {
      source: "harness-derived",
      deliveries: entries,
      run_id: runId,
      version: "simfile.moltnet.delivery.v1"
    }
    : {
      source: "harness-derived",
      entries,
      run_id: runId,
      version: "simfile.moltnet.transcript.v1"
    };
};

export const reportMoltnetSection = (options: RunRecordInput): RunReport["moltnet"] | undefined => {
  if (options.moltnetArtifact !== "transcript") {
    return undefined;
  }
  return {
    transcript: evaluateTranscriptAcceptance({ source: "harness-derived" })
  };
};

/** Canonical ledger lines, each validated (envelope, per-stream seq, causes) on the way out. */
export const createLedgerLines = (runId: string): ((event: RuntimeTraceEvent) => string) => {
  const validator = createCanonicalLedgerEventValidator({ runId });
  return (event) => {
    const line = stableStringify(event);
    validator.validate(JSON.parse(line) as unknown);
    return `${line}\n`;
  };
};

export const manifestYaml = (manifest: Record<string, unknown>): string => YAML.stringify(manifest);

/** `JSON.stringify(value, null, 2)` and a newline: the bytes of every pretty JSON artifact. */
export const prettyJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** One run record file as text pieces of about a megabyte: a long run's artifacts exceed the longest string a JS engine holds. */
export interface RunRecordFile {
  path: string;
  chunks: readonly string[];
}
