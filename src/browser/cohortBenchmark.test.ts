import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { scaledSmallTown, summariseTicks } from "./cohortBenchmark.js";
import { BROWSER_WORLD_MAX_SOURCE_CODE_UNITS, createBrowserWorld } from "./index.js";

// The guarded budget behind the documented benchmark (scripts/cohort-benchmark.ts): five thousand
// residents of examples/small-town live two full days, past two midnights, at one minute a tick in
// simfile/browser. The
// budgets are several times the measured numbers so a loaded machine stays green; a regression
// that brings back per-tick scans of every member, or keeps idle members materialised, breaks them.
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [example, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };
const MEMBERS = 5000, TICKS = 2 * 1440 + 60;
const BUDGET = { sourceBytes: 8 * 1024, meanMs: 30, medianMs: 8, steadyPeakMs: 400, midnightMs: 250, peakMs: 1500, liveHeapMB: 250, eventsPerTick: 60 };

describe("cohort benchmark budget", () => {
  it(`runs ${MEMBERS} members through two days in the browser within budget, far under the source cap`, () => {
    const source = scaledSmallTown(example, MEMBERS, { feet: false });
    assert.ok(source.length < BUDGET.sourceBytes && source.length < BROWSER_WORLD_MAX_SOURCE_CODE_UNITS / 100, `${source.length} bytes`);
    const world = createBrowserWorld(source, { runId: "bench", ticks: TICKS, files });
    const times: number[] = [];
    let events = 0, resting = 0;
    for (let tick = 0; tick < TICKS; tick += 1) {
      const start = performance.now();
      const step = world.step();
      times.push(performance.now() - start);
      events += step.events.length;
      if (tick === 300) resting = Object.values(step.sample.crowd!.at).reduce((sum, count) => sum + count, 0);
    }
    const summary = summariseTicks(times);
    const liveHeapMB = process.memoryUsage().heapUsed / 1e6;
    assert.equal(resting, MEMBERS, "at 05:00 every member is at rest, held only as a count");
    assert.ok(summary.meanMs < BUDGET.meanMs, `mean ${summary.meanMs} ms per tick`);
    // Most ticks wake only the few members something is due for.
    assert.ok(summary.medianMs < BUDGET.medianMs, `median ${summary.medianMs} ms per tick`);
    assert.ok(summary.steadyPeakMs < BUDGET.steadyPeakMs, `peak after tick 0 ${summary.steadyPeakMs} ms`);
    // Members learn of the next day's goals at their own time of day, not all at midnight.
    for (const midnight of [1440, 2880]) assert.ok(times[midnight]! < BUDGET.midnightMs, `midnight tick ${midnight} took ${times[midnight]} ms`);
    assert.ok(summary.peakMs < BUDGET.peakMs, `peak ${summary.peakMs} ms at tick ${summary.peakTick}`);
    assert.ok(liveHeapMB < BUDGET.liveHeapMB, `${liveHeapMB} MB heap`);
    // The page gets place counts and the recorded trips, not every crowd event.
    assert.ok(events / TICKS < BUDGET.eventsPerTick, `${events} events handed to the page`);
  });
});
