import { createSha256, sha256Hex, type Sha256Stream } from "../kernel/sha256.js";
import { formatFidelitySchedule, type FidelityTickSpan } from "../schema/fidelity.js";
import { DEFAULT_EMITTER_STREAM_ID, SIMFILE_EMITTER_SYSTEM, stableStringify } from "../ledger/stable.js";
import { serializeCanonicalEvents } from "./trace-export.js";
import type { QueuedWorldAct, RecordedRun, RuntimeTraceEvent } from "./types.js";

/** The engine build a run was made with: its package version and the digest of its engine modules. */
export interface EngineIdentity {
  version: string;
  build_sha256: string;
}

/** Stele's stream-final record: the last seq a stream holds. */
export interface StreamFinal {
  version: "noopolis.causal-stream-final.v1";
  run_id: string;
  emitter: { system: typeof SIMFILE_EMITTER_SYSTEM; stream_id: string };
  final_seq: number;
}

/** A stream the ledger leaves out on purpose: absent as a whole, never gapped, and checkable once recomputed. */
export interface WithheldStream extends StreamFinal {
  /** sha256 of the stream's canonical JSONL, one event per line, each line ending in a newline. */
  sha256: string;
}

export interface StreamDeclaration {
  trip_detail: RecordedRun["tripDetail"];
  written: StreamFinal[];
  withheld: WithheldStream[];
  /** How to recompute every withheld stream: the same engine, source, map files, seed, ticks and pinned inputs, with every trip recorded. */
  recompute?: {
    engine: { package: "simfile" } & EngineIdentity;
    source: { path: string; sha256: string; files?: Record<string, string> };
    seed: string;
    ticks: number;
    acts_sha256: string;
    fidelity_schedule?: FidelityTickSpan[];
    trip_detail: "everyone";
    command: string;
    verify: string;
  };
}

const sha256 = sha256Hex;

/** The digest a withheld stream is declared with, over that stream's events in run order. */
export const streamDigest = (events: readonly RuntimeTraceEvent[], stream: string): string => {
  const lines = serializeCanonicalEvents(events.filter((event) => event.emitter?.stream_id === stream));
  return sha256(lines.map((line) => `${line}\n`).join(""));
};

/** `streamDigest` of every stream but `world`, taken event by event as a run emits them. */
export const createStreamDigests = (): { add(event: RuntimeTraceEvent): void; digest(stream: string): string } => {
  const hashers = new Map<string, Sha256Stream>();
  const digests = new Map<string, string>();
  return {
    add(event) {
      const stream = event.emitter?.stream_id;
      if (stream === undefined || stream === DEFAULT_EMITTER_STREAM_ID) return;
      let hasher = hashers.get(stream);
      if (!hasher) hashers.set(stream, hasher = createSha256());
      hasher.update(`${stableStringify(event)}\n`);
    },
    digest(stream) {
      let digest = digests.get(stream);
      if (digest === undefined) digests.set(stream, digest = hashers.get(stream)?.hex() ?? sha256(""));
      return digest;
    }
  };
};

export interface StreamDeclarationInput {
  runId: string;
  seed: string;
  ticks: number;
  sourcePath: string;
  sourceText: string;
  sourceFiles?: Readonly<Record<string, string>>;
  worldActs?: readonly QueuedWorldAct[];
  /** Executed fidelity schedule when fidelity config, overrides, or coarse seeks ran. */
  fidelitySchedule?: readonly FidelityTickSpan[];
  /** The sha256 of a stream's canonical JSONL over every event of the run (`streamDigest`). */
  digest: (stream: string) => string;
  recorded: Pick<RecordedRun, "tripDetail" | "streams">;
  /** The engine identity a recompute recipe pins; read only when the run withholds a stream. */
  engine?: () => EngineIdentity;
}

const engineOf = (input: StreamDeclarationInput): EngineIdentity => {
  if (!input.engine) throw new Error("a run that withholds streams needs the engine identity for its recompute recipe");
  const { version, build_sha256 } = input.engine();
  return { version, build_sha256 };
};

/** The manifest's account of every stream: those written, and those withheld with a recipe to recompute them. */
export const declareStreams = (input: StreamDeclarationInput): StreamDeclaration => {
  const final = (stream: string, seq: number): StreamFinal => ({ version: "noopolis.causal-stream-final.v1", run_id: input.runId,
    emitter: { system: SIMFILE_EMITTER_SYSTEM, stream_id: stream }, final_seq: seq });
  const withheld = input.recorded.streams.filter((entry) => entry.withheld);
  const files = Object.entries(input.sourceFiles ?? {}).sort(([a], [b]) => a < b ? -1 : 1).map(([reference, text]) => [reference, sha256(text)]);
  return {
    trip_detail: input.recorded.tripDetail,
    written: input.recorded.streams.filter((entry) => !entry.withheld).map((entry) => final(entry.stream, entry.seq)),
    withheld: withheld.map((entry) => ({ ...final(entry.stream, entry.seq), sha256: input.digest(entry.stream) })),
    ...(withheld.length > 0 && { recompute: {
      engine: { package: "simfile" as const, ...engineOf(input) },
      source: { path: input.sourcePath, sha256: sha256(input.sourceText), ...(files.length > 0 && { files: Object.fromEntries(files) }) },
      seed: input.seed,
      ticks: input.ticks,
      acts_sha256: sha256(stableStringify(input.worldActs ?? [])),
      ...(input.fidelitySchedule && { fidelity_schedule: input.fidelitySchedule.map((span) => ({ ...span })) }),
      trip_detail: "everyone" as const,
      // Its own directory, so the recompute never overwrites this run; `simfile verify-streams` then checks it.
      command: `simfile run ${input.sourcePath} --local --seed ${input.seed} --ticks ${input.ticks} --run-id ${input.runId}${input.worldActs?.length ? " --acts <pinned acts>" : ""}${input.fidelitySchedule ? ` --fidelity ${formatFidelitySchedule(input.fidelitySchedule)}` : ""} --trip-detail everyone --out <recompute-dir>`,
      verify: "simfile verify-streams <this-run-dir> <recompute-dir>"
    } })
  };
};

/**
 * Checks a recomputed run's events against a declared withheld stream: the same last seq and the
 * same digest. Returns why not, or undefined when they match.
 */
export const verifyWithheldStream = (declared: WithheldStream, events: readonly RuntimeTraceEvent[]): string | undefined => {
  const stream = declared.emitter.stream_id;
  const seq = events.filter((event) => event.emitter?.stream_id === stream).length;
  if (seq !== declared.final_seq) return `stream ${stream} holds ${seq} events, declared ${declared.final_seq}`;
  if (streamDigest(events, stream) !== declared.sha256) return `stream ${stream} does not match its declared digest`;
  return undefined;
};
