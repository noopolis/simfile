import type { Simfile } from "../schema/model.js";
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
  for (let tick = 0; tick < options.ticks; tick += 1) {
    const step = session.step();
    samples.push(step.sample);
    events.push(...step.events);
  }
  events.push(...session.finish());

  return {
    runId: options.runId,
    seed: options.seed,
    ticks: options.ticks,
    variables: session.variables,
    events,
    samples,
    diagnostics: [],
    actResults: session.actResults
  };
};
