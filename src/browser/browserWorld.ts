import { FIDELITY_LEVELS, type FidelityLevel, type FidelityTickSpan } from "../schema/fidelity.js";
import type { NavigationChange } from "../schema/movement.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { HandoffVerification } from "../runtime/fidelity-handoff.js";
import { createSimfileTraceSession, type SeekOptions } from "../runtime/trace-session.js";
import type { ObserveResult } from "../runtime/goal-engine.js";
import type { QueuedWorldAct, RuntimeTraceEvent, RuntimeVariableSample, WorldActResult } from "../runtime/types.js";
import type { RunRecordFile } from "../runtime/run-record-build.js";
import type { RunRecordStreamFile } from "../runtime/run-record-stream.js";
import type { RecordSpool } from "../runtime/run-text.js";
import { createBrowserRecording, type BrowserRecordSink, type BrowserRunRecordOptions } from "./browserRecord.js";

/** Largest Simfile source the browser entry will parse, in UTF-16 code units. */
export const BROWSER_WORLD_MAX_SOURCE_CODE_UNITS = 1_048_576;

/** Largest run a browser session may be bounded to. */
export const BROWSER_WORLD_MAX_TICKS = 100_000;

export interface BrowserWorldOptions {
  /** Recorded world.input payloads in event order, for exact replay. */
  inputTape?: readonly unknown[];
  /** Run identity stamped on every event (`simfile:<runId>:<seq>`). */
  runId: string;
  /** Seed for deterministic random draws. Defaults to the Simfile's `clock.seed`, like `simfile run`. */
  seed?: string;
  /** Total ticks this run is bounded to; `step` refuses to go past it. */
  ticks: number;
  /**
   * Text of map or `data` sidecar files the Simfile references, keyed exactly as written:
   * `{ "./street.geojson": text, "./world-data/navigation.json": text }`. The browser reads no files itself.
   */
  files?: Readonly<Record<string, string>>;
  /**
   * How much of the crowd's travel each step hands back, overriding `navigation.trip_detail`:
   * `crowd` (default) leaves out the events and transit of crowd trips and keeps the crowd as
   * place counts in `sample.crowd`; `everyone` hands back every event. The run is the same either way.
   */
  /** Attach a read-only group snapshot to returned samples. This never changes the run record. */
  flowDetail?: "v1";
  tripDetail?: "crowd" | "everyone";
  /** Optional runtime fidelity span overrides (`[{ from_tick, to_tick, level }]`). */
  fidelitySchedule?: readonly FidelityTickSpan[];
  /** Opt-in WebAssembly clearance body sweep core (default `false`). Call `await initWasmCore(source)` first in browsers. */
  wasmCore?: boolean;
  /**
   * Keeps the run for `record()`: the files `simfile run --local` writes for the same Simfile, seed,
   * ticks and acts. A recorded world steps every tick in full and refuses `seek` and `scheduleNavigation`,
   * which a batch run cannot reproduce. Given a sink, the record is written into the host's spools as the
   * world steps (`recordParts()`), so a long run never holds its trace.
   */
  record?: boolean | BrowserRecordSink;
}

export interface BrowserWorldSeek {
  /** Resulting `tick` (`session.tick === targetTick`). */
  readonly tick: number;
  /** Number of ticks advanced during this jump. */
  readonly stepped: number;
  /** Fidelity level used during the jump. */
  readonly fidelity: FidelityLevel;
  /** Active fidelity level after the jump (e.g. `"full"` after handoff). */
  readonly currentFidelity: FidelityLevel;
  /** Snapshot sample at `targetTick`, filtered by `tripDetail`. */
  readonly sample: RuntimeVariableSample;
  /** Intermediate coarse/full samples collected when `sampleEvery` was requested. */
  readonly samples?: RuntimeVariableSample[];
  /** Recorded events emitted during the jump (including `fidelity.changed` and encounters). */
  readonly events: RuntimeTraceEvent[];
  /** Invariant verification summary when a `coarse -> full` handoff occurred. */
  readonly handoff?: HandoffVerification;
}

export interface BrowserWorldStep {
  /** The stepped tick's clock, variables, occupancy, transit and, with cohorts, the crowd as counts. */
  sample: RuntimeVariableSample;
  /** The native events of the stepped tick its `trip_detail` records, in seq order: every one in a world without cohorts. */
  events: RuntimeTraceEvent[];
  /** One result per act submitted in this call, in submission order. */
  actResults: WorldActResult[];
}

export interface BrowserWorldSession {
  readonly runId: string;
  readonly seed: string;
  readonly ticks: number;
  /** The tick the next `step` call will advance. */
  readonly tick: number;
  /** True once every tick has been stepped. */
  readonly done: boolean;
  /** Non-fatal semantic warnings from native Simfile validation. */
  readonly warnings: readonly string[];
  /** Validates the batch, then returns the next boundary's closed sections without advancing the clock. */
  scheduleNavigation(changes: readonly NavigationChange[]): string[];
  /** Advances exactly one tick, first ingesting any acts through the native world.act rules. */
  step(acts?: readonly QueuedWorldAct[], observation?: "full" | "summary"): BrowserWorldStep;
  /** Advances deterministically to `targetTick` (default `"coarse"` with `"full"` handoff); timer-free. */
  seek(targetTick: number, options?: SeekOptions): BrowserWorldSeek;
  /** Active execution fidelity level (`"full"` or `"coarse"`). */
  readonly fidelity: FidelityLevel;
  /** Executed fidelity schedule, or `undefined` when untouched full stepping ran. */
  fidelitySchedule(): FidelityTickSpan[] | undefined;
  /** True when the Wasm clearance core is actively executing body sweeps for this session. */
  readonly wasmCoreActive: boolean;
  /** Reason `wasmCore: true` fell back to the JS engine, or `undefined` when unused/active. */
  readonly wasmCoreFallbackReason: string | undefined;
  /** One granted sense of an actor with goals, read as a policy reads it; an agent's agenda carries its notices after `since`, a planner sense given a query `input` its answer. */
  observe(actor: string, sense: string, since?: number, input?: unknown): ObserveResult;
  /** After the last tick: the run's post-hoc `marker.seen` events. Idempotent. */
  finish(): RuntimeTraceEvent[];
  /** After `finish`, on a world created with `record: true`: the run record's files, byte for byte as `simfile run --local` writes them. */
  record(options: BrowserRunRecordOptions): RunRecordFile[];
  /**
   * After `finish`, on a recorded world: each file of the run record as literal text and the spools the world
   * wrote into while it stepped (the sink's, or in-memory ones), in order. Joined, they are `record()`'s files.
   */
  recordParts(options: BrowserRunRecordOptions): RunRecordStreamFile<RecordSpool>[];
}

const OPTION_KEYS: ReadonlySet<string> = new Set(["runId", "seed", "ticks", "files", "tripDetail", "fidelitySchedule", "wasmCore", "record", "flowDetail", "inputTape"]);
const RUNTIME_NAME = "simfile/browser";

const validateFidelitySchedule = (schedule: unknown): readonly FidelityTickSpan[] | undefined => {
  if (schedule === undefined) return undefined;
  if (!Array.isArray(schedule)) throw new TypeError("createBrowserWorld fidelitySchedule must be an array");
  const out: FidelityTickSpan[] = [];
  for (const span of schedule) {
    if (!span || typeof span !== "object" || Array.isArray(span)) throw new TypeError("fidelitySchedule entry must be an object");
    const { from_tick, to_tick, level } = span as Record<string, unknown>;
    if (!Number.isInteger(from_tick) || !Number.isInteger(to_tick) || (from_tick as number) < 0 || (from_tick as number) >= (to_tick as number)) {
      throw new RangeError("fidelitySchedule entry requires 0 <= from_tick < to_tick");
    }
    if (!(FIDELITY_LEVELS as readonly unknown[]).includes(level)) {
      throw new TypeError(`fidelitySchedule level must be one of ${FIDELITY_LEVELS.join(", ")}`);
    }
    out.push({ from_tick: from_tick as number, to_tick: to_tick as number, level: level as FidelityLevel });
  }
  return out;
};

const readOptions = (options: BrowserWorldOptions): BrowserWorldOptions => {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("createBrowserWorld options must be an object");
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) {
      throw new TypeError(`createBrowserWorld options has unknown key ${JSON.stringify(key)}`);
    }
  }
  const { runId, seed, ticks, files, tripDetail, fidelitySchedule, wasmCore, record } = options;
  if (record !== undefined && typeof record !== "boolean" && (record === null || typeof record !== "object" || typeof record.spool !== "function")) {
    throw new TypeError("createBrowserWorld record must be a boolean or a sink with spool() when provided");
  }
  if (typeof runId !== "string" || runId.length === 0) {
    throw new TypeError("createBrowserWorld runId must be a non-empty string");
  }
  if (seed !== undefined && (typeof seed !== "string" || seed.length === 0)) {
    throw new TypeError("createBrowserWorld seed must be a non-empty string when provided");
  }
  if (!Number.isInteger(ticks) || ticks < 0 || ticks > BROWSER_WORLD_MAX_TICKS) {
    throw new RangeError(`createBrowserWorld ticks must be an integer between 0 and ${BROWSER_WORLD_MAX_TICKS}`);
  }
  if (files !== undefined && (files === null || typeof files !== "object" || Array.isArray(files)
    || Object.values(files).some((text) => typeof text !== "string"))) {
    throw new TypeError("createBrowserWorld files must map each referenced file to its text");
  }
  if (tripDetail !== undefined && tripDetail !== "crowd" && tripDetail !== "everyone") {
    throw new TypeError("createBrowserWorld tripDetail must be crowd or everyone when provided");
  }
  if (options.flowDetail !== undefined && options.flowDetail !== "v1") throw new TypeError("flowDetail must be v1");
  const validatedSchedule = validateFidelitySchedule(fidelitySchedule);
  if (wasmCore !== undefined && typeof wasmCore !== "boolean") {
    throw new TypeError("createBrowserWorld wasmCore must be a boolean when provided");
  }
  return {
    runId, seed, ticks, files,
    ...(tripDetail && { tripDetail }),
    ...(validatedSchedule && { fidelitySchedule: validatedSchedule }),
    ...(wasmCore !== undefined && { wasmCore }),
    ...(record && { record })
  };
};

const readSource = (source: string): string => {
  if (typeof source !== "string") {
    throw new TypeError("createBrowserWorld source must be Simfile YAML text");
  }
  if (source.length > BROWSER_WORLD_MAX_SOURCE_CODE_UNITS) {
    throw new RangeError(`createBrowserWorld source exceeds ${BROWSER_WORLD_MAX_SOURCE_CODE_UNITS} code units`);
  }
  return source;
};

/**
 * Parses and validates Simfile YAML with the native schema, then returns a
 * fresh stepping session over the native trace engine. Nothing is shared
 * between sessions: clock, variables, presence, transit, rule latches, the
 * act ledger, and event seq all start over.
 *
 * A Simfile that declares a `dynamics` module is refused: a dynamics provider
 * is trusted local Node code, never browser code.
 */
export const createBrowserWorld = (source: string, options: BrowserWorldOptions): BrowserWorldSession => {
  const text = readSource(source);
  const { runId, seed: requestedSeed, ticks, files, tripDetail, fidelitySchedule, wasmCore, record } = readOptions(options);
  const { simfile, warnings } = parseSimfileSource(text, { files });
  const seed = requestedSeed ?? simfile.clock.seed;
  const session = createSimfileTraceSession(simfile, {
    runId, seed, ticks,
    ...(options.inputTape !== undefined && { inputTape: options.inputTape }),
    ...(tripDetail && { tripDetail }),
    ...(fidelitySchedule && { fidelitySchedule }),
    ...(wasmCore && { wasmCore })
  }, RUNTIME_NAME);
  const observer = options.flowDetail === "v1" ? session.observeFlows?.() : undefined;
  const observed = (sample: RuntimeVariableSample): RuntimeVariableSample => observer && sample.crowd
    ? { ...sample, crowd: { ...sample.crowd, detail: observer.snapshot() } } : sample;
  const recording = record ? createBrowserRecording({
    simfile, session, sourceText: text, ...(files && { sourceFiles: files }), runId, seed, ticks,
    ...(tripDetail && { tripDetail }), ...(fidelitySchedule && { fidelitySchedule }), ...(wasmCore && { wasmCore })
  }, record === true ? undefined : record) : undefined;
  const unrecorded = (call: string): void => {
    if (recording) throw new Error(`a recorded browser world cannot ${call}: simfile run --local could not reproduce it`);
  };
  let faulted = false;

  const guard = <T>(run: () => T): T => {
    if (faulted) {
      throw new Error("browser world session faulted on an earlier call; create a fresh session");
    }
    try {
      return run();
    } catch (error) {
      faulted = true;
      throw error;
    }
  };

  const step = (acts: readonly QueuedWorldAct[] = [], observation: "full" | "summary" = "full"): BrowserWorldStep => {
    if (!Array.isArray(acts)) {
      throw new TypeError("browser world step acts must be an array when provided");
    }
    if (session.nextTick >= session.ticks) {
      throw new Error(`run closed: all ${session.ticks} ticks have been stepped`);
    }
    // Malformed acts throw here, before any act is registered or the tick
    // advances, so a rejected call leaves the session exactly as it was.
    // A summary is for an unseen tick. It still runs all mechanics and emits every event,
    // but leaves out link loads, flow detail, vehicle trails and passenger manifests.
    const summary = observation === "summary" && !recording;
    const submitted = session.ingestWorldActs(acts);
    return guard(() => {
      const { sample, events } = (recording ? recording.step(acts) : session.step({ recordedOnly: true, summary })).recorded;
      if (summary) observer?.flushLocations();
      return { sample: summary ? sample : observed(sample), events, actResults: submitted.map((result) => ({ ...result })) };
    });
  };

  const seek = (targetTick: number, seekOptions: SeekOptions = {}): BrowserWorldSeek => {
    unrecorded("seek");
    if (!Number.isInteger(targetTick) || targetTick < session.nextTick || targetTick > session.ticks) {
      throw new RangeError(`browser world seek targetTick must be an integer between ${session.nextTick} and ${session.ticks}`);
    }
    if (seekOptions === null || typeof seekOptions !== "object" || Array.isArray(seekOptions)) {
      throw new TypeError("browser world seek options must be an object when provided");
    }
    if (seekOptions.fidelity !== undefined && !(FIDELITY_LEVELS as readonly unknown[]).includes(seekOptions.fidelity)) {
      throw new TypeError(`browser world seek fidelity must be one of ${FIDELITY_LEVELS.join(", ")}`);
    }
    if (seekOptions.sampleEvery !== undefined && (!Number.isInteger(seekOptions.sampleEvery) || seekOptions.sampleEvery < 1)) {
      throw new RangeError("browser world seek sampleEvery must be a positive integer");
    }
    if (seekOptions.onSample !== undefined && typeof seekOptions.onSample !== "function") {
      throw new TypeError("browser world seek onSample must be a function");
    }
    return guard(() => {
      const onSample = seekOptions.onSample;
      const samples: RuntimeVariableSample[] | undefined = observer && seekOptions.sampleEvery !== undefined ? [] : undefined;
      const result = session.seek(targetTick, observer && (onSample || samples)
        ? { ...seekOptions, onSample: sample => {
          const snapshot = observed(sample);
          samples?.push(snapshot);
          onSample?.(snapshot);
        } }
        : seekOptions);
      return {
        tick: result.tick,
        stepped: result.stepped,
        fidelity: result.fidelity,
        currentFidelity: result.currentFidelity,
        sample: observed(result.recorded.sample),
        ...(result.recorded.samples && { samples: samples ?? result.recorded.samples }),
        events: result.recorded.events,
        ...(result.handoff && { handoff: result.handoff })
      };
    });
  };

  return {
    runId,
    seed,
    ticks,
    get tick() {
      return session.nextTick;
    },
    get done() {
      return session.nextTick >= session.ticks;
    },
    get fidelity() {
      return session.fidelity;
    },
    fidelitySchedule: () => session.fidelitySchedule(),
    get wasmCoreActive() {
      return session.wasmCoreActive;
    },
    get wasmCoreFallbackReason() {
      return session.wasmCoreFallbackReason;
    },
    warnings: Object.freeze([...warnings]),
    step,
    seek,
    observe: (actor, sense, since, input) => session.observe(actor, sense, since, input),
    scheduleNavigation(changes) {
      unrecorded("schedule navigation changes");
      if (faulted) throw new Error("browser world session faulted on an earlier call; create a fresh session");
      return session.scheduleNavigation(changes);
    },
    finish: () => {
      if (session.nextTick < session.ticks) {
        throw new Error(`run still open: ${session.ticks - session.nextTick} ticks have not been stepped`);
      }
      return guard(() => {
        const markers = session.finish();
        recording?.finish(markers);
        return markers;
      });
    },
    record(recordOptions) {
      if (!recording) throw new Error("create the browser world with record: true to take its record");
      return recording.files(recordOptions);
    },
    recordParts(recordOptions) {
      if (!recording) throw new Error("create the browser world with record: true to take its record");
      return recording.parts(recordOptions);
    }
  };
};
