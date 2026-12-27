import type { DynamicsActionAttempt } from "../dynamics/types.js";
import type { Simfile } from "../schema/model.js";
import "../wasm/register-embedded.js";
import { createTraceRecorder } from "./trace-recorder.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { RuntimeOptions, RuntimeTrace } from "./types.js";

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

  const actions = new Map<number, DynamicsActionAttempt[]>();
  for (const action of options.dynamicsActions ?? []) {
    if (!Number.isSafeInteger(action.at_tick) || action.at_tick < 0 || action.at_tick >= options.ticks)
      throw new Error("dynamics action outside run");
    const batch = actions.get(action.at_tick) ?? [];
    batch.push(action);
    actions.set(action.at_tick, batch);
  }
  const recorder = createTraceRecorder(simfile, session, options);
  for (let tick = 0; tick < options.ticks; tick += 1) recorder.add(session.step({ dynamicsActions: actions.get(tick) }));
  return recorder.finish(session.finish());
};
