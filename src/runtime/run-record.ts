import { mkdir } from "node:fs/promises";

import "../wasm/register-embedded.js";
import { engineIdentity } from "./run-streams.js";
import type { RunRecordInput, RunReport } from "./run-record-build.js";
import { createRunRecordStream } from "./run-record-stream.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { fileSpools, writeRecordFile } from "./run-writer.js";

// Re-exported so the `emit-causal-fixture` npm script (the real entry
// point into simfile) has a single, stable import surface next to the rest
// of run-record's artifact-writing API. See causal-fixture.ts for the
// noopolis.causal-event.v1 wire mapping.
export { buildCausalFixtureRecords, toCausalFixtureRecord, type CausalFixtureRecord } from "./causal-fixture.js";
export {
  type MoltnetArtifactEntry,
  type MoltnetArtifactKind,
  type MoltnetDeliveryArtifact,
  type MoltnetTranscriptArtifact,
  type RunRecordFile,
  type RunRecordInput,
  type RunReport,
  type TelemetryArtifact
} from "./run-record-build.js";
export { createRunRecordStream, type RunRecordStream, type RunRecordStreamFile } from "./run-record-stream.js";

export interface RunRecordOptions extends RunRecordInput {
  outDir: string;
}

export interface RunRecordResult {
  ledgerPath: string;
  manifestPath: string;
  moltnetArtifactPath?: string;
  outDir: string;
  report: RunReport;
  reportPath: string;
  telemetryPath: string;
  viewerTracePath: string;
  /** Every variable's value after the last tick. */
  variables: Record<string, number>;
  /** Why the run fell back from an engine it was asked for, if it did. */
  diagnostics: string[];
}

/**
 * Runs a Simfile to its last tick and writes its run record, each tick's part of every file spooled to scratch
 * files in `outDir` as the run steps, so the run never holds its trace however long it is.
 */
export const writeRunRecord = async (options: RunRecordOptions): Promise<RunRecordResult> => {
  const session = createSimfileTraceSession(options.simfile, {
    precision: options.precision,
    runId: options.runId,
    seed: options.seed,
    ticks: options.ticks,
    ...(options.tripDetail && { tripDetail: options.tripDetail }),
    ...(options.fidelitySchedule && { fidelitySchedule: options.fidelitySchedule }),
    ...(options.wasmCore && { wasmCore: options.wasmCore })
  }, "runSimfileTrace");
  // Every queued act is ingested up front, before tick 0, as the batch trace does.
  session.ingestWorldActs(options.worldActs ?? []);
  await mkdir(options.outDir, { recursive: true });
  const stream = createRunRecordStream(options.simfile, session, options, fileSpools(options.outDir));
  for (let tick = 0; tick < options.ticks; tick += 1) stream.add(session.step());
  stream.finish(session.finish());
  const input = { ...options, engine: options.engine ?? engineIdentity };
  const paths = new Map(stream.files(input).map((file) => [file.path, writeRecordFile(options.outDir, file)]));
  const path = (name: string): string => paths.get(name)!;
  const moltnetArtifactPath = options.moltnetArtifact ? path(`moltnet-${options.moltnetArtifact}.json`) : undefined;
  return {
    ledgerPath: path("ledger.jsonl"),
    manifestPath: path("manifest.yaml"),
    ...(moltnetArtifactPath && { moltnetArtifactPath }),
    outDir: options.outDir,
    report: stream.report(input),
    reportPath: path("report.json"),
    telemetryPath: path("telemetry.json"),
    viewerTracePath: path("viewer-trace.json"),
    variables: session.variables,
    diagnostics: session.wasmCoreFallbackReason ? [session.wasmCoreFallbackReason] : []
  };
};
