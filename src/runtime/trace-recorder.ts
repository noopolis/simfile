import type { Simfile } from "../schema/model.js";
import type { SimfileTraceSession, SimfileTraceSessionStep } from "./trace-session.js";
import type { RuntimeOptions, RuntimeTrace, RuntimeTraceEvent, RuntimeVariableSample } from "./types.js";

export interface TraceRecorder {
  /** Keeps one stepped tick: every event and sample, and what `trip_detail` records of it. */
  add(step: SimfileTraceSessionStep): void;
  /** The whole run as `runSimfileTrace` returns it, given the markers `finish` minted. */
  finish(markers: readonly RuntimeTraceEvent[]): RuntimeTrace;
}

/**
 * Gathers a stepped session into a `RuntimeTrace`. The batch run and a recorded browser world
 * both step one session through this, so their traces, and the run records built from them, match.
 */
export const createTraceRecorder = (
  simfile: Simfile,
  session: SimfileTraceSession,
  options: Pick<RuntimeOptions, "runId" | "seed" | "ticks">
): TraceRecorder => {
  const events: RuntimeTraceEvent[] = [];
  const samples: RuntimeVariableSample[] = [];
  const dynamicsResults: NonNullable<RuntimeTrace["dynamicsResults"]> = [];
  const commitmentOutcomes: NonNullable<RuntimeTrace["commitmentOutcomes"]> = [];
  const recorded = { events: [] as RuntimeTraceEvent[], samples: [] as RuntimeVariableSample[] };
  const crowd = simfile.cohorts !== undefined && Object.keys(simfile.cohorts).length > 0;
  return {
    add(step) {
      samples.push(step.sample);
      if (step.dynamics) {
        dynamicsResults.push(...step.dynamics.action_results);
        commitmentOutcomes.push(...step.dynamics.commitment_outcomes ?? []);
      }
      for (const event of step.events) events.push(event);
      if (!crowd) return;
      recorded.samples.push(step.recorded.sample);
      for (const event of step.recorded.events) recorded.events.push(event);
    },
    finish(markers) {
      events.push(...markers);
      recorded.events.push(...markers);
      const fidelitySchedule = session.fidelitySchedule();
      const diagnostics = session.wasmCoreFallbackReason ? [session.wasmCoreFallbackReason] : [];
      return {
        ...(session.dynamicsProvenance && { dynamicsProvenance: session.dynamicsProvenance }),
        ...(dynamicsResults.length && { dynamicsResults }),
        ...(commitmentOutcomes.length && { commitmentOutcomes }),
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
    }
  };
};
