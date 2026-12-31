import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { composedCausalLines, composedCausalPath, composedManifest } from "./composed-record.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { engineIdentity } from "./run-streams.js";
import { buildRunRecord, manifestYaml, type MoltnetArtifactKind, type RunRecordInput, type RunReport } from "./run-record-build.js";
import { runSimfileTrace } from "./trace-run.js";
import type { RuntimeTrace } from "./types.js";
import type { ViewerContractTrace } from "./viewer-trace.js";
import { writeLedgerJsonl, writeParts, writePrettyJson } from "./run-writer.js";

// Re-exported so the `emit-causal-fixture` npm script (the real entry
// point into simfile) has a single, stable import surface next to the rest
// of run-record's artifact-writing API. See causal-fixture.ts for the
// noopolis.causal-event.v1 wire mapping.
export { buildCausalFixtureRecords, toCausalFixtureRecord, type CausalFixtureRecord } from "./causal-fixture.js";
export {
  buildRunRecord,
  runRecordFiles,
  type MoltnetArtifactEntry,
  type MoltnetArtifactKind,
  type MoltnetDeliveryArtifact,
  type MoltnetTranscriptArtifact,
  type RunRecordContents,
  type RunRecordFile,
  type RunRecordInput,
  type RunReport,
  type TelemetryArtifact
} from "./run-record-build.js";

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
  trace: RuntimeTrace;
  viewerTrace: ViewerContractTrace;
  viewerTracePath: string;
}

export const writeRunRecord = async (options: RunRecordOptions): Promise<RunRecordResult> => {
  const trace = runSimfileTrace(options.simfile, {
    dynamicsProvider: options.dynamicsProvider, dynamicsProvenance: options.dynamicsProvenance,
    dynamicsSession: options.dynamicsSession, dynamicsActions: options.dynamicsActions,
    precision: options.precision,
    runId: options.runId,
    seed: options.seed,
    ticks: options.ticks,
    worldActs: options.worldActs,
    ...(options.tripDetail && { tripDetail: options.tripDetail }),
    ...(options.fidelitySchedule && { fidelitySchedule: options.fidelitySchedule }),
    ...(options.wasmCore && { wasmCore: options.wasmCore })
  });
  const contents = buildRunRecord({ ...options, engine: options.engine ?? engineIdentity }, trace);

  await mkdir(options.outDir, { recursive: true });
  const manifestPath = join(options.outDir, "manifest.yaml");
  const ledgerPath = join(options.outDir, "ledger.jsonl");
  const reportPath = join(options.outDir, "report.json");
  const telemetryPath = join(options.outDir, "telemetry.json");
  const viewerTracePath = join(options.outDir, "viewer-trace.json");
  const viewerExtensionsPath = join(options.outDir, "viewer-extensions.json");
  const moltnetArtifactPath = contents.moltnet ? join(options.outDir, contents.moltnet.path) : undefined;
  // The ledger is validated line by line as it streams out; large artifacts stream too.
  await writeLedgerJsonl(ledgerPath, contents.written.events, options.runId);
  await writeFile(manifestPath, manifestYaml(contents), "utf8");
  await writeFile(reportPath, `${JSON.stringify(contents.report, null, 2)}\n`, "utf8");
  await writePrettyJson(telemetryPath, contents.telemetry as unknown as Record<string, unknown>);
  await writePrettyJson(viewerTracePath, contents.viewerTrace as unknown as Record<string, unknown>);
  await writeFile(viewerExtensionsPath, contents.viewerExtensions);
  if (contents.moltnet && moltnetArtifactPath) {
    await writeFile(moltnetArtifactPath, `${JSON.stringify(contents.moltnet.artifact, null, 2)}\n`, "utf8");
  }

  if (options.simfile.dynamics) {
    await mkdir(join(options.outDir, "raw/world"), { recursive: true });
    await writeParts(join(options.outDir, composedCausalPath), composedCausalLines(contents.written));
    const paths = ["manifest.yaml", "ledger.jsonl", "report.json", "telemetry.json", "viewer-trace.json",
      "viewer-extensions.json", composedCausalPath, ...(contents.moltnet ? [contents.moltnet.path] : [])];
    const artifacts = await Promise.all(paths.map(async path => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(join(options.outDir, path))) hash.update(chunk);
      return { path, sha256: hash.digest("hex") };
    }));
    await writeFile(join(options.outDir, "manifest.json"), composedManifest(contents.written, artifacts));
  }

  return {
    ledgerPath,
    manifestPath,
    moltnetArtifactPath,
    outDir: options.outDir,
    report: contents.report,
    reportPath,
    telemetryPath,
    trace,
    viewerTrace: contents.viewerTrace,
    viewerTracePath
  };
};
