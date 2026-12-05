import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// The goal fixtures: rule-of-thumb (no planner installed), reroute (walkers held at a closure
// turn back) and closure-day (a route planner, its snapshots and the lookup a departure cites).
const fixture = (name: string) => readFile(new URL(`../../fixtures/maps/${name}/Simfile`, import.meta.url), "utf8");

const both = (source: string, seed: string, ticks: number) => {
  const world = createBrowserWorld(source, { runId: "goals", ticks });
  const events: RuntimeTraceEvent[] = [];
  while (!world.done) events.push(...world.step().events);
  const native = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "goals", seed, ticks });
  return { browser: events.map(stableStringify), native: native.events.map(stableStringify) };
};

describe("goal fixtures in the browser", () => {
  it("steps rule-of-thumb exactly like the native batch trace", async () => {
    const { browser, native } = both(await fixture("rule-of-thumb"), "rule-of-thumb-1", 1440);
    assert.deepEqual(browser, native);
  });

  it("steps reroute exactly like the native batch trace, the walkers turning back included", async () => {
    const { browser, native } = both(await fixture("reroute"), "reroute-1", 600);
    assert.deepEqual(browser, native);
    assert.ok(browser.some((line) => line.includes("presence.rerouted")));
  });

  it("steps closure-day exactly like the native batch trace, planner snapshots and recorded lookups included", async () => {
    const { browser, native } = both(await fixture("closure-day"), "closure-day-1", 600);
    assert.deepEqual(browser, native);
    assert.ok(browser.some((line) => line.includes("instrument.answered")));
  });
});
