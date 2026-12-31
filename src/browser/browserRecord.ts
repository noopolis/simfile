import type { DynamicsActionAttempt } from "../dynamics/types.js";
import type { FidelityTickSpan } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { runRecordFiles, type MoltnetArtifactKind, type RunRecordFile } from "../runtime/run-record-build.js";
import type { EngineIdentity } from "../runtime/stream-declaration.js";
import { createTraceRecorder } from "../runtime/trace-recorder.js";
import type { SimfileTraceSession, SimfileTraceSessionStep } from "../runtime/trace-session.js";
import type { QueuedWorldAct, RuntimeTrace, RuntimeTraceEvent } from "../runtime/types.js";

export interface BrowserRunRecordOptions {
  /** The Simfile's path as `simfile run` is given it, recorded in the manifest (`Simfile`, `./world/Simfile`). */
  sourcePath: string;
  /**
   * The engine build this bundle was made from, which a crowd run's recompute recipe pins. A browser
   * cannot read its own modules: compute it in Node with `engineIdentity()` from the same checkout.
   */
  engine?: EngineIdentity;
  moltnetArtifact?: MoltnetArtifactKind;
  viewerExtensionsBytes?: Uint8Array;
}

export interface BrowserRecordInput {
  simfile: Simfile;
  session: SimfileTraceSession;
  sourceText: string;
  sourceFiles?: Readonly<Record<string, string>>;
  runId: string;
  seed: string;
  ticks: number;
  tripDetail?: "crowd" | "everyone";
  fidelitySchedule?: readonly FidelityTickSpan[];
  wasmCore?: boolean;
}

/**
 * Keeps a stepped browser world as `simfile run --local` keeps a batch run: every tick goes through
 * the same trace recorder, and `files` builds the very record files `writeRunRecord` writes.
 */
export const createBrowserRecording = (input: BrowserRecordInput) => {
  const recorder = createTraceRecorder(input.simfile, input.session, input);
  const acts: QueuedWorldAct[] = [];
  let trace: RuntimeTrace | undefined;
  return {
    /** Steps one tick in full, since the record's probes and markers read every event. */
    step(submitted: readonly QueuedWorldAct[], dynamicsActions?: readonly DynamicsActionAttempt[]): SimfileTraceSessionStep {
      acts.push(...submitted);
      const step = input.session.step({ dynamicsActions });
      recorder.add(step);
      return step;
    },
    finish(markers: readonly RuntimeTraceEvent[]): void {
      trace ??= recorder.finish(markers);
    },
    files(options: BrowserRunRecordOptions): RunRecordFile[] {
      if (!trace) throw new Error("finish the run before taking its record");
      if (options === null || typeof options !== "object" || typeof options.sourcePath !== "string" || options.sourcePath.length === 0) {
        throw new TypeError("browser world record needs the Simfile's sourcePath");
      }
      const { engine } = options;
      return runRecordFiles({
        simfile: input.simfile,
        sourceText: input.sourceText,
        sourcePath: options.sourcePath,
        ...(input.sourceFiles && { sourceFiles: input.sourceFiles }),
        runId: input.runId,
        seed: input.seed,
        ticks: input.ticks,
        worldActs: acts,
        ...(input.tripDetail && { tripDetail: input.tripDetail }),
        ...(input.fidelitySchedule && { fidelitySchedule: input.fidelitySchedule }),
        ...(input.wasmCore && { wasmCore: input.wasmCore }),
        ...(options.moltnetArtifact && { moltnetArtifact: options.moltnetArtifact }),
        ...(options.viewerExtensionsBytes && { viewerExtensionsBytes: options.viewerExtensionsBytes }),
        ...(engine && { engine: () => engine })
      }, trace);
    }
  };
};
