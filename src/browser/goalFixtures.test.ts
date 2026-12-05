import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// The closure-day fixture: a route planner, its snapshots and the lookup a departure cites.
const source = await readFile(new URL("../../fixtures/maps/closure-day/Simfile", import.meta.url), "utf8");

describe("fixtures/maps/closure-day in the browser", () => {
  it("steps exactly like the native batch trace, planner snapshots and recorded lookups included", () => {
    const world = createBrowserWorld(source, { runId: "closure-day", ticks: 600 });
    const events: RuntimeTraceEvent[] = [];
    while (!world.done) events.push(...world.step().events);
    const native = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "closure-day", seed: "closure-day-1", ticks: 600 });
    assert.deepEqual(events.map(stableStringify), native.events.map(stableStringify));
    assert.ok(events.some((event) => event.kind === "instrument.answered"));
  });
});
