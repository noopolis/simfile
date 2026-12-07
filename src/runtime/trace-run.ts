import type { Simfile } from "../schema/model.js";
import "../wasm/register-embedded.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { RuntimeOptions, RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";

/**
 * Executes a bounded deterministic trace by stepping one
 * `createSimfileTraceSession` to its end. Setup (compile, initial state,
 * world-act ledger), the per-tick mechanics (`step-tick.ts`), and the post-hoc
 * marker scan all live in that session, which is the same object the
 * `simfile/browser` entry steps interactively: the batch run is only the
 * loop. Every queued act is ingested up front, before tick 0, so batch
 * results keep their original submission order.
 */
export const runSimfileTrace = (simfile: Simfile, options: RuntimeOptions): RuntimeTrace => {
  const session = createSimfileTraceSession(simfile, options, "runSimfileTrace");
  session.ingestWorldActs(options.worldActs ?? []);

  const events: RuntimeTraceEvent[] = [];
  const samples: RuntimeVariableSample[] = [];
  const recorded = { events: [] as RuntimeTraceEvent[], samples: [] as RuntimeVariableSample[] };
  const crowd = simfile.cohorts !== undefined && Object.keys(simfile.cohorts).length > 0;
  for (let tick = 0; tick < options.ticks; tick += 1) {
    const step = session.step();
    samples.push(step.sample);
    for (const event of step.events) events.push(event);
    if (!crowd) continue;
    recorded.samples.push(step.recorded.sample);
    for (const event of step.recorded.events) recorded.events.push(event);
  }
  const markers = session.finish();
  events.push(...markers);
  recorded.events.push(...markers);

  const fidelitySchedule = session.fidelitySchedule();
  const diagnostics = session.wasmCoreFallbackReason ? [session.wasmCoreFallbackReason] : [];
  return {
    runId: options.runId,
    seed: options.seed,
    ticks: options.ticks,
    variables: session.variables,
    events,
    samples,
    diagnostics,
    actResults: session.actResults,
    ...(fidelitySchedule && { fidelitySchedule }),
    ...(crowd && { recorded: { tripDetail: session.tripDetail, ...recorded, streams: session.streams() } })
  };
};
