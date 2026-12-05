import assert from "node:assert/strict";
import { parseSimfileSource } from "../schema/parse.js";
import type { RuntimeOptions } from "./types.js";
import { runSimfileTrace } from "./trace-run.js";

// Runs a world with interest management and again at full detail, and requires the same run.
export function traceAtBothDetails(source: string, options: RuntimeOptions) {
  const spec = JSON.parse(source) as { navigation?: { foot_spacing?: number } };
  const full = spec.navigation?.foot_spacing ? JSON.stringify({ ...spec, navigation: { ...spec.navigation, foot_detail: "full" } }) : source;
  const trace = runSimfileTrace(parseSimfileSource(source).simfile, options),
    reference = runSimfileTrace(parseSimfileSource(full).simfile, options);
  assert.deepEqual(trace.samples, reference.samples, "adaptive and full detail move everyone identically");
  assert.deepEqual(trace.events, reference.events, "adaptive and full detail record the same events");
  return trace;
}
