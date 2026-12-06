import { createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import { parseCausalJsonl } from "@noopolis/stele";

import { toCausalFixtureRecord } from "../runtime/causal-fixture.js";
import type { RuntimeTraceEvent } from "../runtime/types.js";
import type { ViewerContractTrace } from "../runtime/viewer-trace.js";
import { buildCausalRecord, type JoinContext } from "./runTimelineRecords.js";
import { buildElements, causalRepair, sortRecords } from "./runTimeline.js";
import type { RunTimeline, TimelineEvent } from "./runTimelineTypes.js";

/**
 * A local `simfile run --local` directory: `viewer-trace.json` beside a
 * `ledger.jsonl` of runtime events. It is not a sealed run record, so it has
 * no verdict or provenance; the console shows its world, timeline and
 * telemetry and says plainly that it is a local run.
 *
 * Memory limit: the ledger is read line by line, so its text is never held
 * whole and never beside the parsed `viewer-trace.json`; the timeline records
 * built from it, the parsed trace and the telemetry samples are held in memory
 * (roughly a small multiple of the ledger size), so a run opens as long as its
 * timeline fits in the server's heap. Larger runs need an indexed reader.
 */
export interface TraceRunReplay {
  meta: Record<string, unknown>;
  timeline: RunTimeline;
  world: ViewerContractTrace;
}

const exists = async (file: string): Promise<boolean> => {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
};

export const isTraceRunDir = async (dir: string): Promise<boolean> =>
  await exists(path.join(dir, "viewer-trace.json")) && await exists(path.join(dir, "ledger.jsonl"));

/** The run id and name a trace run declares, read without loading its samples. */
export const readTraceRunIdentity = async (dir: string): Promise<{ name?: string; runId?: string; ticks?: number }> => {
  try {
    const telemetry = JSON.parse(await readFile(path.join(dir, "telemetry.json"), "utf8")) as { run_id?: unknown; samples?: unknown[] };
    const firstLine = (await readLedgerLines(path.join(dir, "ledger.jsonl")).next()).value ?? "";
    const runId = typeof telemetry.run_id === "string" ? telemetry.run_id : undefined;
    const name = /"run_name"\s*:\s*"([^"]+)"/u.exec(firstLine)?.[1];
    return {
      ...(runId ? { runId } : {}),
      ...(name ? { name } : {}),
      ...(Array.isArray(telemetry.samples) ? { ticks: telemetry.samples.length } : {}),
    };
  } catch {
    return {};
  }
};

/** The non-empty lines of a file, read lazily; breaking out of the loop closes the file. */
export async function* readLedgerLines(file: string): AsyncGenerator<string, void, undefined> {
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ crlfDelay: Infinity, input: stream });
  try {
    for await (const line of lines) if (line.trim().length > 0) yield line;
  } finally {
    lines.close();
    stream.destroy();
  }
}

const emptyJoin: JoinContext = {
  memoryContentById: new Map(),
  messagesById: new Map(),
  roomsByMessageEventId: new Map(),
};

/** Builds the timeline from ledger lines one at a time: no raw copy of the ledger is kept. */
export const buildTraceRunTimelineFromLines = async (runId: string, lines: AsyncIterable<string> | Iterable<string>): Promise<RunTimeline> => {
  const wire: string[] = [];
  for await (const line of lines) wire.push(JSON.stringify(toCausalFixtureRecord(JSON.parse(line) as RuntimeTraceEvent)));
  return timelineFromWire(runId, wire.join("\n"));
};

export const buildTraceRunTimeline = (runId: string, ledgerText: string): RunTimeline => {
  const wire = ledgerText.split("\n").filter((line) => line.trim().length > 0)
    .map((line) => JSON.stringify(toCausalFixtureRecord(JSON.parse(line) as RuntimeTraceEvent))).join("\n");
  return timelineFromWire(runId, wire);
};

const timelineFromWire = (runId: string, wire: string): RunTimeline => {
  const { events } = parseCausalJsonl(wire);
  const records = causalRepair(sortRecords(events.map((event) => buildCausalRecord(event, "world", undefined, emptyJoin))));
  const timelineEvents: TimelineEvent[] = records.map((record, index) => ({
    t: index,
    eventId: record.eventId,
    authority: record.authority,
    streamId: record.streamId,
    seq: record.seq,
    type: record.type,
    viewClass: record.viewClass,
    recordedAt: record.recordedAt,
    actor: record.actor,
    subjects: record.subjects,
    causes: record.causeIds,
    text: record.text,
    worldEventId: record.worldEventId,
    payload: record.payload,
  }));
  const streams = [{ authority: "world", errors: [], events, relativePath: "ledger.jsonl" }];
  const elements = buildElements({ mnemeByBank: new Map(), membranes: [], records, rooms: [], streams });
  return { elements, events: timelineEvents, membranes: [], runId, version: "simfile.run-timeline.v1" };
};

export const loadTraceRunReplay = async (dir: string): Promise<TraceRunReplay | null> => {
  if (!(await isTraceRunDir(dir))) return null;
  const world = JSON.parse(await readFile(path.join(dir, "viewer-trace.json"), "utf8")) as ViewerContractTrace;
  const timeline = await buildTraceRunTimelineFromLines(world.run_id, readLedgerLines(path.join(dir, "ledger.jsonl")));
  let variableSamples: unknown[] | undefined;
  try {
    const telemetry = JSON.parse(await readFile(path.join(dir, "telemetry.json"), "utf8")) as { samples?: Array<{ sim_time?: number; tick?: number; variables?: Record<string, number> }> };
    variableSamples = telemetry.samples?.map((sample, index) => ({
      simTime: sample.sim_time ?? index,
      tick: sample.tick ?? index,
      variables: sample.variables ?? {},
    }));
  } catch {
    variableSamples = undefined;
  }
  return {
    meta: {
      engineProvenance: { engines: [], label: "Local run: world mechanics only, no agent engine", mode: "unknown" },
      meta: { name: world.run_name },
      participants: world.agents.map((agent) => agent.id),
      runId: world.run_id,
      ...(variableSamples && variableSamples.length > 0 ? { variableSamples } : {}),
    },
    timeline,
    world,
  };
};
