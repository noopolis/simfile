import { composedCausalLines, composedCausalPath, composedManifest } from "./composed-record.js";
import YAML from "yaml";

import { sha256Hex } from "../kernel/sha256.js";
import {
  evaluateContainmentMarker,
  evaluatePropagationMarker,
  scanMarkers,
  type MarkerCoverageResult
} from "../ledger/markers.js";
import { stableStringify } from "../ledger/stable.js";
import { createCanonicalLedgerEventValidator } from "../ledger/validation.js";
import { evaluateProbe, type ProbeDefinition, type ProbeEvaluationResult } from "../report/probes.js";
import { evaluateTranscriptAcceptance, type TranscriptAcceptanceResult } from "../report/transcripts.js";
import type { FidelityTickSpan } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { readSimfilePlaceUses, readSimfileStreetNames } from "../schema/parse.js";
import { emptyProjectViewerExtensionsBytes } from "../viewer-extension/emptyDeclaration.js";
import { chunkText, prettyJsonParts } from "./run-text.js";
import { declareStreams, type EngineIdentity } from "./stream-declaration.js";
import type { DynamicsOptions, QueuedWorldAct, RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample, WorldActResult } from "./types.js";
import { buildViewerTrace, type ViewerContractTrace } from "./viewer-trace.js";

/** What a run record is built from, wherever it is written. */
export interface RunRecordInput extends DynamicsOptions {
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
  dynamics_actions?: RuntimeTrace["dynamicsResults"];
  commitment_outcomes?: RuntimeTrace["commitmentOutcomes"];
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

const evaluateMarkers = (simfile: Simfile, trace: RuntimeTrace): MarkerCoverageResult[] => {
  const hits = scanMarkers(trace.events, simfile.markers);
  return Object.entries(simfile.markers).map(([markerId, marker]) => {
    const markerHits = hits[markerId] ?? [];
    return marker.mode === "containment"
      ? evaluateContainmentMarker(markerId, marker, markerHits)
      : evaluatePropagationMarker(markerId, marker, markerHits);
  });
};

const evaluateProbes = (simfile: Simfile, trace: RuntimeTrace): ProbeEvaluationResult[] =>
  Object.entries(simfile.probes).map(([probeId, probe]) =>
    evaluateProbe(probeId, { events: trace.events, samples: trace.samples }, probe as ProbeDefinition)
  );

const manifestFor = (options: RunRecordInput, trace: RuntimeTrace): Record<string, unknown> => {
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
    ...(trace.dynamicsProvenance && { dynamics_provenance: trace.dynamicsProvenance }),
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
    ...(trace.fidelitySchedule && { fidelity_schedule: trace.fidelitySchedule }),
    // A world with cohorts declares every stream it writes and each it withholds, so an omission is never a gap.
    ...(trace.recorded && { streams: declareStreams({ ...options, ...(trace.fidelitySchedule && { fidelitySchedule: trace.fidelitySchedule }), events: trace.events, recorded: trace.recorded }) })
  };
};

const telemetryFor = (simfile: Simfile, trace: RuntimeTrace): TelemetryArtifact => {
  const snapshotEvery = simfile.telemetry?.snapshot_every;
  const samples = snapshotEvery === undefined
    ? trace.samples
    : trace.samples.filter((sample, index) =>
      index === trace.samples.length - 1 || sample.tick % snapshotEvery === 0
    );
  return {
    run_id: trace.runId,
    samples,
    snapshot_every: snapshotEvery,
    version: "simfile.telemetry.v1"
  };
};

const MOLTNET_EVENT_KINDS = new Set(["world.dm", "world.message"]);

const markerIdsByEvent = (simfile: Simfile, trace: RuntimeTrace): Map<string, string[]> => {
  const hits = scanMarkers(trace.events, simfile.markers);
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
  event: RuntimeTrace["events"][number],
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

const buildMoltnetArtifact = (
  kind: MoltnetArtifactKind,
  simfile: Simfile,
  trace: RuntimeTrace
): MoltnetDeliveryArtifact | MoltnetTranscriptArtifact => {
  const markersByEvent = markerIdsByEvent(simfile, trace);
  const entries = trace.events
    .filter((event) => MOLTNET_EVENT_KINDS.has(event.kind))
    .map((event) => toMoltnetEntry(event, markersByEvent));

  return kind === "delivery"
    ? {
      source: "harness-derived",
      deliveries: entries,
      run_id: trace.runId,
      version: "simfile.moltnet.delivery.v1"
    }
    : {
      source: "harness-derived",
      entries,
      run_id: trace.runId,
      version: "simfile.moltnet.transcript.v1"
    };
};

const reportMoltnetSection = (options: RunRecordInput): RunReport["moltnet"] | undefined => {
  if (options.moltnetArtifact !== "transcript") {
    return undefined;
  }
  return {
    transcript: evaluateTranscriptAcceptance({ source: "harness-derived" })
  };
};

/** Everything a run record holds, built from the run's trace; each host writes it its own way. */
export interface RunRecordContents {
  /** The trace the ledger, telemetry and viewer hold: what `trip_detail` records. */
  written: RuntimeTrace;
  manifest: Record<string, unknown>;
  report: RunReport;
  telemetry: TelemetryArtifact;
  viewerTrace: ViewerContractTrace;
  viewerExtensions: Uint8Array;
  moltnet?: { path: string; artifact: MoltnetDeliveryArtifact | MoltnetTranscriptArtifact };
}

export const buildRunRecord = (input: RunRecordInput, trace: RuntimeTrace): RunRecordContents => {
  // Rules and probes saw every event; the ledger, telemetry and viewer hold what trip_detail records.
  const written: RuntimeTrace = trace.recorded ? { ...trace, events: trace.recorded.events, samples: trace.recorded.samples } : trace;
  const markers = evaluateMarkers(input.simfile, trace);
  const probes = evaluateProbes(input.simfile, trace);
  const moltnet = reportMoltnetSection(input);
  const report: RunReport = {
    markers,
    ...(moltnet ? { moltnet } : {}),
    probes,
    run_id: input.runId,
    seed: input.seed,
    ticks: input.ticks,
    ...(trace.dynamicsResults && { dynamics_actions: trace.dynamicsResults }),
    ...(trace.commitmentOutcomes && { commitment_outcomes: trace.commitmentOutcomes }),
    world_acts: trace.actResults
  };
  // Street names are presentation only: the engine never sees them, the viewer prints them.
  const streets = readSimfileStreetNames(input.sourceText, { path: input.sourcePath, files: input.sourceFiles });
  const places = readSimfilePlaceUses(input.sourceText, { path: input.sourcePath, files: input.sourceFiles });
  return {
    written,
    manifest: manifestFor(input, trace),
    report,
    telemetry: telemetryFor(input.simfile, written),
    viewerTrace: buildViewerTrace(input.simfile, written, markers, probes, streets, places),
    viewerExtensions: input.viewerExtensionsBytes ?? emptyProjectViewerExtensionsBytes(),
    ...(input.moltnetArtifact && {
      moltnet: { path: `moltnet-${input.moltnetArtifact}.json`, artifact: buildMoltnetArtifact(input.moltnetArtifact, input.simfile, trace) }
    })
  };
};

/** The ledger as written: one canonical line per event, each validated (envelope, per-stream seq, causes) on the way out. */
export const ledgerLines = function* (events: readonly RuntimeTraceEvent[], runId: string): Generator<string> {
  const validator = createCanonicalLedgerEventValidator({ runId });
  for (const event of events) {
    const line = stableStringify(event);
    validator.validate(JSON.parse(line) as unknown);
    yield `${line}\n`;
  }
};

export const manifestYaml = (contents: RunRecordContents): string => YAML.stringify(contents.manifest);

/** `JSON.stringify(value, null, 2)` and a newline: the bytes of every pretty JSON artifact. */
export const prettyJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** One run record file as text pieces of about a megabyte: a long run's artifacts exceed the longest string a JS engine holds. */
export interface RunRecordFile {
  path: string;
  chunks: readonly string[];
}

/**
 * The run record's files, each the very bytes `writeRunRecord` puts on disk (join a file's chunks),
 * for a host that keeps them in memory (a browser world).
 */
export const runRecordFiles = (input: RunRecordInput, trace: RuntimeTrace): RunRecordFile[] => {
  const contents = buildRunRecord(input, trace);
  const file = (path: string, parts: Iterable<string>): RunRecordFile => ({ path, chunks: [...chunkText(parts)] });
  const pretty = (value: object) => prettyJsonParts(value as Record<string, unknown>);
  const files = [
    file("ledger.jsonl", ledgerLines(contents.written.events, input.runId)),
    file("manifest.yaml", [manifestYaml(contents)]),
    file("report.json", [prettyJson(contents.report)]),
    file("telemetry.json", pretty(contents.telemetry)),
    file("viewer-trace.json", pretty(contents.viewerTrace)),
    file("viewer-extensions.json", [new TextDecoder().decode(contents.viewerExtensions)]),
    ...(contents.moltnet ? [file(contents.moltnet.path, [prettyJson(contents.moltnet.artifact)])] : [])
  ];
  if (input.simfile.dynamics) {
    files.push(file(composedCausalPath, composedCausalLines(contents.written)));
    const artifacts = files.map(({ path, chunks }) => ({ path, sha256: sha256(chunks.join("")) }));
    files.push(file("manifest.json", [composedManifest(contents.written, artifacts)]));
  }
  return files;
};
