import { access, readFile } from "node:fs/promises";
import path from "node:path";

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
    const firstLine = (await readFile(path.join(dir, "ledger.jsonl"), "utf8")).split("\n", 1)[0] ?? "";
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

const emptyJoin: JoinContext = {
  memoryContentById: new Map(),
  messagesById: new Map(),
  roomsByMessageEventId: new Map(),
};

export const buildTraceRunTimeline = (runId: string, ledgerText: string): RunTimeline => {
  const runtimeEvents = ledgerText.split("\n").filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as RuntimeTraceEvent);
  const wire = runtimeEvents.map((event) => JSON.stringify(toCausalFixtureRecord(event))).join("\n");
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
  const timeline = buildTraceRunTimeline(world.run_id, await readFile(path.join(dir, "ledger.jsonl"), "utf8"));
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
