import type { FidelityTickSpan } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import type { MoltnetArtifactKind, RunRecordFile } from "../runtime/run-record-build.js";
import { createRunRecordStream, type RunRecordStreamFile } from "../runtime/run-record-stream.js";
import { MemorySpool, type RecordSpool } from "../runtime/run-text.js";
import type { EngineIdentity } from "../runtime/stream-declaration.js";
import type { SimfileTraceSession, SimfileTraceSessionStep } from "../runtime/trace-session.js";
import type { QueuedWorldAct, RuntimeTraceEvent } from "../runtime/types.js";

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

/**
 * Where a recorded world writes its record while it steps: `spool()` hands back a place the host keeps text in
 * (memory, a file, a blob store), written in order and read back once when the host writes the record's files.
 */
export interface BrowserRecordSink<S extends RecordSpool = RecordSpool> {
  spool(): S;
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
 * the same run record stream, whose files are the very bytes `writeRunRecord` writes. With a host sink,
 * the record grows in the host's spools, so the world holds no more of the run than a batch run does.
 */
export const createBrowserRecording = (input: BrowserRecordInput, sink?: BrowserRecordSink) => {
  const spool = sink ? () => sink.spool() : () => new MemorySpool();
  const stream = createRunRecordStream<RecordSpool>(input.simfile, input.session, input, spool);
  const acts: QueuedWorldAct[] = [];
  let finished = false;
  const parts = (options: BrowserRunRecordOptions): RunRecordStreamFile<RecordSpool>[] => {
    if (!finished) throw new Error("finish the run before taking its record");
    if (options === null || typeof options !== "object" || typeof options.sourcePath !== "string" || options.sourcePath.length === 0) {
      throw new TypeError("browser world record needs the Simfile's sourcePath");
    }
    const { engine } = options;
    return stream.files({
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
    });
  };
  return {
    /** Steps one tick in full, since the record's probes and markers read every event. */
    step(submitted: readonly QueuedWorldAct[]): SimfileTraceSessionStep {
      acts.push(...submitted);
      const step = input.session.step();
      stream.add(step);
      return step;
    },
    finish(markers: readonly RuntimeTraceEvent[]): void {
      stream.finish(markers);
      finished = true;
    },
    parts,
    /** The record's files as text chunks; a world given a sink reads its own spools through `parts`. */
    files(options: BrowserRunRecordOptions): RunRecordFile[] {
      if (sink) throw new Error("a world recording into a sink hands its record back through recordParts()");
      return parts(options).map((file) => ({
        path: file.path,
        chunks: file.parts.flatMap((part) => typeof part === "string" ? (part ? [part] : []) : (part as MemorySpool).pieces())
      }));
    }
  };
};
