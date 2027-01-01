import { createMarkerScanner, type MarkerCoverageResult } from "../ledger/markers.js";
import type { ProbeEvaluationResult, ProbeSample } from "../report/probes.js";
import type { Simfile } from "../schema/model.js";
import { readSimfilePlaceUses, readSimfileStreetNames } from "../schema/parse.js";
import { emptyProjectViewerExtensionsBytes } from "../viewer-extension/emptyDeclaration.js";
import {
  buildMoltnetArtifact,
  createLedgerLines,
  evaluateMarkers,
  evaluateProbes,
  isMoltnetEvent,
  manifestFor,
  manifestYaml,
  prettyJson,
  probeSample,
  reportMoltnetSection,
  telemetryShape,
  type RunRecordInput,
  type RunReport
} from "./run-record-build.js";
import { prettyJsonParts, StreamedArray, type RecordSpool } from "./run-text.js";
import { createStreamDigests } from "./stream-declaration.js";
import type { SimfileTraceSession, SimfileTraceSessionStep } from "./trace-session.js";
import type { RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";
import { createViewerPlanSampler } from "./viewer-plan.js";
import { createViewerSpatialIndex, viewerPresence, viewerSpatialSample } from "./viewer-spatial.js";
import { createSampleTicks, viewerFact, viewerTraceShape } from "./viewer-trace.js";

/** One record file as the host writes it: literal text and the host's own spools, in order. */
export interface RunRecordStreamFile<S extends RecordSpool> {
  path: string;
  parts: readonly (string | S)[];
}

export interface RunRecordStream<S extends RecordSpool> {
  /** Writes one stepped tick into the record: its ledger lines, telemetry sample and viewer entries. */
  add(step: SimfileTraceSessionStep): void;
  /** Closes the record with the markers the session minted after its last tick. */
  finish(markers: readonly RuntimeTraceEvent[]): void;
  /** Every file of the record, for the Simfile, source and options it was run with. */
  files(input: RunRecordInput): RunRecordStreamFile<S>[];
  /** The report the record holds. */
  report(input: RunRecordInput): RunReport;
}

/**
 * Builds a run record while the run steps, so a long run never holds its trace: each tick's ledger lines,
 * telemetry sample and viewer entries go to spools the host provides (`spool()` makes one), and only what the
 * closing files need of the whole run is kept (who was where, the streams' digests, the last poses). A world that
 * declares probes keeps what they read (every event and each sample's variables); one with markers keeps their hits.
 * The files hold the very bytes `writeRunRecord` puts on disk for the same run.
 */
export const createRunRecordStream = <S extends RecordSpool>(
  simfile: Simfile,
  session: SimfileTraceSession,
  options: { runId: string; seed: string },
  spool: () => S
): RunRecordStream<S> => {
  // A world with cohorts writes what `trip_detail` records; rules, probes and markers saw every event.
  const crowd = simfile.cohorts !== undefined && Object.keys(simfile.cohorts).length > 0;
  const ledgerLine = createLedgerLines(options.runId);
  const ledger = spool();
  const telemetry = new StreamedArray(spool());
  const facts = new StreamedArray(spool());
  const presence = new StreamedArray(spool());
  const spatial = new StreamedArray(spool());
  const snapshotEvery = simfile.telemetry?.snapshot_every;
  const withPlaces = Object.keys(simfile.places).length > 0;
  const index = createViewerSpatialIndex(simfile);
  const ticks = createSampleTicks();
  const plan = createViewerPlanSampler(simfile);
  const markerScan = createMarkerScanner(simfile.markers);
  const digests = createStreamDigests();
  const probed = Object.keys(simfile.probes).length > 0;
  const probeEvents: RuntimeTraceEvent[] = [];
  const probeSamples: ProbeSample[] = [];
  const moltnetEvents: RuntimeTraceEvent[] = [];
  let heldSample: RuntimeVariableSample | undefined;
  let finished = false;
  let report: RunReport | undefined;
  let outcome: { markers: MarkerCoverageResult[]; probes: ProbeEvaluationResult[] } | undefined;

  const seeEvents = (events: readonly RuntimeTraceEvent[]): void => {
    for (const event of events) {
      markerScan.add(event);
      if (crowd) digests.add(event);
      if (probed) probeEvents.push(event);
      if (isMoltnetEvent(event)) moltnetEvents.push(event);
    }
  };
  const writeEvents = (events: readonly RuntimeTraceEvent[]): void => {
    for (const event of events) {
      ledger.write(ledgerLine(event));
      index.addEvent(event);
      facts.push(viewerFact(event, ticks.tickOf(event)));
    }
  };
  // Telemetry keeps every `snapshot_every`-th sample and the last, so one sample waits to learn whether it is last.
  const holdSample = (sample: RuntimeVariableSample | undefined): void => {
    if (heldSample && (snapshotEvery === undefined || heldSample.tick % snapshotEvery === 0 || sample === undefined)) telemetry.push(heldSample);
    heldSample = sample;
  };

  const reportOf = (input: RunRecordInput): RunReport => {
    if (!outcome) throw new Error("finish the run before taking its record");
    const moltnet = reportMoltnetSection(input);
    return report ??= {
      markers: outcome.markers,
      ...(moltnet ? { moltnet } : {}),
      probes: outcome.probes,
      run_id: input.runId,
      seed: input.seed,
      ticks: input.ticks,
      world_acts: session.actResults
    };
  };

  return {
    add(step) {
      if (finished) throw new Error("the run record is closed");
      const written = crowd ? step.recorded : step;
      seeEvents(step.events);
      if (probed) probeSamples.push(probeSample(step.sample));
      ticks.add(written.sample);
      index.addSample(written.sample);
      writeEvents(written.events);
      for (const entry of viewerPresence(simfile, written.events, (tick) => tick === written.sample.tick ? written.sample : undefined)) presence.push(entry);
      holdSample(written.sample);
      plan?.addEvents(written.events);
      const planSample = plan?.sample(written.sample);
      if (withPlaces) {
        const sample = viewerSpatialSample(simfile, written.sample);
        spatial.push(planSample === undefined ? sample : { ...sample, plan: planSample });
      }
    },
    finish(markers) {
      if (finished) return;
      finished = true;
      seeEvents(markers);
      writeEvents(markers);
      holdSample(undefined);
      for (const array of [telemetry, facts, presence, spatial]) array.close();
      const hits = markerScan.hits();
      outcome = { markers: evaluateMarkers(simfile, hits), probes: evaluateProbes(simfile, probeEvents, probeSamples) };
      probeEvents.length = 0;
      probeSamples.length = 0;
    },
    report: reportOf,
    files(input) {
      const runReport = reportOf(input);
      const { markers, probes } = outcome!;
      const fidelitySchedule = session.fidelitySchedule();
      const manifest = manifestFor(input, {
        ...(fidelitySchedule && { fidelitySchedule }),
        ...(crowd && { recorded: { tripDetail: session.tripDetail, streams: session.streams() } }),
        digest: digests.digest
      });
      const viewer = viewerTraceShape({
        simfile, runId: options.runId, seed: options.seed, variables: session.variables, markers, probes, index,
        // Street names and place uses are presentation only: the engine never sees them, the viewer prints them.
        streets: readSimfileStreetNames(input.sourceText, { path: input.sourcePath, files: input.sourceFiles }),
        uses: readSimfilePlaceUses(input.sourceText, { path: input.sourcePath, files: input.sourceFiles })
      }, { ledgerFacts: facts, presence, spatialSamples: withPlaces ? spatial : [] });
      const pretty = (value: Record<string, unknown>) => [...prettyJsonParts<S>(value)];
      const extensions = input.viewerExtensionsBytes ?? emptyProjectViewerExtensionsBytes();
      return [
        { path: "ledger.jsonl", parts: [ledger] },
        { path: "manifest.yaml", parts: [manifestYaml(manifest)] },
        { path: "report.json", parts: [prettyJson(runReport)] },
        { path: "telemetry.json", parts: pretty(telemetryShape(simfile, options.runId, telemetry)) },
        { path: "viewer-trace.json", parts: pretty(viewer) },
        { path: "viewer-extensions.json", parts: [new TextDecoder().decode(extensions)] },
        ...(input.moltnetArtifact
          ? [{ path: `moltnet-${input.moltnetArtifact}.json`, parts: [prettyJson(buildMoltnetArtifact(input.moltnetArtifact, options.runId, moltnetEvents, markerScan.hits()))] }]
          : [])
      ];
    }
  };
};
